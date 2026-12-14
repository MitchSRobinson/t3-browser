import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createServer, type TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { _electron } from "playwright-core";
import { WebSocketServer } from "ws";
import { isolatedT3, listen, until } from "./fixture";
import { httpFixture } from "./server";

// Model the HTTPS entry point of a private machine. Forward decrypted bytes
// only to the temporary T3 server. No global trust or T3 settings change.
async function httpsEntry(t: TestContext, home: string, origin: string) {
  const cert = join(home, "test.crt"),
    key = join(home, "test.key"),
    config = join(home, "test.cnf");
  await writeFile(
    config,
    [
      "[req]",
      "prompt=no",
      "distinguished_name=dn",
      "x509_extensions=extensions",
      "[dn]",
      "CN=localhost",
      "[extensions]",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
      "basicConstraints=critical,CA:TRUE",
    ].join("\n"),
  );
  await promisify(execFile)("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-keyout",
    key,
    "-out",
    cert,
    "-config",
    config,
  ]);
  const requests: string[] = [];
  const clients = new Set<TLSSocket>();
  const proxy = createServer(
    { cert: await readFile(cert), key: await readFile(key), ALPNProtocols: ["http/1.1"] },
    (socket) => {
      clients.add(socket);
      const upstream = connect(Number(new URL(origin).port), "127.0.0.1");
      socket.once("data", (data) => {
        const path = data.toString("ascii", 0, 128).split(" ")[1];
        if (path) requests.push(path);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
      socket.on("close", () => {
        clients.delete(socket);
        upstream.destroy();
      });
      upstream.pipe(socket).pipe(upstream);
    },
  );
  t.after(() => {
    for (const client of clients) client.destroy();
    proxy.close();
  });
  const port = await listen(proxy);
  return { cert, requests, address: `https://127.0.0.1:${port}` };
}

test(
  "Electron pairs over HTTPS and carries a page, backend requests and HMR through T3's WSS tunnel",
  { timeout: 95_000 },
  async (t) => {
    const { home, origin, pairing } = await isolatedT3(t);
    const { cert, requests, address } = await httpsEntry(t, home, origin);
    const api = await httpFixture(t, (_req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.end("API ready");
    });
    const hmrServer = await httpFixture(t, (_req, res) => res.end("Waiting"));
    const hmr = new WebSocketServer({ server: hmrServer.http });
    hmr.on("connection", (socket) => socket.send("HMR ready"));
    t.after(() => {
      for (const peer of hmr.clients) peer.terminate();
      hmr.close();
    });
    const web = await httpFixture(t, (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><title>TLS test</title><h1>Test</h1>
      <script>
      Promise.all([
        fetch("http://localhost:${api.port}/").then(res=>res.text()),
        new Promise(resolve=>{
          const socket=new WebSocket("ws://localhost:${hmrServer.port}/hmr");
          socket.onmessage=event=>resolve(event.data);
        })
      ]).then(results=>document.title=results.join(" and "));
      </script>`);
    });
    const profile = join(home, "browser");
    await mkdir(profile);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({
      args: ["--use-mock-keychain", "--disable-gpu", "."],
      env: {
        ...(env as Record<string, string>),
        T3_BROWSER_DATA_DIR: profile,
        T3CODE_HOME: home,
        NODE_EXTRA_CA_CERTS: cert,
      },
      timeout: 20_000,
    });
    try {
      const ui = await app.firstWindow();
      ui.setDefaultTimeout(12_000);
      const state = () => ui.evaluate(() => window.browser.initial());
      await ui.locator(".choice").nth(1).click();
      await ui.getByLabel("Pairing link or server address").fill(address);
      await ui.getByLabel("Pairing code").fill(await pairing());
      await ui.getByRole("button", { name: "Pair environment", exact: true }).click();
      await until(async () => {
        const [environment] = (await state()).environments;
        if (environment?.problem) throw new Error(environment.problem);
        const error = await ui
          .locator("dialog [role=alert]")
          .textContent({ timeout: 100 })
          .catch(() => null);
        if (error) throw new Error(error);
        return environment?.status === "connected";
      }, "T3 pairing over HTTPS did not finish");
      const environment = (await state()).environments[0]!;
      assert.equal(environment.origin, address);
      assert.equal(environment.local, false);
      await ui.getByRole("button", { name: "Watch a server" }).click();
      await ui.getByLabel("Server address").fill("localhost:" + web.port);
      await ui.getByRole("button", { name: "Watch server" }).click();
      await ui
        .locator(".server-main")
        .filter({ hasText: ":" + web.port })
        .click({ timeout: 25_000 });
      await until(async () => {
        const snapshot = await state();
        const problem = snapshot.environments[0]?.tunnelProblem || snapshot.navigation.error;
        if (problem) throw new Error(problem);
        return snapshot.tabs.some(
          (tab) => tab.server.port === web.port && tab.title === "API ready and HMR ready",
        );
      }, "The real remote preview did not complete its backend and WebSocket requests");
      assert.ok(requests.some((path) => path.startsWith("/ws?orchestrationProtocol=2")));
      for (const port of [web.port, api.port, hmrServer.port]) {
        assert.ok(
          requests.includes("/api/preview/tunnel?port=" + port),
          "Missing T3 preview tunnel for port " + port,
        );
      }
    } finally {
      await app.close();
    }
  },
);
