import assert from "node:assert/strict";
import test from "node:test";
import { Directory } from "../src/main/t3/discovery";
import {
  checkoutMatches,
  configuredUrls,
  parseDirectories,
  parseListeners,
  resolveServers,
  type LocalListener,
} from "../src/main/t3/local";
import { firstLiveTab, prune, reconcile } from "../src/main/tabs";
import type { Server, Tab } from "../src/shared";

const root = "/checkout/active";
const project = { id: "project", title: "Demo", workspaceRoot: "/project" };
const live = {
  id: "live",
  projectId: project.id,
  title: "Current work",
  branch: "feature",
  worktreePath: root,
  status: "running",
  activeRunId: "run",
  updatedAt: "2026-12-14",
};
const old = {
  ...live,
  id: "old",
  activeRunId: null,
  worktreePath: "/checkout/old",
  title: "Old work",
  status: "completed",
};
function directory(extra: object[] = []) {
  const dir = new Directory("here");
  dir.apply({
    kind: "snapshot",
    snapshot: { projects: [project], threads: [live, old, ...extra] },
  });
  return dir;
}
const web = (port: number, threadId: string | null = null): Server => ({
  url: `http://localhost:${port}/`,
  port,
  pid: port + 1000,
  processName: "node",
  threadId,
  owner: threadId ? "agent" : null,
});
const listener = (port: number, cwd = root + "/apps/site", removed = false): LocalListener => ({
  port,
  pid: port + 1000,
  cwd,
  name: "node",
  removed,
});
const settle = (dir: Directory, id: string) =>
  dir.apply({
    kind: "thread.patched",
    location: "active",
    threadId: id,
    patch: { settledAt: "2026-12-14T12:00:00Z" },
  });

test("read same-user lsof fields for web runtimes and reject external, ambiguous and non-web sockets", () => {
  const processes = [
    "p12\0cnode\0\nf20\0n[::1]:5174\0\nf21\0n127.0.0.1:5174\0\n",
    "p13\0cnode\0\nf26\0n127.0.0.1:6791\0\nf27\0n192.168.1.20:3000\0\n",
    "p14\0cother\0\nf11\0n127.0.0.1:4000\0\n",
    "p15\0cbun\0\nf32\0n*:3100\0\nf33\0n[::1]:4000\0\n",
    "p16\0cnode\0\nf40\0n127.0.0.1:9229\0\n",
  ];
  assert.deepEqual(parseListeners(processes.join("")), [
    { pid: 12, port: 5174, name: "node" },
    { pid: 13, port: 6791, name: "node" },
    { pid: 15, port: 3100, name: "bun" },
  ]);
  const rows = parseDirectories(
    "p12\0\nfcwd\0i27093\0n/checkout/A B/site\0\np13\0\nfcwd\0n/other\0\n",
  );
  assert.deepEqual(rows.get(12), { cwd: "/checkout/A B/site", inode: "27093" });
  assert.equal(rows.get(13)?.inode, undefined);
});

test("replace the active stale worktree with its live sibling without relabelling the saved tabs", () => {
  const dir = directory(),
    tabs: Tab[] = [];
  const stale = [web(5173, "old"), web(6790, "old")];
  reconcile(tabs, dir, stale, 10);
  const previous = tabs[0]!;
  previous.url += "profile";
  settle(dir, "old");
  const candidates = checkoutMatches(dir, [
    listener(5173, old.worktreePath + "/apps/site", true),
    listener(5174),
    listener(6790, old.worktreePath + "/apps/site", true),
    listener(6791),
  ]);
  assert.deepEqual(configuredUrls([], candidates), [
    "http://localhost:5174/",
    "http://localhost:6791/",
  ]);
  const effective = resolveServers(dir, [...stale, web(5174), web(6791)], candidates);
  const result = reconcile(tabs, dir, effective, 20);
  assert.deepEqual(result.stopped, [tabs[0]!.id, tabs[1]!.id]);
  assert.deepEqual(
    tabs.filter((t) => t.online).map((t) => [t.server.port, t.destination?.threadId]),
    [
      [5174, "live"],
      [6791, "live"],
    ],
  );
  assert.equal(firstLiveTab(tabs, previous)?.server.port, 5174);
  assert.equal(previous.server.inactive, "removed");
  assert.equal(previous.destination?.threadId, "old");
  assert.equal(previous.url, "http://localhost:5173/profile");
  const empty: Tab[] = [];
  reconcile(empty, dir, effective);
  assert.equal(empty.length, 2);
});

