import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { TestContext } from "node:test";
import { WebSocketServer, WebSocket, createWebSocketStream } from "ws";
import { listen } from "./fixture";

export async function httpFixture(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const http = createServer(handler);
  const port = await listen(http);
  t.after(() => {
    http.closeAllConnections();
    http.close();
  });
  return { http, port };
}

export async function simulatedEnvironment(
  t: TestContext,
  name: string,
  mainPort: number,
  apiPort: number,
) {
  const token = crypto.randomUUID();
  const id = crypto.randomUUID();
  const attachments: unknown[] = [];
  const messages: Record<string, unknown>[] = [];
  const history: number[] = [];
  const streams = new Map<WebSocket, string>();
  const shells = new Map<WebSocket, string>();
  const listener = new WebSocketServer({ noServer: true });
  const api = await httpFixture(t, (_, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(name + " API");
  });
  const hmr = new WebSocketServer({ server: api.http });
  hmr.on("connection", (ws) => ws.send(name + " HMR"));
  const web = await httpFixture(t, (req, res) => {
    if (req.url === "/empty-error") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end();
      return;
    }
    if (req.url === "/missing") {
      res.writeHead(404, { "Content-Type": "text/html" });
      res.end("<title>Page not found</title><h1>Missing project</h1>");
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html>
      <html><head><title>${name} ${req.url === "/details" ? "details" : "studio"}</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
      * {box-sizing:border-box}
      body{background:#f7f7f4;color:#292c2c;font:15px system-ui;margin:0;padding:36px 6%}
      nav {display:flex;align-items:center;gap:28px;font-weight:500;font-size:13px}
      nav b{margin-right:auto;font-size:18px}
      nav i{background:#ee906d;display:inline-block;width:16px;height:16px;border-radius:50%;margin-right:7px}
      a{color:#565e61;text-decoration:none}
      main{margin:clamp(35px,10vh,135px) auto;max-width:820px}
      h1{font-size:clamp(32px,4vw,60px);letter-spacing:-.055em;margin:8px 0 20px;line-height:1.1;font-weight:560}
      button{border:0;border-radius:9px;background:#233531;color:white;padding:12px 18px;font-weight:540;cursor:pointer}
      p{color:#79807f}article{margin-top:30px;background:#e3e9e4;min-height:190px;border-radius:18px;padding:26px;display:flex;align-items:end;gap:8px;overflow:hidden}
      article span{width:100%;border-radius:5px 5px 0 0;background:#507266}
      </style></head>
      <body><nav><b><i></i>${name}</b><a href="/">Overview</a><a href="/details" id="details">Activity</a></nav>
      <main><p>Workspace overview</p><h1>Project activity</h1>
        <button id="save" onclick="this.innerText='Clicked'">Save changes</button>
        <article>${[36, 52, 50, 65, 95, 61, 62, 75, 86, 97, 83, 108, 115, 91, 119, 133, 128, 135].map((n) => '<span style="height:' + n + 'px"></span>').join("")}</article>
      </main>
      <script>
        document.getElementById("save").__reactFiber$fixture={_debugSource:{fileName:"Actions.tsx",lineNumber:17,columnNumber:9},_debugOwner:{type:{displayName:"SaveButton"}}};
        window.api="waiting";window.hmr="waiting";
        fetch("http://localhost:${apiPort}/").then(r=>r.text()).then(text=>window.api=text);
        new WebSocket("ws://localhost:${apiPort}/hmr").onmessage=e=>window.hmr=e.data;
        window.initialCookie=document.cookie;
        document.cookie="site=${name}; path=/";
        localStorage.setItem("site","${name}");
      </script></body></html>`);
  });
  const server = await httpFixture(t, (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/.well-known/t3/environment") {
      return void res.end(
        JSON.stringify({
          environmentId: id,
          label: name,
          serverVersion: "0.1.16",
          orchestrationProtocolVersion: 2,
        }),
      );
    }
    if (req.url === "/oauth/token" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => {
        body += d;
      });
      req.on("end", () => {
        if (new URLSearchParams(body).get("subject_token") !== "fixture") {
          res.statusCode = 401;
          res.end("{}");
          return;
        }
        res.end(JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600 }));
      });
      return;
    }
    if (req.url === "/api/auth/session" && req.headers.authorization === "Bearer " + token) {
      return void res.end(
        JSON.stringify({
          authenticated: true,
          scopes: ["orchestration:read", "orchestration:operate", "terminal:operate"],
        }),
      );
    }
    res.statusCode = 403;
    res.end("{}");
  });
  const base = `http://127.0.0.1:${server.port}`;
  const details = {
    id: "thread-1",
    title: "Refine dashboard",
    projectId: "project-1",
    status: "running",
    activeRunId: "run-1",
    branch: "main",
    updatedAt: new Date().toISOString(),
  };
  const meta = {
    projects: [
      { id: "project-1", title: "Atlas" },
      { id: "project-2", title: "Website" },
    ],
    threads: [
      details,
      {
        ...details,
        id: "thread-2",
        title: "Rework navigation",
        projectId: "project-2",
        status: "idle",
        activeRunId: null,
      },
    ],
  };
  let servers = [
    {
      port: mainPort,
      url: `http://localhost:${mainPort}/`,
      pid: 100,
      processName: "Vite",
      agent: { threadId: "thread-1" },
      terminal: null,
    },
    {
      port: apiPort,
      url: `http://localhost:${apiPort}/`,
      pid: 101,
      processName: "Storybook",
      agent: { threadId: "thread-2" },
      terminal: null,
    },
  ];
  const chunk = (ws: WebSocket, requestId: string, values: unknown[]) =>
    ws.send(JSON.stringify({ _tag: "Chunk", requestId, values }));
  let reject = false;
  server.http.on("upgrade", (req, socket, head) => {
    if (req.headers.authorization !== "Bearer " + token) return socket.destroy();
    const url = new URL(req.url!, base);
    if (url.pathname === "/api/preview/tunnel") {
      const port = Number(url.searchParams.get("port"));
      history.push(port);
      if (port !== mainPort && port !== apiPort)
        return socket.end("HTTP/1.1 404 Not Found\r\nx-t3-tunnel-port-refused: 1\r\n\r\n");
      return listener.handleUpgrade(req, socket, head, (ws) => {
        const local = connect(port === mainPort ? web.port : api.port, "127.0.0.1");
        const stream = createWebSocketStream(ws);
        stream.on("error", () => local.destroy());
        local.on("error", () => ws.terminate());
        ws.on("close", () => local.destroy());
        ws.on("error", () => local.destroy());
        local.pipe(stream).pipe(local);
      });
    }
    if (url.pathname !== "/ws" || url.searchParams.get("orchestrationProtocol") !== "2")
      return socket.destroy();
    listener.handleUpgrade(req, socket, head, (ws) => {
      ws.on("close", () => {
        streams.delete(ws);
        shells.delete(ws);
      });
      ws.on("error", () => ws.terminate());
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg._tag === "Ping") return ws.send(JSON.stringify({ _tag: "Pong" }));
        if (msg._tag !== "Request") return;
        const success = (value: unknown) =>
          ws.send(
            JSON.stringify({ _tag: "Exit", requestId: msg.id, exit: { _tag: "Success", value } }),
          );
        if (msg.tag === "orchestration.subscribeShell") {
          shells.set(ws, msg.id);
          chunk(ws, msg.id, [{ kind: "snapshot", snapshot: meta }, { kind: "synchronized" }]);
        } else if (msg.tag === "subscribeDiscoveredLocalServers") {
          streams.set(ws, msg.id);
          chunk(ws, msg.id, [{ servers }]);
        } else if (msg.tag === "assets.persistChatAttachments") {
          const saved = msg.payload.attachments.map(
            (img: { sizeBytes: number; name: string; mimeType: string }) => ({
              id: crypto.randomUUID(),
              type: "image",
              mimeType: img.mimeType,
              name: img.name,
              sizeBytes: img.sizeBytes,
            }),
          );
          attachments.push(...saved);
          success({ attachments: saved });
        } else if (msg.tag === "orchestration.dispatchCommand") {
          if (reject)
            return ws.send(
              JSON.stringify({
                _tag: "Exit",
                requestId: msg.id,
                exit: {
                  _tag: "Failure",
                  cause: [
                    { _tag: "Fail", error: { message: "The test server rejected delivery." } },
                  ],
                },
              }),
            );
          messages.push(msg.payload);
          success({ sequence: 100 });
        } else success({});
      });
    });
  });
  t.after(() => {
    for (const pool of [listener, hmr]) {
      for (const client of pool.clients) client.terminate();
      pool.close();
    }
  });
  const main = servers[0]!;
  return {
    base,
    id,
    messages,
    attachments,
    history,
    failDelivery(value: boolean) {
      reject = value;
    },
    stop() {
      servers = servers.filter((s) => s.port !== mainPort);
      for (const [ws, id] of streams) chunk(ws, id, [{ servers }]);
    },
    start() {
      servers = [{ ...main, pid: 103 }, ...servers];
      for (const [ws, id] of streams) chunk(ws, id, [{ servers }]);
    },
    disconnect() {
      for (const ws of shells.keys()) ws.terminate();
    },
    title(title: string) {
      details.title = title;
      for (const [ws, id] of shells)
        chunk(ws, id, [
          { kind: "thread.patched", location: "active", threadId: details.id, patch: { title } },
        ]);
    },
  };
}
