import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { describe, localToken, permissions } from "../src/main/t3/auth";
import { linkedMachines, pairLinked } from "../src/main/t3/peers";
import { Rpc } from "../src/main/t3/rpc";
import { isolatedT3, requestPreview } from "./fixture";
import { httpFixture } from "./server";

test(
  "discover linked machines, load a preview via delegated pairing, and respect read-only links",
  { timeout: 90_000 },
  async (t) => {
    const primary = await isolatedT3(t);
    const remote = await isolatedT3(t);
    const previous = process.env.T3CODE_HOME;
    process.env.T3CODE_HOME = primary.home;
    t.after(() => {
      if (previous === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = previous;
    });
    const cli = (home: string, args: string[]) =>
      promisify(execFile)("t3", [...args, "--base-dir", home], {
        cwd: home,
        env: { PATH: process.env.PATH, T3CODE_HOME: home, HOME: home, TMPDIR: home },
        timeout: 20_000,
      });
    const admin = async (home: string) =>
      (await cli(home, ["auth", "session", "issue", "--token-only", "--ttl", "3m"])).stdout.trim();
    const connect = (token: string) =>
      new Promise<Rpc>((resolve, reject) => {
        const client = new Rpc({ origin: primary.origin, token }, () => resolve(client), reject);
        t.after(() => client.close());
      });
    const { environmentId: primaryId } = await describe(primary.origin);
    const { environmentId: remoteId } = await describe(remote.origin);
    const browser = await connect(await localToken());
    const list = async () => linkedMachines(await browser.call("peerLinks.names", {}), primaryId);
    assert.deepEqual(await list(), []);
    const operator = await connect(await admin(primary.home));
    const link = async (access: "full-access" | "read-only") => {
      const response = await fetch(remote.origin + "/api/auth/pairing-token", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + (await admin(remote.home)),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ purpose: "peer-link", access }),
      });
      assert.equal(response.status, 200);
      const { credential } = (await response.json()) as { credential: string };
      await operator.call("peerLinks.link", {
        url: remote.origin,
        access,
        pairingCode: credential,
      });
      assert.deepEqual(
        (await list()).map((row) => row.id),
        [remoteId],
      );
    };
    await link("full-access");
    const paired = await pairLinked(primaryId, remoteId);
    assert.equal(paired.meta.environmentId, remoteId);
    assert.equal(paired.origin, remote.origin);
    assert.equal((await permissions(remote.origin, paired.token, false)).readOnly, false);
    const grant = await fetch(remote.origin + "/api/auth/session", {
      headers: { Authorization: "Bearer " + paired.token },
    });
    const session = (await grant.json()) as { permissions: string[]; scopes: string[] };
    assert.deepEqual((session.permissions ?? session.scopes).sort(), [
      "orchestration:operate",
      "orchestration:read",
      "terminal:operate",
    ]);
    const preview = await httpFixture(t, (_req, res) => res.end("Linked site"));
    assert.match(await requestPreview(t, paired, preview.port), /Linked site/);
    await operator.call("peerLinks.unlink", { environmentId: remoteId });
    assert.deepEqual(await list(), []);
    await link("read-only");
    await assert.rejects(pairLinked(primaryId, remoteId), /doesn’t allow client pairing/);
    await operator.call("peerLinks.unlink", { environmentId: remoteId });
    assert.deepEqual(await list(), []);
  },
);
