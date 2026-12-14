import assert from "node:assert/strict";
import test from "node:test";
import { Directory, parseServers } from "../src/main/t3/discovery";
import { offlineRetention, prune, reconcile, tabId } from "../src/main/tabs";
import type { Server, Tab } from "../src/shared";

const project = { id: "p", title: "Demo" };
const row = {
  id: "one",
  projectId: "p",
  title: "Build form",
  branch: "feat/form",
  activeRunId: "run",
  status: "running",
  updatedAt: "2026-12-01T00:00:00Z",
};
const snapshot = {
  kind: "snapshot",
  snapshot: { projects: [project], threads: [row, { ...row, id: "two", title: "Tests" }] },
};
const server: Server = {
  port: 5173,
  url: "http://localhost:5173/",
  pid: 10,
  processName: "node",
  owner: "agent",
  threadId: "one",
};

function loaded(id = "local") {
  const dir = new Directory(id);
  dir.apply(snapshot);
  return dir;
}

test("a repository enrichment snapshot merges labels without dropping thread ownership", () => {
  const dir = loaded();
  dir.apply({
    kind: "snapshot",
    resolvedRepositoryIdentityRoots: ["/repo"],
    snapshot: { projects: [{ id: "p", title: "Updated" }], threads: [] },
  });
  assert.deepEqual(dir.destination("one"), {
    environmentId: "local",
    threadId: "one",
    projectId: "p",
    project: "Updated",
    title: "Build form",
    branch: "feat/form",
    status: "running",
  });
  dir.apply({ kind: "snapshot", snapshot: { projects: [], threads: [] } });
  assert.equal(dir.destination("one"), undefined);
  assert.equal(dir.search("").length, 0);
});

test("sparse patches preserve thread fields, ignore unrelated changes and update recency", () => {
  const dir = loaded();
  const patch = (patch: unknown) =>
    dir.apply({ kind: "thread.patched", threadId: "two", location: "active", patch });
  assert.equal(patch({ updatedAt: "2026-12-12T00:00:00Z", visibleItemCount: 10 }), false);
  assert.equal(dir.search("feat/form")[0]!.threadId, "two");
  assert.equal(patch({ title: "Run tests", id: "different" }), true);
  const current = dir.threads.get("two");
  assert.equal(current?.id, "two");
  assert.equal(current?.activeRunId, "run");
  assert.equal(current?.projectId, "p");
  assert.equal(current?.status, "running");
  assert.equal(patch({ status: "completed", branch: null, activeRunId: null }), true);
  assert.equal(dir.threads.get("two")?.activeRunId, null);
  assert.equal(dir.destination("two")?.branch, null);
  assert.equal(dir.search("RUN TESTS")[0]!.title, "Run tests");
  assert.equal(dir.apply({ kind: "cursor" }), false);
  assert.equal(dir.apply({ kind: "future-extension" }), false);
  assert.throws(() => dir.apply({ kind: "snapshot-required" }), /snapshot required/);
});

test("archived threads and removed projects cannot receive feedback", () => {
  const dir = loaded();
  assert.equal(dir.apply({ kind: "thread.removed", location: "archived", threadId: "one" }), false);
  dir.apply({
    kind: "thread.patched",
    threadId: "one",
    location: "active",
    patch: { archivedAt: "2026-12-12T00:00:00Z" },
  });
  assert.equal(dir.destination("one"), undefined);
  dir.apply({ kind: "project.removed", projectId: "p" });
  assert.equal(dir.destination("two"), undefined);
  dir.apply({ kind: "project.updated", project: { ...project, title: "New project" } });
  assert.equal(dir.destination("two")?.project, "New project");
  dir.apply({ kind: "thread.removed", location: "active", threadId: "two" });
  assert.equal(dir.search("").length, 0);
  assert.equal(
    dir.apply({
      kind: "thread.patched",
      location: "active",
      threadId: "two",
      patch: { title: "Unknown" },
    }),
    false,
  );
});

