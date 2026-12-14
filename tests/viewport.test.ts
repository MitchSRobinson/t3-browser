import assert from "node:assert/strict";
import test from "node:test";
import { fitViewport, viewportSize, type Tab } from "../src/shared";
import { Directory } from "../src/main/t3/discovery";
import { reconcile } from "../src/main/tabs";

test("new tabs fill the available area with no device selected", () => {
  const tabs: Tab[] = [];
  reconcile(tabs, new Directory("here"), [
    {
      port: 4000,
      url: "http://localhost:4000/",
      pid: 12,
      owner: null,
      threadId: null,
      processName: "node",
    },
  ]);
  assert.equal(tabs[0]!.viewport, "fill");
  const area = { x: 150, y: 50, width: 987, height: 592 };
  assert.deepEqual(fitViewport(area, viewportSize("fill")), { rect: area, scale: 1 });
});

test("desktop stays 16:9 at 1920 × 1080 and fits without cropping or upscaling", () => {
  const desktop = viewportSize("desktop", true);
  assert.deepEqual(desktop, { width: 1920, height: 1080 });
  for (const [width, height] of [
    [1000, 800],
    [1600, 618],
    [2300, 1500],
  ] as const) {
    const { rect, scale } = fitViewport({ x: 100, y: 30, width, height }, desktop);
    assert.equal(scale, width === 2300 ? 1 : 0.5);
    assert.equal(rect.width / rect.height, 16 / 9);
    assert.ok(rect.x >= 120 && rect.y >= 78);
    assert.ok(rect.x + rect.width <= 100 + width && rect.y + rect.height <= 30 + height);
  }
  assert.deepEqual(viewportSize("phone", true), { width: 844, height: 390 });
  assert.deepEqual(viewportSize("tablet"), { width: 768, height: 1024 });
});
