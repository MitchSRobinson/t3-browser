import { z } from "zod";
import type { LinkedMachine } from "../../shared";
import { isLoopback } from "../urls";
import { describe, exchange, localOrigin, withPairingSession } from "./auth";
import { Rpc } from "./rpc";

const machine = z.object({ environmentId: z.string().min(1).max(255), label: z.string() });
const names = z.object({ links: z.array(machine) });

// Only names and ids leave the main process. The list may include a machine
// already connected manually, or two different machines with the same name.
export function linkedMachines(value: unknown, primaryId: string): LinkedMachine[] {
  const result = new Map<string, LinkedMachine>();
  for (const { environmentId: id, label } of names.parse(value).links) {
    if (id !== primaryId) result.set(id, { id, name: label.trim() || id });
  }
  return [...result.values()];
}

export function pairingOrigins(urls: string[]) {
  const origins = new Set<string>();
  for (const raw of urls) {
    const url = URL.parse(raw);
    if (!url || url.username || url.password || url.search || url.hash || url.pathname !== "/")
      continue;
    if (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname))) {
      origins.add(url.origin);
    }
  }
  return [...origins];
}

const reasons = {
  link_access:
    "This link doesn’t allow client pairing. Use Pair remote to authorize the browser separately.",
  version: "This T3 Code version needs a manual pairing link. Choose Pair remote.",
  refused: "The remote machine declined browser pairing. Check its sharing settings.",
  unreachable: "T3 Code couldn’t reach the linked machine. Check that it’s online and try again.",
};
const pairing = z.discriminatedUnion("type", [
  machine.extend({
    type: z.literal("credential"),
    urls: z.array(z.string()),
    credential: z.string().min(1),
  }),
  machine.extend({
    type: z.literal("unsupported"),
    reason: z.enum(["link_access", "version", "refused", "unreachable"]),
  }),
]);

async function requestPairing(origin: string, token: string, environmentId: string) {
  const rpc = await new Promise<Rpc>((resolve, reject) => {
    const client = new Rpc({ origin, token }, () => resolve(client), reject);
  });
  try {
    const result = pairing.safeParse(await rpc.call("peerLinks.pairClient", { environmentId }));
    if (!result.success) throw new Error("T3 Code returned an invalid pairing response.");
    return result.data;
  } finally {
    rpc.close();
  }
}

// Use T3's delegated pairing flow. Its existing peer login stays on the T3
// server. Only a one-time credential for the chosen client is returned.
export async function pairLinked(primaryId: string, environmentId: string) {
  const origin = await localOrigin();
  if (primaryId === environmentId || (await describe(origin)).environmentId !== primaryId)
    throw new Error("The primary environment changed. Reconnect it before pairing this machine.");
  const result = await withPairingSession((token) => requestPairing(origin, token, environmentId));
  if (result.environmentId !== environmentId)
    throw new Error("T3 returned a different environment.");
  if (result.type === "unsupported") throw new Error(reasons[result.reason]);
  const origins = pairingOrigins(result.urls);
  if (!origins.length) throw new Error("Use Pair remote with an HTTPS address for this machine.");
  for (const remote of origins) {
    const meta = await describe(remote).catch(() => undefined);
    if (meta?.environmentId !== environmentId) continue;
    // Never retry a one-time credential at a second address after an exchange.
    const token = await exchange(remote, result.credential);
    return { origin: remote, meta, token };
  }
  throw new Error("None of the linked addresses answered as the selected machine.");
}