test("settling and reopening a thread changes eligibility without a new process or port", () => {
  const dir = directory(),
    tabs: Tab[] = [];
  const server = web(5173, "old");
  const update = () => reconcile(tabs, dir, resolveServers(dir, [server], new Map()));
  update();
  assert.equal(tabs[0]?.online, true);
  assert.ok(settle(dir, "old"));
  update();
  assert.equal(tabs[0]?.online, false);
  assert.equal(tabs[0]?.server.inactive, "settled");
  assert.equal(dir.search("old").length, 0);
  assert.equal(dir.destination("old"), undefined);
  dir.apply({
    kind: "thread.patched",
    location: "active",
    threadId: "old",
    patch: { settledOverride: "active" },
  });
  update();
  assert.equal(tabs[0]?.online, true);
  assert.equal(tabs[0]?.server.inactive, undefined);
  assert.equal(tabs.length, 1);
});

test("only one exact, most-specific active checkout may infer a feedback destination", () => {
  const dir = directory([
    { ...live, id: "also-live" },
    { ...live, id: "nested", worktreePath: root + "/nested" },
  ]);
  const listeners = [
    listener(3000),
    listener(3001, root + "-other/ui"),
    listener(3002, root + "/nested/web"),
    listener(3003, "/elsewhere"),
  ];
  const matches = checkoutMatches(dir, listeners);
  assert.equal(matches.get(3000)?.threadId, undefined);
  assert.ok(matches.has(3000));
  assert.ok(!matches.has(3001));
  assert.equal(matches.get(3002)?.threadId, "nested");
  assert.ok(!matches.has(3003));
  settle(dir, "also-live");
  settle(dir, "nested");
  const next = checkoutMatches(dir, listeners);
  assert.equal(next.get(3000)?.threadId, "live");
  assert.ok(!next.has(3002));
});

test("native owner and PID win over inference and explicit URLs use the budget first", () => {
  const dir = directory();
  const matches = checkoutMatches(
    dir,
    Array.from({ length: 40 }, (_, i) => listener(3000 + i)),
  );
  const watched = "https://localhost:3000/app";
  const urls = configuredUrls([watched], matches);
  assert.equal(urls.length, 32);
  assert.equal(urls[0], watched);
  assert.ok(!urls.includes("http://localhost:3000/"));
  const owned = web(3000, "old");
  const reused = { ...web(3001), pid: 77 };
  assert.deepEqual(resolveServers(dir, [owned, reused], matches), [owned, reused]);
  const tabs: Tab[] = [];
  const inferred = resolveServers(dir, [web(3002)], matches);
  reconcile(tabs, dir, inferred);
  assert.equal(tabs[0]!.destination?.threadId, "live");
  tabs[0]!.destination = dir.destination("old");
  reconcile(tabs, dir, inferred);
  assert.equal(tabs[0]!.destination?.threadId, "old");
});

test("exclude our own preview listener only from local discovery", () => {
  const dir = directory();
  const tunnel = { ...web(52224, "live"), processName: "T3 Browser" };
  const site = web(5174, "live");
  const servers = [site, tunnel];
  assert.deepEqual(resolveServers(dir, servers, new Map(), [tunnel.url], tunnel.pid!), [site]);
  assert.deepEqual(resolveServers(dir, servers, new Map()), servers);
});

test("another T3 home's listener cannot inherit the current checkout's thread", () => {
  const dir = directory();
  const matches = checkoutMatches(dir, [listener(5174)]);
  const foreign = web(5174, "elsewhere");
  assert.equal(matches.get(5174)?.threadId, "live");
  assert.deepEqual(resolveServers(dir, [foreign], matches), []);
  const watched = resolveServers(dir, [foreign], matches, [foreign.url]);
  const tabs: Tab[] = [];
  reconcile(tabs, dir, watched);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0]!.online, true);
  assert.equal(tabs[0]!.destination, undefined);
  assert.equal(firstLiveTab(tabs), undefined);
});

test("prune only unopened foreign placeholders on upgrade and preserve user selections", () => {
  const dir = directory();
  const tabs: Tab[] = [];
  const foreign = [5000, 5001, 5002, 5003, 5004].map((port) => web(port, "elsewhere"));
  // Older versions saved these as tabs before checking the operator's T3 home.
  reconcile(tabs, dir, [...foreign, web(5173, "old"), web(5174)], 1);
  tabs[1]!.pinned = true;
  tabs[2]!.title = "Previously opened";
  tabs[3]!.url += "settings";
  const active = tabs[4]!.id;
  reconcile(tabs, dir, [], 2);
  assert.deepEqual(prune(tabs, active, 3), tabs.slice(1));
});
