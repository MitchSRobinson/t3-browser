import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  maxComment,
  maxNotes,
  isWorking,
  type Batch,
  type Destination,
  type Selection,
} from "../src/shared";
import { addNote, dispatchFeedback, makeDispatch, noteFrom } from "../src/main/t3/feedback";
import { element } from "./fixture";

const destination: Destination = {
  environmentId: "one",
  threadId: "thread",
  projectId: "project",
  project: "Demo",
  title: "Test",
  branch: "main",
  status: "idle",
};
const jpeg = "data:image/jpeg;base64,/9j/2Q==";
const file = {
  id: "file",
  name: "feedback-1.jpg",
  type: "image" as const,
  mimeType: "image/jpeg",
  sizeBytes: 4,
};
const pick = (): Selection => ({ id: randomUUID(), tabId: "browser", element, screenshot: jpeg });
const note = (screenshot = false) => noteFrom(pick(), "  Make the button blue.  ", screenshot);

test("screenshots are opt-in, blank comments are rejected, and edits can remove a capture", () => {
  const selection = pick();
  const plain = noteFrom(selection, " Text ", false);
  assert.equal(plain.comment, "Text");
  assert.equal(plain.screenshot, undefined);
  assert.equal(noteFrom(selection, "Text", true).screenshot, jpeg);
  assert.throws(() => noteFrom(selection, " \n\t ", false), /comment/);
  assert.throws(() => noteFrom(selection, "a".repeat(maxComment + 1), false), /8,000/);
  assert.equal(noteFrom(note(true), "Edited", false).screenshot, undefined);
});

test("a batch is scoped to one environment and thread across tabs and pages", () => {
  const batches: Batch[] = [];
  const batch = addNote(batches, destination, note());
  addNote(batches, { ...destination, title: "Renamed" }, { ...note(), tabId: "other" });
  addNote(batches, { ...destination, environmentId: "two" }, note());
  addNote(batches, { ...destination, threadId: "second" }, note());
  assert.equal(batches.length, 3);
  assert.equal(batch.notes.length, 2);
  assert.deepEqual(
    batch.notes.map((n) => n.tabId),
    ["browser", "other"],
  );
  batch.sending = true;
  assert.throws(() => addNote(batches, destination, note()), /finish/);
  batch.sending = false;
  batch.problem = "No confirmation";
  const previousId = batch.id;
  addNote(batches, destination, note());
  assert.notEqual(batch.id, previousId);
  assert.equal(batch.problem, undefined);
});

test("validation does not create empty batches or mutate failed message IDs", () => {
  const batches: Batch[] = [];
  assert.throws(
    () =>
      addNote(batches, destination, {
        ...note(),
        screenshot: "data:image/jpeg;base64," + "A".repeat(14 * 1024 * 1024),
      }),
    /10 MB/,
  );
  assert.equal(batches.length, 0);
  const batch = addNote(batches, destination, note());
  const id = batch.id;
  while (batch.notes.length < maxNotes) addNote(batches, destination, note());
  batch.problem = "Try again";
  assert.throws(() => addNote(batches, destination, note()), /remove/);
  assert.equal(batch.id, id);
  assert.equal(batch.problem, "Try again");
  assert.equal(batch.notes.length, maxNotes);
});

