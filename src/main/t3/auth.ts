import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { isLoopback } from "../urls";

const exec = promisify(execFile);
const localScopes = ["orchestration:read", "orchestration:operate"];
const remoteScopes = [...localScopes, "terminal:operate"];

export const t3Home = () => process.env.T3CODE_HOME || join(homedir(), ".t3");
const runtimeFile = () => join(t3Home(), "userdata", "server-runtime.json");
export const hasLocalRuntime = () => existsSync(runtimeFile());
const t3 = () => {
  const name = process.platform === "win32" ? "t3.exe" : "t3";
  return (
    [
      join(homedir(), ".t3", "bin", name),
      join(homedir(), ".local", "bin", name),
      join("/opt/homebrew/bin", name),
      join("/usr/local/bin", name),
    ].find(existsSync) ?? name
  );
};

export async function localOrigin() {
  try {
    const runtime = JSON.parse(await readFile(runtimeFile(), "utf8"));
    const url = new URL(runtime.origin);
    if (!isLoopback(url.hostname) || !["http:", "https:"].includes(url.protocol)) {
      if (Number.isInteger(runtime.port) && runtime.port > 0 && runtime.port < 65536) {
        return `http://127.0.0.1:${runtime.port}`;
      }
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new Error("Open T3 Code on this computer, then reconnect.");
  }
}

export async function localToken(): Promise<string> {
  try {
    const { stdout } = await exec(
      t3(),
      [
        "auth",
        "session",
        "issue",
        "--base-dir",
        t3Home(),
        "--ttl",
        "30d",
        "--label",
        "T3 Browser",
        ...localScopes.flatMap((scope) => ["--scope", scope]),
        "--token-only",
      ],
      { timeout: 20_000, windowsHide: true },
    );
    if (!stdout.trim() || /\s/.test(stdout.trim())) throw new Error();
    return stdout.trim();
  } catch {
    throw new Error(
      "Couldn’t get a local session. Check that T3 Code is running and its t3 command is installed.",
    );
  }
}

// T3 only permits a client to pair via a full-access link with access:write
// and the scopes being delegated. Keep that authority off the normal session.
export async function withPairingSession<T>(use: (token: string) => Promise<T>): Promise<T> {
  const cli = t3();
  const home = t3Home();
  const options = { timeout: 20_000, windowsHide: true };
  const result = await exec(
    cli,
    [
      "auth",
      "session",
      "issue",
      "--base-dir",
      home,
      "--ttl",
      "2m",
      "--label",
      "T3 Browser pairing",
      ...[...remoteScopes, "access:write"].flatMap((scope) => ["--scope", scope]),
      "--json",
    ],
    options,
  ).catch(() => {
    throw new Error("T3 Code couldn’t authorize pairing on this computer.");
  });
  let session: { sessionId: string; token: string };
  try {
    session = z
      .object({ sessionId: z.string().min(1), token: z.string().min(1) })
      .parse(JSON.parse(result.stdout));
  } catch {
    // Do not pass raw CLI output (including a potential token) to the UI.
    throw new Error("T3 Code returned an invalid pairing session.");
  }
  try {
    return await use(session.token);
  } finally {
    await exec(
      cli,
      ["auth", "session", "revoke", session.sessionId, "--base-dir", home],
      options,
    ).catch(() => {
      /* The temporary grant expires after two minutes. */
    });
  }
}

export class AuthError extends Error {}

async function request(origin: string, path: string, init: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch(new URL(path, origin), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new Error("Can’t reach T3 Code. Check the address and your network connection.");
  }
  if (
    response.status === 401 ||
    response.status === 403 ||
    (path === "/oauth/token" && response.status === 400)
  ) {
    throw new AuthError(
      path === "/oauth/token"
        ? "Pairing failed. Use a fresh T3 Code pairing link with the required permissions."
        : "The session expired or was revoked. Connect again to renew it.",
    );
  }
  if (!response.ok)
    throw new Error(
      `T3 Code returned HTTP ${response.status}. Check that you’re using the T3 server address.`,
    );
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("The address did not return a T3 Code response.");
  }
}

const descriptor = z.object({
  environmentId: z.string().min(1).max(255),
  label: z.string().min(1),
  serverVersion: z.string(),
  orchestrationProtocolVersion: z.number().optional(),
  capabilities: z.object({ peerLinks: z.boolean().optional() }).optional(),
});

export async function describe(origin: string) {
  const result = descriptor.safeParse(await request(origin, "/.well-known/t3/environment"));
  if (!result.success) throw new Error("This address is not a compatible T3 Code server.");
  if (
    result.data.orchestrationProtocolVersion !== undefined &&
    result.data.orchestrationProtocolVersion !== 2
  ) {
    throw new Error(
      "This T3 Code version uses a different orchestration protocol. Version 2 is required.",
    );
  }
  return result.data;
}

export async function exchange(origin: string, credential: string) {
  const response = await request(origin, "/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: credential,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      scope: remoteScopes.join(" "),
      client_label: "T3 Browser",
      client_device_type: "desktop",
    }),
  });
  const result = z
    .object({ token_type: z.literal("Bearer"), access_token: z.string().min(1) })
    .safeParse(response);
  if (!result.success) throw new AuthError("Use a standard one-time pairing link from T3 Code.");
  return result.data.access_token;
}

export async function permissions(origin: string, token: string, local: boolean) {
  const response = await request(origin, "/api/auth/session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const session = z
    .object({
      authenticated: z.literal(true),
      permissions: z.array(z.string()).optional(),
      scopes: z.array(z.string()),
    })
    .safeParse(response);
  if (!session.success)
    throw new AuthError("This session has expired. Connect the environment again.");
  const granted = session.data.permissions ?? session.data.scopes;
  if (!granted.includes("orchestration:read"))
    throw new AuthError("Pair again with orchestration:read to discover servers.");
  if (!local && !granted.includes("terminal:operate")) {
    throw new AuthError(
      "T3 Code requires terminal:operate for its preview tunnel. Pair again with this permission.",
    );
  }
  return { readOnly: !granted.includes("orchestration:operate") };
}
