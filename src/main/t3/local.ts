import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, normalize, parse } from "node:path";
import { promisify } from "node:util";
import type { Server } from "../../shared";
import { isLoopback } from "../urls";
import type { Directory } from "./discovery";

const exec = promisify(execFile);
const executable = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";
const webRuntime =
  /^(?:node(?:js)?|bun|deno|vite|next-server(?:\s.*)?|webpack(?:-dev-server)?|astro|parcel)$/i;
const maxUrls = 32;

interface SocketOwner {
  pid: number;
  port: number;
  name: string;
}

export interface LocalListener extends SocketOwner {
  cwd: string;
  removed: boolean;
}

export interface CheckoutMatch extends SocketOwner {
  threadId?: string;
  removed: boolean;
}

// Read only this user's socket metadata and the cwd of web runtimes. The
// browser never reads process environments or sends trial requests to ports.
async function lsof(args: string[]) {
  try {
    return (
      await exec(executable, ["-nP", "-a", ...args], { timeout: 3500, maxBuffer: 2 * 1024 * 1024 })
    ).stdout;
  } catch (error) {
    // A process may exit between the socket and directory lookups.
    const failure = error as { code?: number; stdout?: string };
    if (failure.code === 1) return failure.stdout ?? "";
    throw error;
  }
}

export function parseListeners(raw: string): SocketOwner[] {
  const sockets = new Map<number, SocketOwner | null>();
  let pid = 0;
  let name = "";
  for (const value of raw.split("\0")) {
    const field = value.replace(/^\n/, "");
    if (field.startsWith("p")) {
      pid = Number(field.slice(1));
      name = "";
    }
    if (field.startsWith("c")) name = field.slice(1);
    if (!field.startsWith("n") || !Number.isSafeInteger(pid) || pid <= 0) continue;
    const match = /^n(.+):(\d+)$/.exec(field);
    if (!match) continue;
    const host = match[1]!;
    const port = Number(match[2]);
    if (host !== "*" && host !== "0.0.0.0" && host !== "[::]" && !isLoopback(host)) continue;
    if (port < 1024 || port > 65535 || port === 9229 || port === 9222) continue;
    // Never infer an owner when IPv4 and IPv6 belong to different PIDs.
    if ((sockets.has(port) && sockets.get(port)?.pid !== pid) || !webRuntime.test(name)) {
      sockets.set(port, null);
    } else sockets.set(port, { pid, name, port });
  }
  return [...sockets.values()].filter((owner): owner is SocketOwner => !!owner);
}

export function parseDirectories(raw: string) {
  const rows = new Map<number, { cwd: string; inode?: string }>();
  let pid = 0;
  let inode: string | undefined;
  for (const value of raw.split("\0")) {
    const field = value.replace(/^\n/, "");
    if (field.startsWith("p")) {
      pid = Number(field.slice(1));
      inode = undefined;
    }
    if (field.startsWith("i")) inode = field.slice(1);
    if (field.startsWith("n/") && pid > 0) rows.set(pid, { cwd: field.slice(1), inode });
  }
  return rows;
}

export async function localListeners(): Promise<LocalListener[]> {
  const uid = process.getuid?.();
  if (uid === undefined || !["darwin", "linux"].includes(process.platform)) return [];
  const sockets = parseListeners(
    await lsof(["-u", String(uid), "-iTCP", "-sTCP:LISTEN", "-F0pcn"]),
  );
  if (!sockets.length) return [];
  const pids = [...new Set(sockets.map((s) => s.pid))];
  const directories = parseDirectories(
    await lsof(["-u", String(uid), "-p", pids.join(","), "-d", "cwd", "-F0pfin"]),
  );
  const results: LocalListener[] = [];
  await Promise.all(
    sockets.map(async (socket) => {
      const directory = directories.get(socket.pid);
      if (!directory) return;
      const { cwd, inode } = directory;
      let removed: boolean;
      try {
        const info = await stat(cwd, { bigint: true });
        removed = !!inode && info.ino.toString() !== inode;
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
        removed = true;
      }
      results.push({ ...socket, cwd, removed });
    }),
  );
  return results.sort((a, b) => a.port - b.port);
}

function checkoutPath(value: string) {
  const path = normalize(value).replace(/\/+$/, "");
  // macOS returns physical paths in lsof even when a project was opened
  // through one of the standard system symlinks. Keep path case intact.
  return process.platform === "darwin" && /^\/(var|tmp|etc)(?:\/|$)/.test(path)
    ? "/private" + path
    : path;
}

// Use the most specific containing checkout. A newer or running thread is
// not proof of ownership when several threads share that same directory.
export function checkoutMatches(directory: Directory, listeners: LocalListener[]) {
  const matches = new Map<number, CheckoutMatch>();
  if (!listeners.length) return matches;
  const roots = new Map<string, string[]>();
  for (const row of directory.threads.values()) {
    const root = row.worktreePath ?? directory.roots.get(row.projectId);
    if (!root || !isAbsolute(root) || !directory.projects.has(row.projectId)) continue;
    const key = checkoutPath(root);
    if (!roots.has(key)) roots.set(key, []);
    if (!directory.isSettled(row.id)) roots.get(key)!.push(row.id);
  }
  for (const { pid, port, name, cwd, removed } of listeners) {
    if (removed) {
      matches.set(port, { pid, port, name, removed: true });
      continue;
    }
    let path = checkoutPath(cwd);
    if (!isAbsolute(path)) continue;
    while (path !== parse(path).root) {
      const owners = roots.get(path);
      if (owners) {
        if (owners.length)
          matches.set(port, {
            pid,
            port,
            name,
            removed: false,
            threadId: owners.length === 1 ? owners[0] : undefined,
          });
        break;
      }
      path = dirname(path);
    }
  }
  return matches;
}

export function configuredUrls(watched: string[], matches: Map<number, CheckoutMatch>) {
  const urls = [...watched];
  const covered = new Set(
    watched.map((raw) => {
      const url = new URL(raw);
      return Number(url.port || (url.protocol === "https:" ? 443 : 80));
    }),
  );
  for (const { port, removed } of matches.values()) {
    if (urls.length >= maxUrls) break;
    if (!removed && !covered.has(port)) urls.push(`http://localhost:${port}/`);
  }
  return urls;
}

export function resolveServers(
  directory: Directory,
  servers: Server[],
  matches: Map<number, CheckoutMatch>,
  watched: string[] = [],
  localBrowserPid?: number,
) {
  // The T3 process watcher may see agents launched by another T3 home.
  // An absent owner is not permission to attach that server to this one.
  const explicit = new Set(watched.map((raw) => new URL(raw).port));
  const visible = servers.filter((s) => {
    // The browser's SOCKS listeners can inherit a T3 thread marker. A
    // process with the same PID on a linked machine is unrelated.
    if (localBrowserPid !== undefined && s.pid === localBrowserPid) return false;
    return !s.threadId || directory.threads.has(s.threadId) || explicit.has(String(s.port));
  });
  return visible.map((server): Server => {
    const match = matches.get(server.port);
    const owner = match && (server.pid === null || match.pid === server.pid) ? match : undefined;
    if (owner?.removed) return { ...server, inactive: "removed" };
    if (directory.isSettled(server.threadId)) return { ...server, inactive: "settled" };
    if (server.threadId || !owner) return server;
    return {
      ...server,
      pid: owner.pid,
      processName: server.processName ?? owner.name,
      checkoutThreadId: owner.threadId,
    };
  });
}
