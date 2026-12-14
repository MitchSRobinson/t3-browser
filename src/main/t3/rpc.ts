import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { AuthError } from "./auth";

export interface Endpoint {
  origin: string;
  token: string;
}

export function socketUrl(origin: string, path: string) {
  const url = new URL(path, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

interface Frame {
  _tag: string;
  requestId: string;
  values?: unknown[];
  exit?: {
    _tag: string;
    value?: unknown;
    cause?: Array<{
      error?: { _tag?: string; message?: string; requiredScope?: string };
      defect?: string;
    }>;
  };
}

function failure(frame: Frame) {
  const cause = frame.exit?.cause?.[0];
  const detail = cause?.error;
  if (detail?.requiredScope)
    return new AuthError(
      `T3 Code requires ${detail.requiredScope}. Pair again with that permission.`,
    );
  const reason = detail?.message ?? detail?._tag;
  return new Error(
    reason?.slice(0, 300) ||
      "T3 Code rejected this request. Check your permissions and server version.",
  );
}

// T3's Effect JSON RPC uses independent request ids on one socket. Each stream
// needs an Ack for every Chunk, including a chunk with multiple shell items.
export class Rpc {
  private socket: WebSocket;
  private clientId = randomUUID();
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private streams = new Map<string, (value: unknown) => void>();
  private lastFrame = Date.now();
  private heartbeat: NodeJS.Timeout;
  private stopped = false;

  constructor(
    endpoint: Endpoint,
    ready: () => void,
    private disconnected: (error: Error) => void,
  ) {
    this.socket = new WebSocket(socketUrl(endpoint.origin, "/ws?orchestrationProtocol=2"), {
      headers: { Authorization: `Bearer ${endpoint.token}` },
      handshakeTimeout: 15_000,
      maxPayload: 96 * 1024 * 1024,
    });
    this.socket.once("open", () => {
      if (!this.stopped) ready();
    });
    this.socket.on("unexpected-response", (_req, res) => {
      res.resume();
      this.finish(
        res.statusCode === 401 || res.statusCode === 403
          ? new AuthError("Session refused. Reconnect to T3 Code.")
          : new Error(
              res.statusCode === 426
                ? "T3 Code changed its orchestration protocol."
                : `Connection refused (HTTP ${res.statusCode}).`,
            ),
      );
    });
    this.socket.on("error", () => this.finish(new Error("Couldn’t reach the T3 Code socket.")));
    this.socket.on("close", () => this.finish(new Error("Disconnected from T3 Code.")));
    this.socket.on("message", (data) => {
      this.lastFrame = Date.now();
      try {
        const frames = JSON.parse(data.toString());
        for (const frame of Array.isArray(frames) ? frames : [frames]) this.receive(frame);
      } catch {
        this.finish(new Error("T3 Code returned an unexpected stream format."));
      }
    });
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastFrame > 60_000)
        this.finish(new Error("T3 Code stopped responding."));
      else if (this.socket.readyState === WebSocket.OPEN) this.write({ _tag: "Ping" });
    }, 20_000);
  }

  subscribe(tag: string, payload: unknown, onItem: (item: unknown) => void) {
    const id = String(this.nextId++);
    this.streams.set(id, onItem);
    this.write({ _tag: "Request", id, tag, payload, headers: [] });
    return () => {
      if (this.streams.delete(id)) this.write({ _tag: "Interrupt", requestId: id });
    };
  }

  // T3 schedules discovery scans only while it has a foreground activity
  // lease. Report the actual window state and let the host apply power policy.
  reportActivity(visible: boolean, focused: boolean, recentlyInteracted: boolean) {
    return this.call("server.reportClientActivity", {
      clientId: this.clientId,
      clientKind: "desktop-renderer",
      visible,
      focused,
      recentlyInteracted,
      scopes: [],
      observedAt: new Date().toISOString(),
      ttlMs: 45_000,
    });
  }

  call(tag: string, payload: unknown): Promise<unknown> {
    if (this.socket.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error("Reconnect this environment before sending."));
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("T3 Code didn’t confirm the request. Check the thread before retrying."));
      }, 30_000);
      this.pending.set(id, { timer, resolve, reject });
      this.write({ _tag: "Request", id, tag, payload, headers: [] });
    });
  }

  private write(frame: unknown) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  private receive(frame: Frame) {
    const id = String(frame.requestId);
    if (frame._tag === "Pong") return;
    if (frame._tag === "Defect")
      return this.finish(new Error("T3 Code reported a protocol error."));
    const stream = this.streams.get(id);
    if (frame._tag === "Chunk") {
      for (const value of frame.values ?? []) stream?.(value);
      this.write({ _tag: "Ack", requestId: id });
    } else if (frame._tag === "Exit") {
      if (stream)
        return this.finish(
          frame.exit?._tag === "Failure"
            ? failure(frame)
            : new Error("A T3 Code subscription ended."),
        );
      const task = this.pending.get(id);
      if (!task) return;
      clearTimeout(task.timer);
      this.pending.delete(id);
      if (frame.exit?._tag === "Success") task.resolve(frame.exit.value);
      else task.reject(failure(frame));
    }
  }

  private finish(error?: Error) {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.heartbeat);
    for (const task of this.pending.values()) {
      clearTimeout(task.timer);
      task.reject(error ?? new Error("The connection was closed."));
    }
    this.pending.clear();
    this.streams.clear();
    this.socket.terminate();
    if (error) this.disconnected(error);
  }

  close() {
    this.finish();
  }
}
