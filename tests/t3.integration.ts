import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";
import { describe, exchange, localOrigin, localToken, permissions } from "../src/main/t3/auth";
import { Rpc } from "../src/main/t3/rpc";
import { Directory, parseServers } from "../src/main/t3/discovery";
import { addNote, dispatchFeedback } from "../src/main/t3/feedback";
import { element, isolatedT3, listen, requestPreview, until } from "./fixture";

test(
  "T3 Code v2 signs in, discovers a server, tunnels bytes and accepts a native batch",
  { timeout: 95_000 },
  async (t) => {
    const { origin, home, pairing } = await isolatedT3(t);
    process.env.T3CODE_HOME = home;
    process.env.HOME = home;
    assert.equal(await localOrigin(), origin);
    const { environmentId } = await describe(origin);
    const local = await localToken();
    assert.equal((await permissions(origin, local, true)).readOnly, false);
    const token = await exchange(origin, await pairing());
    assert.equal((await permissions(origin, token, false)).readOnly, false);
    const server = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end("<h1>from the dev server</h1>");
    });
    const port = await listen(server);
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const dir = new Directory(environmentId);
    let discovered = false;
    let problem: Error | undefined;
    const rpc = new Rpc(
      { origin, token },
      () => {
        void rpc.reportActivity(true, true, true).catch((err) => {
          problem = err;
        });
        rpc.subscribe(
          "orchestration.subscribeShell",
          { requestCompletionMarker: true, acceptShellDeltas: true },
          (item) => dir.apply(item),
        );
        rpc.subscribe(
          "subscribeDiscoveredLocalServers",
          { configuredUrls: [`http://127.0.0.1:${port}/`] },
          (item) => {
            discovered = parseServers(item).some((s) => s.port === port);
          },
        );
      },
      (error) => {
        problem = error;
      },
    );
    t.after(() => rpc.close());
    await until(() => {
      if (problem) throw problem;
      return dir.search("").length && discovered;
    }, "Missing shell or discovery snapshots");
    const destination = dir.search("")[0]!;
    const response = await requestPreview(t, { origin, token }, port);
    assert.match(response, /from the dev server/);
    const image = await sharp({
      create: { width: 20, height: 20, channels: 3, background: "#8877ff" },
    })
      .jpeg()
      .toBuffer();
    const batch = addNote([], destination, {
      id: randomUUID(),
      tabId: "a",
      comment: "Increase the button padding.",
      element,
      screenshot: "data:image/jpeg;base64," + image.toString("base64"),
    });
    addNote([batch], destination, {
      id: randomUUID(),
      tabId: "b",
      comment: "Adjust the heading.",
      element: { ...element, selector: "h1", tagName: "h1" },
    });
    // Only this empty test home receives the command. Ask the real server to
    // persist a prepared turn and never release it to a provider.
    await dispatchFeedback(
      {
        call: (name, payload) =>
          rpc.call(
            name,
            name === "orchestration.dispatchCommand"
              ? { ...(payload as object), dispatchMode: { type: "defer_start" } }
              : payload,
          ),
      },
      batch,
      () => false,
    );
    let transcript = "";
    rpc.subscribe("orchestration.subscribeThread", { threadId: destination.threadId }, (event) => {
      transcript += JSON.stringify(event);
    });
    await until(() => {
      if (problem) throw problem;
      return transcript.includes(batch.id);
    }, "The T3 thread did not acknowledge the test message");
    for (const note of batch.notes) {
      assert.ok(transcript.includes("t3-context://v1/preview-annotation/" + note.id));
      assert.ok(transcript.includes(note.comment));
    }
    assert.ok(transcript.includes("screenshotContextId"));
    assert.ok(transcript.includes("SaveButton.tsx"));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await until(
      () => {
        if (problem) throw problem;
        return !discovered;
      },
      "Stopped server remained in discovery",
      25_000,
    );
  },
);
