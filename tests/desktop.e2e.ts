import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import sharp from "sharp";
import { httpFixture, simulatedEnvironment } from "./server";
import { until } from "./fixture";

const artifactDir = join(process.cwd(), ".artifacts");
const errors: string[] = [];
async function shortcut(app: ElectronApplication, keyCode: string, guest = true, shift = false) {
  await app.evaluate(
    ({ BrowserWindow }, { keyCode, guest, shift }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      const target = guest
        ? (win.contentView.children.find((v) => v.getVisible()) as Electron.WebContentsView)
            .webContents
        : win.webContents;
      target.focus();
      const modifiers: Electron.KeyboardInputEvent["modifiers"] = [
        process.platform === "darwin" ? "meta" : "control",
      ];
      if (shift) modifiers.push("shift");
      target.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      target.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    },
    { keyCode, guest, shift },
  );
}

async function launch(data: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    args: ["--use-mock-keychain", "--disable-gpu", "."],
    env: { ...(env as Record<string, string>), T3_BROWSER_DATA_DIR: data },
    timeout: 20_000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 200));
  });
  await page.waitForSelector(".app");
  return { app, page };
}
async function capture(page: Page, name: string, app?: ElectronApplication) {
  await mkdir(artifactDir, { recursive: true });
  const path = join(artifactDir, name + ".png");
  // Playwright captures only the shell. Composite the separate native
  // WebContentsView at its real bounds for a useful desktop test artifact.
  const shell = await page.screenshot({ scale: "css" });
  const guest = await app?.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((v) =>
      v.getVisible(),
    ) as Electron.WebContentsView | undefined;
    if (!view) return;
    return {
      ...view.getBounds(),
      png: (await view.webContents.capturePage()).toPNG().toString("base64"),
    };
  });
  if (!guest) return writeFile(path, shell);
  const { x: left, y: top, width, height, png } = guest;
  const input = await sharp(Buffer.from(png, "base64"))
    .resize(width, height, { fit: "fill" })
    .png()
    .toBuffer();
  await sharp(shell).composite([{ input, left, top }]).toFile(path);
}
async function view<T>(app: ElectronApplication, code: string): Promise<T> {
  return (await app.evaluate(async ({ BrowserWindow }, code) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const page = win.contentView.children.find((v) => v.getVisible()) as
      Electron.WebContentsView | undefined;
    if (!page) return null;
    return await page.webContents.executeJavaScript(code);
  }, code)) as T;
}
async function guestSnapshot(app: ElectronApplication, name: string) {
  const bytes = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((v) =>
      v.getVisible(),
    ) as Electron.WebContentsView;
    const image = await view.webContents.capturePage();
    return image.toPNG().toString("base64");
  });
  await writeFile(join(artifactDir, name + ".png"), Buffer.from(bytes, "base64"));
}
async function clickElement(app: ElectronApplication, selector: string) {
  await app.evaluate(async ({ BrowserWindow }, selector) => {
    const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((v) =>
      v.getVisible(),
    ) as Electron.WebContentsView;
    const wc = view.webContents;
    const { x, y, width, height } = await wc.executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`,
    );
    const pt = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    wc.focus();
    wc.sendInputEvent({ type: "mouseMove", ...pt });
    wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...pt });
    wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...pt });
  }, selector);
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function pair(page: Page, base: string, first = false) {
  if (first) await page.locator(".choice").nth(1).click();
  else {
    await button(page, "Environments").click();
    await button(page, "Pair remote").click();
  }
  await page.getByLabel("Pairing link or server address").fill(base + "/pair#token=fixture");
  assert.equal(
    await page.getByLabel("Pairing link or server address").inputValue(),
    base + "/pair#token=fixture",
  );
  await button(page, "Pair environment").click();
  await page.locator("dialog").waitFor({ state: "hidden" });
}
async function checkGuest(app: ElectronApplication, name: string) {
  await until(async () => {
    const title = await view<string>(app, "document.title");
    return title?.startsWith(name);
  }, "Page failed to load for " + name);
  await until(
    async () => (await view(app, "window.api+' / '+window.hmr")) === `${name} API / ${name} HMR`,
    "API or HMR routed to the wrong machine",
  );
  assert.equal(
    await view(app, "typeof window.browser + ' ' + typeof window.require"),
    "undefined undefined",
  );
}

test(
  "two environments, native pages, picking, queue isolation, session restore and delivery",
  { timeout: 120_000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "t3-browser-desktop-"));
    t.after(() => rm(data, { force: true, recursive: true, maxRetries: 4, retryDelay: 250 }));
    const direct: string[] = [];
    const sentinel = () =>
      httpFixture(t, (req, res) => {
        direct.push(req.url!);
        res.end("Local fallback");
      });
    const main = (await sentinel()).port;
    const api = (await sentinel()).port;
    const first = await simulatedEnvironment(t, "Fern", main, api);
    const second = await simulatedEnvironment(t, "Harbor", main, api);
    let { app, page } = await launch(data);
    try {
      await capture(page, "welcome");
      await pair(page, first.base, true);
      await checkGuest(app, "Fern");
      t.diagnostic("Loaded first environment, including API and HMR");
      await page.getByText("Fern studio", { exact: true }).waitFor();
      assert.equal(await view(app, "window.initialCookie"), "");
      await pair(page, second.base);
      await page.getByText("Harbor", { exact: true }).first().waitFor();
      await page.locator(".machine").nth(1).locator(".server-main").first().click();
      await checkGuest(app, "Harbor");
      assert.equal(await view(app, "window.initialCookie"), "");
      await page.locator(".machine").first().locator(".server-main").first().click();
      await checkGuest(app, "Fern");
      assert.equal(await view(app, "document.cookie"), "site=Fern");
      assert.equal(await view(app, "localStorage.getItem('site')"), "Fern");
      const unused = (await sentinel()).port;
      const routed = await view(
        app,
        `fetch("http://127.0.0.1:${unused}/", {mode:"no-cors"}).then(()=>"direct",()=>"refused")`,
      );
      assert.equal(routed, "refused");
      assert.ok(first.history.includes(unused));
      assert.deepEqual(direct, []);
      await shortcut(app, "K");
      const search = page.getByLabel("Find a server");
      await search.fill("t3-thread://v2/" + second.id + "/thread-1");
      await until(
        async () => (await page.locator(".server-main").count()) === 1,
        "Thread link did not narrow the list",
      );
      await search.press("Enter");
      await checkGuest(app, "Harbor");
      const address = page.getByLabel("Address", { exact: true });
      await address.click();
      await address.fill("/empty-error");
      await address.press("Enter");
      await page.getByText("The server returned HTTP 404 with an empty response.").waitFor();
      await page.locator(".waiting").getByRole("button", { name: "Server home" }).click();
      await checkGuest(app, "Harbor");
      await address.click();
      await address.fill("/missing");
      await address.press("Enter");
      await until(
        async () => (await view(app, "document.title")) === "Page not found",
        "Custom error page was hidden",
      );
      await button(page, "Server home").click();
      await checkGuest(app, "Harbor");
      await page.locator(".machine").first().locator(".server-main").first().click();
      await checkGuest(app, "Fern");
      await capture(page, "workspace", app);
      await guestSnapshot(app, "guest");
      await page.locator('[aria-label="Pin tab"]').first().click();
      const selectedPreset = page.locator('.devices [aria-pressed="true"]');
      assert.equal(await selectedPreset.count(), 0);
      const originalWidth = await view(app, "innerWidth");
      await button(page, "Phone · 390 × 844").click();
      await until(
        async () => (await view(app, "innerWidth")) === 390,
        "Phone viewport size incorrect",
      );
      await capture(page, "phone", app);
      await button(page, "Rotate viewport").click();
      await until(
        async () => (await view(app, "innerWidth")) === 844,
        "Landscape viewport size incorrect",
      );
      const desktop = button(page, "Desktop · 1920 × 1080");
      await desktop.click();
      await until(
        async () => (await view(app, "innerWidth === 1920 && innerHeight === 1080")) === true,
        "Desktop preset must emulate 1920 × 1080 CSS pixels",
      );
      assert.equal(await desktop.getAttribute("aria-pressed"), "true");
      assert.equal(await button(page, "Rotate viewport").count(), 0);
      await desktop.click();
      await until(
        async () => (await view(app, "innerWidth")) === originalWidth,
        "Fill mode not restored",
      );
      assert.equal(await selectedPreset.count(), 0);
      await button(page, "Annotate").click();
      await page.getByText("Click an element to leave feedback").waitFor();
      await view(app, "document.querySelector('#save').click()");
      await shortcut(app, "Escape");
      await page.getByText("Click an element to leave feedback").waitFor({ state: "hidden" });
      assert.equal(await page.locator(".compose").count(), 0);
      await button(page, "Annotate").click();
      await page.getByText("Click an element to leave feedback").waitFor();
      await clickElement(app, "#save");
      const comment = page.getByLabel("Element feedback");
      await comment.fill("Make this button a little wider.");
      await page.locator(".element-label").click();
      await page.getByText("Actions.tsx:17", { exact: true }).waitFor();
      await page.locator(".element-label").click();
      assert.equal(await view(app, "document.querySelector('#save').innerText"), "Save changes");
      await page.getByLabel("Include screenshot").check();
      await page.getByAltText("Captured viewport").waitFor();
      const jpeg = await page.getByAltText("Captured viewport").getAttribute("src");
      const pixels = await sharp(Buffer.from(jpeg!.split(",")[1]!, "base64"))
        .removeAlpha()
        .raw()
        .toBuffer();
      let purple = 0;
      for (let i = 0; i < pixels.length; i += 3) {
        if (pixels[i + 2]! > 200 && pixels[i + 1]! < 150 && pixels[i]! > 85) purple++;
      }
      assert.ok(purple > 50, "Screenshot didn't mark the selected element");
      await capture(page, "picker", app);
      await button(page, "Add to batch").click();
      await page.getByText("Make this button a little wider.").waitFor();
      const note = await page.evaluate(
        async () => (await window.browser.initial()).batches[0]!.notes[0]!,
      );
      assert.equal(note.hasScreenshot, true);
      assert.equal("screenshot" in note, false);
      await page.locator("summary").click();
      await page.getByAltText("Queued screenshot").waitFor();
      await page.locator("summary").click();
      await button(page, "Close feedback").click();
      await clickElement(app, "#details");
      await page.getByText("Fern details", { exact: true }).waitFor();
      await shortcut(app, "C", true, true);
      await page.getByText("Click an element to leave feedback").waitFor();
      await clickElement(app, "h1");
      await comment.fill("Tighten up the heading.");
      await comment.press("Enter");
      await page.locator(".queued-note").getByText("Tighten up the heading.").waitFor();
      await capture(page, "review", app);
      await shortcut(app, "Enter");
      await until(async () => await view(app, "document.hasFocus()"), "Page shortcut stole focus");
      assert.equal(first.messages.length, 0);
      await button(page, "Close feedback").click();
      await page.locator(".machine").nth(1).locator(".server-main").first().click();
      await checkGuest(app, "Harbor");
      await button(page, "Feedback").click();
      await page.getByText("No feedback yet").waitFor();
      await button(page, "Annotate").click();
      await page.getByText("Click an element to leave feedback").waitFor();
      await clickElement(app, "h1");
      await comment.fill("Keep this comment in Harbor.");
      await comment.press("Enter");
      await page.getByText("Keep this comment in Harbor.").waitFor();
      const grouped = (await page.evaluate(() => window.browser.initial())).batches;
      assert.deepEqual(
        grouped.map((b) => [b.destination.environmentId, b.notes.length]),
        [
          [first.id, 2],
          [second.id, 1],
        ],
      );
      await button(page, "Clear").click();
      await page.getByText("Delete all feedback for this thread?").waitFor();
      await shortcut(app, "Enter", false);
      await button(page, "Delete all").click();
      await page.getByText("No feedback yet").waitFor();
      await button(page, "Close feedback").click();
      await page.locator(".machine").first().locator(".server-main").first().click();
      first.title("Dashboard refinements");
      await page.getByText("Dashboard refinements", { exact: true }).first().waitFor();
      first.stop();
      await page.getByText("Server stopped", { exact: true }).waitFor();
      assert.equal(
        await app.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children.length,
        ),
        1,
      );
      first.start();
      await until(
        async () => (await view(app, "location.pathname")) === "/details",
        "Restart lost page address",
      );
      await button(page, "Back").click();
      await until(
        async () => (await view(app, "location.pathname")) === "/",
        "Restart lost browser history",
      );
      first.disconnect();
      await page.getByText("Environment offline").waitFor();
      await checkGuest(app, "Fern");
      await button(page, "Feedback").click();
      first.failDelivery(true);
      await button(page, "Queue all").click();
      await page.getByText("The test server rejected delivery.", { exact: true }).first().waitFor();
      assert.equal(first.messages.length, 0);
      t.diagnostic("Verified picker, two-page batch, restart history and failure retention");
      await app.close();
      ({ app, page } = await launch(data));
      await page.locator('[aria-label="Unpin tab"]').first().waitFor();
      await button(page, "Feedback").click();
      await page.getByText("Tighten up the heading.").waitFor();
      if (await page.getByText("Sign in again", { exact: true }).count()) {
        await button(page, "Close feedback").click();
        await pair(page, first.base);
        await button(page, "Feedback").click();
      }
      await checkGuest(app, "Fern");
      await page.locator(".queued-note").nth(1).getByLabel("Edit feedback").click();
      await page.getByLabel("Element feedback").fill("Tighten up the heading tracking.");
      await button(page, "Save changes").click();
      await page.locator(".queued-note").getByText("Tighten up the heading tracking.").waitFor();
      first.failDelivery(false);
      await shortcut(app, "Enter", false);
      await page.getByText("No feedback yet").waitFor();
      assert.equal(first.messages.length, 1);
      const message = first.messages[0]!;
      assert.equal(message.threadId, "thread-1");
      assert.equal(message.type, "message.dispatch");
      assert.deepEqual(message.dispatchMode, { type: "queue_after_active" });
      assert.equal((message.attachments as unknown[]).length, 1);
      const context = JSON.stringify(message.context);
      for (const expected of [
        "#save",
        "SaveButton",
        "Actions.tsx",
        "Tighten up the heading tracking.",
        "Make this button",
        "screenshotContextId",
        "/details",
      ])
        assert.ok(context.includes(expected), expected);
      assert.equal(second.messages.length, 0);
      assert.deepEqual(direct, []);
      assert.deepEqual(errors, []);
    } catch (error) {
      if (!page.isClosed()) {
        await capture(page, "failure", app).catch(() => {});
        t.diagnostic((await page.locator("body").innerText()).slice(0, 1200));
        const details = await view(
          app,
          "[document.title,window.api,window.hmr,window.innerWidth]",
        ).catch(() => null);
        t.diagnostic(
          JSON.stringify({
            details,
            errors,
            first: first.history,
            second: second.history,
            direct,
          }).slice(0, 1000),
        );
      }
      throw error;
    } finally {
      await app.close();
    }
  },
);
