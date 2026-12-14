import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { describe, exchange } from "../src/main/t3/auth";
import { Directory } from "../src/main/t3/discovery";
import { checkoutMatches, localListeners } from "../src/main/t3/local";
import { Rpc } from "../src/main/t3/rpc";
import type { Bridge } from "../src/shared";
import { isolatedT3, until } from "./fixture";

declare global {
  interface Window {
    browser: Bridge;
  }
}

const exe =
  process.platform === "darwin" ? "T3 Browser.app/Contents/MacOS/T3 Browser" : "T3 Browser";
const binary = resolve("release", `T3 Browser-${process.platform}-${process.arch}`, exe);

test(
  "packaged companion connects to an isolated T3 and follows a native terminal server",
  { timeout: 110_000 },
  async (t) => {
    assert.ok(existsSync(binary), "Run pnpm run package first");
    const { home, origin, pairing } = await isolatedT3(t);
    const work = join(home, "workspace");
    const data = join(home, "companion");
    await mkdir(data);
    const { environmentId } = await describe(origin);
    const directory = new Directory(environmentId);
    const token = await exchange(origin, await pairing());
    let problem: Error | undefined;
    const rpc = new Rpc(
      { origin, token },
      () => {
        rpc.subscribe("orchestration.subscribeShell", { acceptShellDeltas: true }, (item) =>
          directory.apply(item),
        );
        void rpc.reportActivity(true, true, true).catch((error) => {
          problem = error;
        });
      },
      (err) => {
        problem = err;
      },
    );
    t.after(() => rpc.close());
    await until(() => {
      if (problem) throw problem;
      return directory.search("").length;
    }, "No temporary T3 thread");
    const dest = directory.search("")[0]!;
    // Give this test thread a prepared, unreleased turn. New feedback can
    // safely queue behind it without invoking an external agent.
    await rpc.call("orchestration.dispatchCommand", {
      type: "message.dispatch",
      commandId: randomUUID(),
      threadId: dest.threadId,
      messageId: randomUUID(),
      text: "Test fixture",
      createdBy: "user",
      creationSource: "web",
      attachments: [],
      dispatchMode: { type: "defer_start" },
    });
    await until(
      () => !!directory.threads.get(dest.threadId)?.activeRunId,
      "Could not stage the test turn",
    );
    // This fixture and its terminal run in the temporary project, never in
    // the user's T3 server. The companion itself does not use terminal RPCs.
    await writeFile(
      join(work, "fixture.mjs"),
      `
    import {createServer} from "node:http";
    import {writeFileSync} from "node:fs";
    const mode=process.argv[2]||"server";
    const title=mode==="external"?"Outside T3":mode==="agent"?"Agent service":"Isolated project";
    const http=createServer((_,r)=>{
      r.setHeader("Content-Type","text/html");
      r.end('<!DOCTYPE html><title>'+title+'</title><h1 id="target">Ready for review</h1>');
    });
    http.listen(0,'127.0.0.1',()=>writeFileSync(new URL('./'+mode+'.port',import.meta.url),String(http.address().port)));
    setTimeout(()=>process.exit(), 85000);
  `,
    );
    const terminal = { threadId: dest.threadId, terminalId: "browser-fixture" };
    const launchTerminal = () => rpc.call("terminal.open", { ...terminal, cwd: work });
    await launchTerminal();
    const quoted = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const dataLine = quoted(process.execPath) + " " + quoted(join(work, "fixture.mjs")) + "\r";
    await rpc.call("terminal.write", { ...terminal, data: dataLine });
    const portFile = join(work, "server.port");
    await until(
      () => existsSync(portFile),
      "T3’s test terminal did not start the fixture",
      6_000,
    ).catch(async (error) => {
      const terminalState = (await launchTerminal()) as { history?: string };
      t.diagnostic("Test terminal output " + (terminalState.history?.slice(-480) ?? "unavailable"));
      throw error;
    });
    const port = Number(await readFile(portFile, "utf8"));
    const env = { ...process.env, T3_BROWSER_DATA_DIR: data, T3CODE_HOME: home };
    const child = spawn(
      binary,
      ["--use-mock-keychain", "--user-data-dir=" + data, "--remote-debugging-port=0"],
      { env, stdio: ["ignore", "ignore", "pipe"] },
    );
    let socket = "";
    let launchError = "";
    child.stderr.on("data", (chunk) => {
      launchError += String(chunk);
      socket =
        launchError.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w/-]+)/)?.[1] ?? "";
    });
    let browser: Browser | undefined;
    let page: Page | undefined;
    try {
      await until(() => {
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error("App exited on startup. " + launchError.slice(-300));
        return socket;
      }, "No DevTools connection to packaged window");
      browser = await chromium.connectOverCDP(socket);
      const context = browser.contexts()[0]!;
      await until(() => {
        page = context.pages().find((p) => p.url().endsWith("/dist/index.html"));
        return page;
      }, "Missing browser shell");
      const ui = page!;
      ui.setDefaultTimeout(12_000);
      await ui.locator(".choice").first().click();
      const state = () => ui.evaluate(() => window.browser.initial());
      await until(
        async () => {
          const current = await state();
          const env = current.environments[0];
          if (env?.problem) throw new Error(env.problem);
          return env?.status === "connected";
        },
        "Local connection failed",
        25_000,
      );
      await until(
        async () =>
          (await state()).tabs.some(
            (tab) => tab.online && tab.server.port === port && tab.server.owner === "terminal",
          ),
        "T3 did not discover the terminal server",
        25_000,
      );
      const snapshot = await state();
      const tab = snapshot.tabs.find((tab) => tab.server.port === port)!;
      assert.equal(tab.destination?.threadId, dest.threadId);
      assert.equal(snapshot.active, tab.id);
      assert.equal(snapshot.environments[0]!.id, environmentId);
      assert.ok(!JSON.stringify(snapshot).includes(token));
      await ui.getByText("Isolated project", { exact: true }).waitFor();
      const target = context.pages().find((p) => p.url().startsWith(`http://localhost:${port}/`));
      assert.ok(target, "Could not locate the native development view");
      assert.equal(await target.evaluate(() => typeof window.browser), "undefined");
      await ui.getByRole("button", { name: "Annotate", exact: true }).click();
      await ui.getByText("Click an element to leave feedback").waitFor();
      await target.locator("#target").click();
      await ui.getByLabel("Element feedback").fill("Test comment from the packaged browser");
      await ui.getByLabel("Include screenshot").check();
      await ui.getByRole("button", { name: "Add to batch" }).click();
      await ui.locator(".queued-note").waitFor();
      const batch = (await state()).batches[0]!;
      assert.equal(batch.destination.threadId, dest.threadId);
      assert.equal(directory.threads.get(dest.threadId)!.status, "preparing");
      await ui.getByRole("button", { name: "Queue all" }).click();
      await until(async () => {
        const [batch] = (await state()).batches;
        if (batch?.problem) throw new Error(batch.problem);
        return !batch;
      }, "T3 did not acknowledge the native feedback");
      let result = "";
      rpc.subscribe("orchestration.subscribeThread", { threadId: dest.threadId }, (item) => {
        result += JSON.stringify(item);
      });
      await until(() => result.includes(batch.id), "Queued message missing from T3");
      for (const expected of [
        "Test comment from the packaged browser",
        "screenshotContextId",
        "preview-annotation",
        "#target",
        "queued",
      ]) {
        assert.ok(result.includes(expected), expected + " missing from thread");
      }
      await rpc.call("terminal.close", terminal);
      await until(
        async () => !(await state()).tabs.find((t) => t.id === tab.id)?.online,
        "Server stop did not propagate",
        25_000,
      );
      t.diagnostic("Verified terminal ownership, queued feedback and live stop detection");
      await ui.getByRole("button", { name: "Close feedback" }).click();
      // Test runners started inside T3 may carry their own T3CODE_THREAD_ID.
      // Give the child only the isolated fixture's owner, or no owner at all.
      const staleDir = join(work, "old-checkout");
      await mkdir(staleDir);
      const isolatedServer = async (mode: "agent" | "external" | "checkout" | "old") => {
        const child = spawn(process.execPath, [join(work, "fixture.mjs"), mode], {
          cwd: mode === "external" ? home : mode === "old" ? staleDir : work,
          stdio: "ignore",
          env: {
            HOME: home,
            PATH: process.env.PATH,
            ...(mode === "agent" || mode === "old" ? { T3CODE_THREAD_ID: dest.threadId } : {}),
          },
        });
        t.after(() => {
          child.kill("SIGTERM");
        });
        const path = join(work, mode + ".port");
        await until(() => existsSync(path), "Could not bind the " + mode + " fixture");
        return Number(await readFile(path, "utf8"));
      };
      const external = await isolatedServer("external");
      const agent = await isolatedServer("agent");
      const checkout = await isolatedServer("checkout");
      const old = await isolatedServer("old");
      const listeners = (await localListeners()).filter((s) => s.port === checkout);
      const match = checkoutMatches(directory, listeners).get(checkout);
      assert.equal(
        match?.threadId,
        dest.threadId,
        JSON.stringify({
          work,
          root: directory.roots.get(dest.projectId),
          worktree: dest.worktreePath,
          listeners,
          match,
        }),
      );
      await until(
        async () =>
          (await state()).tabs.some(
            (t) =>
              t.online &&
              t.server.port === checkout &&
              t.server.checkoutThreadId === dest.threadId &&
              t.destination?.threadId === dest.threadId,
          ),
        "An unmarked listener in the active checkout was omitted or misattributed",
        25_000,
      );
      assert.deepEqual((await state()).environments[0]!.watched, []);
      t.diagnostic("Matched an unmarked web server by checkout without creating manual watches");
      await ui
        .locator(".server-row:not(.stopped) .server-main")
        .filter({ hasText: ":" + old })
        .click({ timeout: 25000 });
      await until(async () => {
        const { tabs, active } = await state();
        return tabs.find((t) => t.id === active)?.server.port === old;
      }, "Could not select the old server");
      await rmdir(staleDir);
      await until(
        async () => {
          const { tabs, active } = await state();
          const retired = tabs.find((t) => t.server.port === old);
          return (
            retired?.server.inactive === "removed" &&
            !retired.online &&
            tabs.some(
              (t) => t.online && t.id === active && t.destination?.threadId === dest.threadId,
            )
          );
        },
        "A process left in a deleted directory kept the active tab",
        25000,
      );
      t.diagnostic(
        "Restored the live tab after removing another running server’s working directory",
      );
      await ui.getByRole("button", { name: "Watch a server" }).click();
      await ui.getByLabel("Server address").fill("localhost:" + external);
      await ui.getByRole("button", { name: "Watch server" }).click();
      const watched = async () => (await state()).tabs.find((t) => t.server.port === external);
      await until(async () => (await watched())?.online, "No configured unassigned server", 25_000);
      await until(
        async () =>
          (await state()).tabs.some(
            (t) =>
              t.server.port === agent &&
              t.server.owner === "agent" &&
              t.destination?.threadId === dest.threadId,
          ),
        "Could not resolve the test agent owner",
        25_000,
      );
      assert.equal((await watched())?.destination, undefined);
      assert.equal((await watched())?.server.threadId, null);
      await ui
        .locator(".free .server-main")
        .filter({ hasText: ":" + external })
        .click();
      await ui.getByText("Outside T3", { exact: true }).waitFor();
      await ui.getByRole("button", { name: "Annotate", exact: true }).click();
      const assignment = ui.getByRole("dialog");
      await assignment.getByPlaceholder("Search by project, thread or branch").fill(dest.threadId);
      await assignment.locator(".target-row").click();
      await until(
        async () => (await watched())?.destination?.threadId === dest.threadId,
        "Manual assignment failed",
      );
      await ui.getByRole("button", { name: "Environments", exact: true }).click();
      await ui.getByRole("button", { name: "Stop watching URL" }).click();
      await until(
        async () => !(await watched())?.online,
        "Watched URL remained active after removal",
        25_000,
      );
      t.diagnostic(
        "Verified agent ownership, unassigned discovery, choosing a thread and stopping the URL watch",
      );
      assert.equal(problem, undefined);
    } catch (e) {
      if (page && !page.isClosed()) {
        const text = await page
          .locator("body")
          .innerText()
          .catch(() => "");
        t.diagnostic(text.slice(0, 500));
      }
      throw e;
    } finally {
      await browser?.close();
      child.kill("SIGTERM");
      await until(
        () => child.exitCode !== null || child.signalCode !== null,
        "Packaged browser did not exit",
        5000,
      ).catch(() => child.kill("SIGKILL"));
    }
  },
);
