import assert from "node:assert/strict";
import { once } from "node:events";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Endpoint } from "../src/main/t3/rpc";
import { Tunnel } from "../src/main/t3/tunnel";

export async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return address.port;
}

export async function until(check: () => unknown, message: string, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(message);
    await delay(100);
  }
}

export async function isolatedT3(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "t3-browser-integration-"));
  const work = join(home, "workspace");
  await mkdir(work);
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>((r) => probe.close(() => r()));
  const origin = `http://127.0.0.1:${port}`;
  const local = join(homedir(), ".t3", "bin", "t3");
  const cli = existsSync(local) ? local : "t3";
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    T3CODE_HOME: home,
    DO_NOT_TRACK: "1",
    T3CODE_DISABLE_TELEMETRY: "1",
  };
  const child = spawn(
    cli,
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      home,
      "--no-browser",
      "--auto-bootstrap-project-from-cwd",
      work,
    ],
    { cwd: work, env, stdio: "ignore" },
  );
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  t.after(async () => {
    child.kill("SIGTERM");
    await Promise.race([exited, delay(3500, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  await until(
    () =>
      fetch(origin + "/.well-known/t3/environment")
        .then((r) => r.ok)
        .catch(() => false),
    "Isolated T3 server did not start. Check that the t3 CLI is installed.",
    25_000,
  );
  await until(
    () => existsSync(join(home, "userdata", "server-runtime.json")),
    "No T3 runtime metadata",
  );
  return {
    origin,
    home,
    async pairing() {
      const { stdout } = await promisify(execFile)(
        cli,
        [
          "auth",
          "pairing",
          "create",
          "--json",
          "--base-dir",
          home,
          "--scope",
          "orchestration:read",
          "--scope",
          "orchestration:operate",
          "--scope",
          "terminal:operate",
        ],
        { cwd: work, env, timeout: 20_000 },
      );
      return JSON.parse(stdout).credential as string;
    },
  };
}

export const element = {
  pageUrl: "http://localhost:5173/demo",
  pageTitle: "Demo",
  tagName: "button",
  selector: "#save",
  htmlPreview: '<button id="save">Save</button>',
  componentName: "SaveButton",
  source: {
    fileName: "SaveButton.tsx",
    lineNumber: 8,
    columnNumber: 5,
    functionName: "SaveButton",
  },
  styles: "display: flex; color: rgb(33, 33, 33);",
};

export async function requestPreview(t: TestContext, endpoint: Endpoint, port: number) {
  let problem: Error | undefined;
  const tunnel = new Tunnel(endpoint, (error) => {
    if (error) problem = new Error(error);
  });
  const listener = await tunnel.listen();
  t.after(() => tunnel.close());
  const socket = connect(listener, "127.0.0.1");
  t.after(() => {
    socket.destroy();
  });
  await once(socket, "connect");
  socket.write(Buffer.from([5, 1, 0]));
  const [greeting] = await once(socket, "data");
  if (problem) throw problem;
  assert.deepEqual(greeting, Buffer.from([5, 0]));
  socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, port >> 8, port & 255]));
  const [answer] = await once(socket, "data");
  if (problem) throw problem;
  assert.equal(answer[1], 0);
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
  let response = "";
  for await (const bytes of socket) response += bytes;
  if (problem) throw problem;
  return response;
}