test("native context references bind each comment and screenshot to the right target", () => {
  const queue: Batch[] = [];
  const first = note(true),
    second = note();
  second.element = {
    ...element,
    componentName: null,
    selector: '[data-testid="submit"]',
    pageUrl: "http://localhost:5173/details",
  };
  const batch = addNote(queue, destination, first);
  addNote(queue, destination, second);
  const payload = makeDispatch(batch, [file], false);
  assert.equal(payload.dispatchMode.type, "start_immediately");
  assert.equal(payload.explicitQueue, undefined);
  assert.equal(payload.threadId, destination.threadId);
  assert.equal(payload.messageId, batch.id);
  assert.ok(payload.text.includes("t3-context://v1/preview-annotation/" + first.id));
  assert.ok(payload.text.includes("t3-context://v1/image/screenshot-" + first.id));
  assert.ok(payload.text.includes("t3-context://v1/preview-annotation/" + second.id));
  assert.ok(!payload.text.includes("screenshot-" + second.id));
  assert.ok(!JSON.stringify(payload).includes("base64"));
  const records = payload.context.records as Record<string, unknown>[];
  assert.deepEqual(
    records.map((r) => r.kind),
    ["preview-annotation", "image", "preview-annotation"],
  );
  assert.equal(records[0]!.comment, first.comment);
  assert.equal(records[0]!.screenshotContextId, records[1]!.contextId);
  assert.equal(records[1]!.attachmentId, "file");
  assert.deepEqual(records[2]!.elements, [second.element]);
  assert.equal(records[2]!.pageUrl, second.element.pageUrl);
  assert.throws(() => makeDispatch(batch, [], true), /upload/);
  assert.throws(() => makeDispatch({ ...batch, notes: [] }, [], false), /incomplete/);
});

test("a busy thread is checked after uploads and receives exactly one explicitly queued turn", async () => {
  const batches: Batch[] = [];
  const batch = addNote(batches, destination, note(true));
  for (let i = 0; i < 4; i++) addNote(batches, destination, note(true));
  let count = 0;
  let sent = 0;
  const groups: number[] = [];
  await dispatchFeedback(
    {
      async call(tag, payload) {
        if (tag === "assets.persistChatAttachments") {
          const input = payload as {
            attachments: Array<{ dataUrl: string; sizeBytes: number }>;
            threadId: string;
            messageId: string;
          };
          assert.equal(input.threadId, "thread");
          assert.equal(input.messageId, batch.id);
          groups.push(input.attachments.length);
          return {
            attachments: input.attachments.map((img) => {
              assert.equal(img.dataUrl, jpeg);
              assert.equal(img.sizeBytes, 4);
              return { ...file, id: "asset-" + count++ };
            }),
          };
        }
        sent++;
        assert.equal(tag, "orchestration.dispatchCommand");
        const command = payload as ReturnType<typeof makeDispatch>;
        assert.equal(command.attachments.length, 5);
        assert.equal(command.dispatchMode.type, "queue_after_active");
        assert.equal(command.explicitQueue, true);
        assert.equal(command.context.records.length, 10);
        return { sequence: 0 };
      },
    },
    batch,
    () => count === 5,
  );
  assert.deepEqual(groups, [4, 1]);
  assert.equal(sent, 1);
  for (const status of ["preparing", "starting", "running", "waiting", "queued"])
    assert.equal(isWorking(status), true);
  for (const status of ["idle", "completed", "failed", "cancelled", "interrupted"])
    assert.equal(isWorking(status), false);
});

test("failed attachment acknowledgement and a lost thread both prevent dispatch", async () => {
  const batch = addNote([], destination, note(true));
  const tags: string[] = [];
  const call = async (tag: string) => {
    tags.push(tag);
    return { attachments: [] };
  };
  await assert.rejects(
    dispatchFeedback({ call }, batch, () => false),
    /upload/,
  );
  assert.deepEqual(tags, ["assets.persistChatAttachments"]);
  const fresh = addNote([], destination, note());
  await assert.rejects(
    dispatchFeedback({ call }, fresh, () => {
      throw new Error("Thread removed");
    }),
    /Thread removed/,
  );
  assert.equal(tags.length, 1);
});

test("a retry after a lost reply reuses the same message and command IDs", async () => {
  const batch = addNote([], destination, note());
  const commands: unknown[] = [];
  const call = async (tag: string, body: unknown) => {
    assert.equal(tag, "orchestration.dispatchCommand");
    commands.push(body);
    return commands.length === 1 ? {} : { sequence: 5 };
  };
  await assert.rejects(
    dispatchFeedback({ call }, batch, () => false),
    /confirm/,
  );
  await dispatchFeedback({ call }, batch, () => false);
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], commands[1]);
});
