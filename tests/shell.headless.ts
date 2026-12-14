import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import type { Bridge, Rect, ShellEvent, Snapshot } from "../src/shared";

declare global {
  interface Window {
    browser: Bridge;
    slot: Rect | null;
  }
}

// Exercise the compiled React UI and bounds bridge without creating any
// native windows, accessing the user's settings or issuing real requests.
test("the viewport toggles back to fill and discovered machines become connected rows", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: Error[] = [];
  page.on("pageerror", (error) => {
    t.diagnostic(error.message);
    errors.push(error);
  });
  page.on("console", (message) => {
    if (message.type() === "error") t.diagnostic(message.text().slice(0, 400));
  });
  page.setDefaultTimeout(4000);
  const url = "http://localhost:5173/";
  const state: Snapshot = {
    active: "one",
    localAvailable: true,
    navigation: { back: false, forward: false, loading: false, picking: false },
    batches: [],
    environments: [
      {
        id: "first",
        name: "Main Mac",
        local: true,
        watched: [],
        origin: "http://localhost:4000",
        status: "connected",
      },
    ],
    linkedMachines: [{ id: "second", name: "Build Mac" }],
    tabs: [
      {
        id: "one",
        environmentId: "first",
        title: "Site",
        url,
        online: true,
        pinned: false,
        viewport: "fill",
        landscape: false,
        lastSeen: 1,
        server: { port: 5173, url, pid: 42, threadId: null, owner: null, processName: "node" },
      },
    ],
  };
  await page.addInitScript((state) => {
    let receive: ((event: ShellEvent) => void) | undefined;
    window.browser = {
      mac: true,
      async initial() {
        return structuredClone(state);
      },
      ready() {},
      listen(fn) {
        receive = fn;
        return () => {
          receive = undefined;
        };
      },
      bounds(_id, area) {
        window.slot = area;
      },
      async screenshot() {
        return undefined;
      },
      async searchThreads() {
        return [];
      },
      async command(command) {
        if (command.type === "viewport") {
          state.tabs[0]!.viewport = command.viewport;
          state.tabs[0]!.landscape = command.landscape;
        } else if (command.type === "connect-linked") {
          const machine = state.linkedMachines.find((m) => m.id === command.environmentId)!;
          state.environments.push({
            ...machine,
            local: false,
            watched: [],
            origin: "https://build.test",
            status: "connected",
          });
          state.linkedMachines = [];
        }
        receive?.({ type: "state", state: structuredClone(state) });
      },
    };
  }, state);
  await page.goto(pathToFileURL(resolve("dist/index.html")).href);
  await page.locator(".stage").waitFor();
  const pressed = page.locator('.devices [aria-pressed="true"]');
  assert.equal(await pressed.count(), 0);
  const area = await page.evaluate(() => window.slot);
  assert.ok(area && area.width > 800);
  for (const [label, width, height] of [
    ["Desktop", 1920, 1080],
    ["Tablet", 768, 1024],
    ["Phone", 390, 844],
  ] as const) {
    const toggle = page.getByRole("button", {
      name: label + " · " + width + " × " + height,
      exact: true,
    });
    await toggle.click();
    await page.getByText(width + " × " + height, { exact: true }).waitFor();
    assert.equal(await pressed.count(), 1);
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    const slot = await page.evaluate(() => window.slot);
    assert.ok(slot && Math.abs(slot.width / slot.height - width / height) < 0.003);
    assert.equal(await page.getByLabel("Rotate viewport").count(), label === "Desktop" ? 0 : 1);
    await toggle.click();
    await pressed.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.slot), area);
  }
  await page.getByLabel("Find a server").fill("Build Mac");
  assert.equal(await page.locator(".machine").count(), 1);
  await page.getByText("Build Mac", { exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Linked through Main Mac").waitFor();
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await dialog.getByText("https://build.test").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".machine").count(), 1);
  assert.equal(await page.locator(".linked-machine").count(), 0);
  assert.deepEqual(errors, []);
});
