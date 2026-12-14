import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { promisify } from "node:util";
import WebSocket, { createWebSocketStream } from "ws";
import { isLoopback } from "../urls";
import { socketUrl, type Endpoint } from "./rpc";

const exec = promisify(execFile);
const maxConnections = 96;

// Chromium has implicit loopback bypass rules. Remove them *after* bypassing
// ordinary hosts, so public assets stay direct and localhost can never fall
// back to the user's machine on a tunnel failure.
export const proxyConfig = (port: number) => ({
  mode: "fixed_servers" as const,
  proxyRules: `socks5://127.0.0.1:${port}`,
  proxyBypassRules: "*,<-loopback>,169.254.0.0/16,fe80::/10",
});

export function parseConnect(buf: Buffer) {
  if (buf.length < 5) return;
  if (buf[0] !== 5 || buf[1] !== 1 || buf[2] !== 0) return { refusal: 7 };
  const type = buf[3];
  const size = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? buf[4]! + 1 : 0;
  if (!size) return { refusal: 8 };
  if (buf.length < 6 + size) return;
  const host = buf.subarray(4, 4 + size);
  const loopback =
    type === 1
      ? host[0] === 127
      : type === 4
        ? host.equals(Buffer.from("00000000000000000000000000000001", "hex")) ||
          host.subarray(0, 13).equals(Buffer.from("00000000000000000000ffff7f", "hex"))
        : isLoopback(host.subarray(1).toString("latin1"));
  const port = buf.readUInt16BE(4 + size);
  if (!loopback || !port) return { refusal: 2 };
  return { port, size: 6 + size };
}

const reply = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);

// Chromium cannot authenticate to SOCKS5. On multi-user hosts, verify
// the client side of this exact TCP connection before granting access.
async function ownedByUser(socket: Socket) {
  const { remotePort, localPort } = socket;
  if (!remotePort || !localPort || socket.remoteAddress !== "127.0.0.1") return false;
  const uid = process.getuid?.();
  if (process.platform === "darwin") {
    const { stdout } = await exec(
      "/usr/sbin/lsof",
      ["-nP", `-iTCP@127.0.0.1:${remotePort}`, "-F", "un"],
      { timeout: 5000 },
    );
    let owner = "";
    for (const line of stdout.split("\n")) {
      if (line.startsWith("u")) owner = line.slice(1);
      if (line === `n127.0.0.1:${remotePort}->127.0.0.1:${localPort}`) return owner === String(uid);
    }
    return false;
  }
  if (process.platform === "linux") {
    const endpoint = (port: number) =>
      `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
    const tcp = await readFile("/proc/net/tcp", "utf8");
    return tcp.split("\n").some((line) => {
      const fields = line.trim().split(/\s+/);
      return (
        fields[1] === endpoint(remotePort) &&
        fields[2] === endpoint(localPort) &&
        fields[7] === String(uid)
      );
    });
  }
  return false;
}

export class Tunnel {
  private sessions = new Set<Socket>();
  private server = createServer({ pauseOnConnect: true }, (socket) => this.accept(socket));
  constructor(
    private endpoint: Endpoint,
    private report: (problem?: string) => void,
  ) {}

  listen(): Promise<number> {
    if (!["darwin", "linux"].includes(process.platform)) {
      return Promise.reject(new Error("Remote routing currently requires macOS or Linux."));
    }
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        this.server.on("error", () =>
          this.report("The local preview tunnel stopped. Reconnect this environment."),
        );
        const address = this.server.address();
        if (!address || typeof address === "string")
          reject(new Error("No tunnel port was allocated."));
        else resolve(address.port);
      });
    });
  }

  private accept(socket: Socket) {
    if (this.sessions.size >= maxConnections) return socket.destroy();
    this.sessions.add(socket);
    socket.once("close", () => this.sessions.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setTimeout(15_000, () => socket.destroy());
    socket.setNoDelay(true);
    let greeting = true;
    let buffer = Buffer.alloc(0);
    const reject = (response: Buffer) => {
      socket.off("data", read);
      socket.end(response);
    };
    const read = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (greeting) {
        if (buffer.length < 2 || buffer.length < 2 + buffer[1]!) return;
        const length = 2 + buffer[1]!;
        if (buffer[0] !== 5 || !buffer.subarray(2, length).includes(0))
          return reject(Buffer.from([5, 255]));
        socket.write(Buffer.from([5, 0]));
        greeting = false;
        buffer = buffer.subarray(length);
      }
      const request = parseConnect(buffer);
      if (!request) return;
      if (request.refusal !== undefined) return reject(reply(request.refusal));
      socket.off("data", read);
      socket.pause();
      if (buffer.length > request.size) socket.unshift(buffer.subarray(request.size));
      this.connect(socket, request.port);
    };
    void ownedByUser(socket)
      .catch(() => false)
      .then((owned) => {
        if (socket.destroyed) return;
        if (!owned) {
          this.report("Couldn’t verify the local browser connection to the tunnel.");
          return reject(Buffer.from([5, 255]));
        }
        socket.on("data", read);
        socket.resume();
      });
  }

  private connect(socket: Socket, port: number) {
    const url = socketUrl(this.endpoint.origin, "/api/preview/tunnel");
    url.searchParams.set("port", String(port));
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${this.endpoint.token}` },
      perMessageDeflate: false,
      handshakeTimeout: 10_000,
    });
    let opened = false;
    socket.once("close", () => ws.terminate());
    ws.on("unexpected-response", (_req, res) => {
      res.resume();
      if (res.headers["x-t3-tunnel-disabled"]) {
        this.report(
          "Preview tunneling is turned off. Enable the preview tunnel in T3 Code on the remote machine.",
        );
      } else if (!res.headers["x-t3-tunnel-port-refused"]) {
        this.report(
          res.statusCode === 403 || res.statusCode === 401
            ? "T3 Code denied the tunnel. Pair again with terminal:operate."
            : `The remote preview endpoint returned HTTP ${res.statusCode}.`,
        );
      }
      ws.terminate();
    });
    ws.on("error", () => {
      if (!opened && !socket.destroyed) socket.end(reply(5));
      else socket.destroy();
    });
    ws.once("open", () => {
      if (socket.destroyed) return ws.terminate();
      opened = true;
      this.report();
      socket.setTimeout(0);
      socket.write(reply(0));
      const tunnel = createWebSocketStream(ws);
      tunnel.on("error", () => socket.destroy());
      tunnel.once("close", () => socket.end());
      socket.pipe(tunnel).pipe(socket);
    });
  }

  close() {
    this.server.close();
    for (const socket of this.sessions) socket.destroy();
  }
}
