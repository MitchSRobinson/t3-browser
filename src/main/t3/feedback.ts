import { randomUUID } from "node:crypto";
import { z } from "zod";
import { maxComment, maxNotes, sameTarget } from "../../shared";
import type { Batch, Destination, Note, Selection } from "../../shared";
import type { Rpc } from "./rpc";

const attachment = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,128}$/i),
  type: z.literal("image"),
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.int().nonnegative(),
});

type Attachment = z.infer<typeof attachment>;
const screenshotBytes = (note: Note) => {
  const image = note.screenshot;
  return image ? Buffer.byteLength(image.slice(image.indexOf(",") + 1), "base64") : 0;
};

export function noteFrom(selection: Selection, comment: string, screenshot: boolean): Note {
  const text = comment.trim();
  if (!text || text.length > maxComment)
    throw new Error("Enter a comment of up to 8,000 characters.");
  return { ...selection, comment: text, screenshot: screenshot ? selection.screenshot : undefined };
}

export function addNote(batches: Batch[], destination: Destination, note: Note) {
  let batch = batches.find((b) => sameTarget(b.destination, destination));
  if (batch?.sending) throw new Error("Wait for the current batch to finish sending.");
  const notes = batch?.notes ?? [];
  if (notes.length >= maxNotes) throw new Error("Send or remove some feedback before adding more.");
  const bytes = screenshotBytes(note);
  if (bytes > 10 * 1024 * 1024)
    throw new Error("This screenshot exceeds T3’s 10 MB limit. Omit the screenshot to continue.");
  if (notes.reduce((sum, n) => sum + screenshotBytes(n), bytes) > 80 * 1024 * 1024) {
    throw new Error(
      "This batch exceeds T3’s 80 MB image limit. Omit the screenshot or send the current batch.",
    );
  }
  if (!batch) {
    batch = { id: randomUUID(), destination, notes: [] };
    batches.push(batch);
  } else if (batch.problem) batch.id = randomUUID();
  batch.notes.push(note);
  batch.problem = undefined;
  return batch;
}

const labelText = (value: string) =>
  value
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 190);

// T3 resolves records for the provider only when the message text references
// them. Keep the image and the annotation linked in both the text and metadata.
export function makeDispatch(batch: Batch, attachments: Attachment[], active: boolean) {
  const records: unknown[] = [];
  let photo = 0;
  const lines = batch.notes.map((note, index) => {
    const { element: el } = note;
    const target = el.componentName || el.selector || el.tagName;
    const label = labelText(target) || "Element";
    const contextId = note.id;
    const imageId = note.screenshot ? `screenshot-${note.id}` : undefined;
    records.push({
      version: 1,
      kind: "preview-annotation",
      contextId,
      label,
      annotationId: note.id,
      pageUrl: el.pageUrl,
      pageTitle: el.pageTitle,
      comment: note.comment,
      targetSummary: target,
      styleChanges: [],
      elements: [el],
      elementIds: [`target-${note.id}`],
      regionCount: 0,
      strokeCount: 0,
      ...(imageId ? { screenshotContextId: imageId } : {}),
    });
    let line = `${index + 1}. [${label}](t3-context://v1/preview-annotation/${contextId})`;
    if (imageId) {
      const file = attachments[photo++];
      if (!file) throw new Error("T3 Code did not confirm the screenshot upload.");
      const imageLabel = `Screenshot ${index + 1}`;
      records.push({
        version: 1,
        kind: "image",
        contextId: imageId,
        label: imageLabel,
        attachmentId: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      });
      line += ` ![${imageLabel}](t3-context://v1/image/${imageId})`;
    }
    return line;
  });
  if (!lines.length || attachments.length !== photo)
    throw new Error("The feedback batch is incomplete.");
  return {
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    commandId: `browser-${batch.id}`,
    messageId: batch.id,
    threadId: batch.destination.threadId,
    text: ["Please address the following browser feedback.", "", ...lines].join("\n"),
    context: { version: 1, records },
    attachments,
    dispatchMode: { type: active ? "queue_after_active" : "start_immediately" },
    ...(active ? { explicitQueue: true } : {}),
  };
}

export async function dispatchFeedback(rpc: Pick<Rpc, "call">, batch: Batch, busy: () => boolean) {
  const uploads = batch.notes.flatMap((note, index) =>
    note.screenshot
      ? [
          {
            type: "image",
            name: `feedback-${index + 1}.jpg`,
            mimeType: "image/jpeg",
            sizeBytes: screenshotBytes(note),
            dataUrl: note.screenshot,
          },
        ]
      : [],
  );
  const attachments: Attachment[] = [];
  // Bound each upload RPC independently of the size of the full queue.
  for (let i = 0; i < uploads.length; i += 4) {
    const group = uploads.slice(i, i + 4);
    const response = await rpc.call("assets.persistChatAttachments", {
      threadId: batch.destination.threadId,
      messageId: batch.id,
      attachments: group,
    });
    const parsed = z
      .object({ attachments: z.array(attachment).length(group.length) })
      .safeParse(response);
    if (!parsed.success) throw new Error("T3 Code did not confirm the screenshot upload.");
    attachments.push(...parsed.data.attachments);
  }
  const result = await rpc.call(
    "orchestration.dispatchCommand",
    makeDispatch(batch, attachments, busy()),
  );
  if (!z.object({ sequence: z.int().nonnegative() }).safeParse(result).success) {
    throw new Error("The server didn’t confirm delivery. Check the thread before retrying.");
  }
}
