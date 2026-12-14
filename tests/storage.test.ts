import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Storage, type SavedWorkspace } from "../src/main/storage";
import { tabId } from "../src/main/tabs";
import { addNote } from "../src/main/t3/feedback";
import type { Destination, Server } from "../src/shared";
import { element } from "./fixture";

const destination: Destination = {
  environmentId: "local",
  threadId: "thread",
  title: "Demo",
  projectId: "project",
  project: "Playground",
  branch: "main",
  status: "idle",
};
const server: Server = {
  port: 5173,
  url: "http://localhost:5173/",
  pid: 1,
  owner: null,
  threadId: null,
  processName: null,
};
const id = tabId("local", server);
const saved: SavedWorkspace = {
  environments: [
    {
      id: "local",
      name: "Local",
      origin: "http://127.0.0.1:6000",
      local: true,
      watched: [server.url],
    },
  ],
  tabs: [
    {
      id,
      server,
      destination,
      url: server.url + "review",
      environmentId: "local",
      title: "Test",
      online: true,
      lastSeen: 10,
      pinned: true,
      viewport: "phone",
      landscape: true,
    },
  ],
  active: id,
};

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "t3-browser-state-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, storage: new Storage(root) };
}

test("workspace restore retains navigation and pins but needs fresh discovery and manual assignment", async (t) => {
  const { root, storage } = await setup(t);
  storage.schedule({ ...saved, active: null });
  storage.schedule(saved);
  storage.flush();
  const { workspace } = new Storage(root).load();
  assert.equal(workspace.active, id);
  const tab = workspace.tabs[0]!;
  assert.equal(tab.pinned, true);
  assert.equal(tab.viewport, "phone");
  assert.equal(tab.landscape, true);
  assert.equal(tab.url, server.url + "review");
  assert.equal(tab.online, false);
  assert.equal(tab.destination, undefined);
  assert.equal((await stat(join(root, "workspace.json"))).mode & 0o077, 0);
  assert.deepEqual(await readdir(root), ["workspace.json"]);
});

test("migrate old window-sized tabs without losing a new fixed desktop choice", async (t) => {
  const { root, storage } = await setup(t);
  const previous = { ...saved, tabs: [{ ...saved.tabs[0]!, viewport: "desktop" }] };
  await writeFile(join(root, "workspace.json"), JSON.stringify(previous));
  const { workspace } = storage.load();
  assert.equal(workspace.tabs[0]!.viewport, "fill");
  assert.equal(workspace.tabs[0]!.landscape, false);
  workspace.tabs[0]!.viewport = "desktop";
  storage.schedule(workspace);
  storage.flush();
  assert.equal(new Storage(root).load().workspace.tabs[0]!.viewport, "desktop");
});

test("remove old browser tunnel placeholders but preserve remote and user-selected tabs", async (t) => {
  const { root, storage } = await setup(t);
  const remote = { ...saved.environments[0]!, id: "remote", local: false };
  function placeholder(port: number, environmentId = "local") {
    const tunnel = {
      ...server,
      processName: "T3 Browser",
      port,
      url: `http://localhost:${port}/`,
    };
    return {
      ...saved.tabs[0]!,
      server: tunnel,
      id: tabId(environmentId, tunnel),
      environmentId,
      destination: undefined,
      pinned: false,
      title: "",
      url: tunnel.url,
    };
  }
  const active = placeholder(5001);
  const keep = [
    active,
    { ...placeholder(5002), pinned: true },
    { ...placeholder(5003), title: "Visited" },
    placeholder(5000, "remote"),
    saved.tabs[0]!,
  ];
  storage.schedule({
    active: active.id,
    environments: [...saved.environments, remote],
    tabs: [placeholder(5000), ...keep],
  });
  storage.flush();
  const { workspace } = new Storage(root).load();
  assert.deepEqual(
    workspace.tabs.map((tab) => tab.id),
    keep.map((tab) => tab.id),
  );
  assert.equal(workspace.active, active.id);
});

test("interrupted sends are recoverable with their original IDs, comments and screenshots", async (t) => {
  const { root, storage } = await setup(t);
  const batch = addNote([], destination, {
    id: randomUUID(),
    tabId: id,
    element,
    screenshot: "data:image/jpeg;base64,/9j/2Q==",
    comment: "More contrast",
  });
  batch.sending = true;
  storage.saveFeedback([batch]);
  const recovered = new Storage(root).load().batches[0]!;
  assert.equal(recovered.sending, false);
  assert.match(recovered.problem!, /Check the thread/);
  assert.equal(recovered.id, batch.id);
  assert.deepEqual(recovered.notes, batch.notes);
  assert.equal((await stat(join(root, "feedback.json"))).mode & 0o077, 0);
  storage.saveFeedback([]);
  assert.deepEqual(new Storage(root).load().batches, []);
});

test("invalid files are set aside independently, with no loss of the other store", async (t) => {
  const { root, storage } = await setup(t);
  const invalid = '[{"id":';
  await writeFile(join(root, "feedback.json"), invalid);
  storage.schedule(saved);
  storage.flush();
  const { workspace, batches } = storage.load();
  assert.equal(workspace.tabs.length, 1);
  assert.equal(batches.length, 0);
  assert.match(storage.warning!, /recovery/);
  const recovery = (await readdir(root)).find((file) => file.startsWith("feedback.json.invalid-"))!;
  assert.equal(await readFile(join(root, recovery), "utf8"), invalid);
});

test("damaged state cannot associate a remote endpoint or another thread with a saved local tab", async (t) => {
  const { root, storage } = await setup(t);
  for (const changed of [
    { ...saved, environments: [{ ...saved.environments[0]!, origin: "https://elsewhere.test" }] },
    {
      ...saved,
      tabs: [{ ...saved.tabs[0]!, server: { ...server, url: "https://elsewhere.test:5173/" } }],
    },
    {
      ...saved,
      tabs: [{ ...saved.tabs[0]!, destination: { ...destination, environmentId: "remote" } }],
    },
    { ...saved, tabs: [{ ...saved.tabs[0]!, viewport: "bad" }] },
  ]) {
    await writeFile(join(root, "workspace.json"), JSON.stringify(changed));
    assert.deepEqual(storage.load().workspace, { tabs: [], environments: [], active: null });
  }
});