test("server discovery uses explicit terminal and agent owners and keeps only matching loopback URLs", () => {
  const servers = parseServers({
    servers: [
      { ...server, agent: { threadId: "one" } },
      {
        ...server,
        terminal: { threadId: "two" },
        agent: { threadId: "one" },
        url: "http://127.0.0.1:5173/",
      },
      { ...server, terminal: null, agent: null, url: "http://0.0.0.0:5173/demo" },
      { ...server, url: "http://localhost:5000/" },
      { ...server, url: "https://example.test:5173/" },
      { ...server, url: "file:///tmp/not-web" },
    ],
  });
  assert.deepEqual(servers, [
    server,
    { ...server, owner: "terminal", threadId: "two", url: "http://127.0.0.1:5173/" },
    { ...server, owner: null, threadId: null, url: "http://localhost:5173/demo" },
  ]);
});

test("PID changes and temporary stops preserve a tab and its route, including on a new loopback alias", () => {
  const dir = loaded();
  const tabs: Tab[] = [];
  reconcile(tabs, dir, [server, server], 10);
  assert.equal(tabs.length, 1);
  const tab = tabs[0]!;
  tab.url += "docs?q=hello#more";
  tab.pinned = true;
  tab.viewport = "phone";
  assert.deepEqual(reconcile(tabs, dir, [{ ...server, pid: 11 }], 20), {
    stopped: [],
    restarted: [tab.id],
  });
  assert.deepEqual(reconcile(tabs, dir, [], 30), { stopped: [tab.id], restarted: [] });
  assert.deepEqual(reconcile(tabs, dir, [], 40), { stopped: [], restarted: [] });
  assert.equal(tab.lastSeen, 30);
  assert.equal(tab.online, false);
  assert.deepEqual(
    reconcile(tabs, dir, [{ ...server, url: "http://127.0.0.1:5173/", pid: 12 }], 50),
    { stopped: [], restarted: [tab.id] },
  );
  assert.equal(tab.url, "http://127.0.0.1:5173/docs?q=hello#more");
  assert.equal(tab.viewport, "phone");
  assert.equal(tab.pinned, true);
  assert.equal(tab.online, true);
});

test("port reuse in another thread or environment does not inherit state", () => {
  const dir = loaded();
  const other = loaded("remote");
  const tabs: Tab[] = [];
  reconcile(tabs, dir, [server]);
  const old = tabs[0]!;
  old.url += "only-in-local";
  old.pinned = true;
  reconcile(tabs, other, [server]);
  const changed = { ...server, threadId: "two", pid: 202 };
  const change = reconcile(tabs, dir, [changed]);
  assert.deepEqual(change.stopped, [old.id]);
  assert.equal(old.online, false);
  assert.equal(old.destination?.threadId, "one");
  assert.equal(tabs.length, 3);
  assert.deepEqual(
    new Set(tabs.map((t) => t.id)),
    new Set([tabId("local", server), tabId("remote", server), tabId("local", changed)]),
  );
  for (const live of tabs.filter((t) => t.online)) {
    assert.equal(live.pinned, false);
    assert.equal(live.url, server.url);
    assert.equal(live.destination?.threadId, live.environmentId === "local" ? "two" : "one");
  }
});

test("manual assignment expires with the server session", () => {
  const dir = loaded();
  const free = { ...server, threadId: null, owner: null };
  const tabs: Tab[] = [];
  reconcile(tabs, dir, [free]);
  const tab = tabs[0]!;
  tab.destination = dir.destination("two");
  reconcile(tabs, dir, [free]);
  assert.equal(tab.destination?.threadId, "two");
  reconcile(tabs, dir, [{ ...free, pid: 50 }]);
  assert.equal(tab.destination, undefined);
  tab.destination = dir.destination("two");
  reconcile(tabs, dir, []);
  reconcile(tabs, dir, [free]);
  assert.equal(tab.destination, undefined);
});

test("only inactive, unpinned, offline tabs age out", () => {
  const dir = loaded();
  const tabs: Tab[] = [];
  const servers = [0, 1, 2, 3].map((i) => ({
    ...server,
    port: 5173 + i,
    url: `http://localhost:${5173 + i}/`,
  }));
  reconcile(tabs, dir, servers, 1);
  tabs[1]!.pinned = true;
  reconcile(tabs, dir, [server], 5);
  const current = tabs[2]!.id;
  assert.equal(prune(tabs, current, 4 + offlineRetention).length, 4);
  assert.deepEqual(prune(tabs, current, 5 + offlineRetention), tabs.slice(0, 3));
});
