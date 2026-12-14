import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ZodType } from "zod";
import type { Tab, Batch, Environment } from "../shared";
import { savedBatches, savedWorkspace } from "./schema";

export type SavedEnvironment = Pick<Environment, "id" | "name" | "origin" | "local" | "watched"> & {
  secret?: string;
  customName?: string;
};
export interface SavedWorkspace {
  version?: 2;
  environments: SavedEnvironment[];
  tabs: Tab[];
  active: string | null;
}

export class Storage {
  warning?: string;
  private timer?: NodeJS.Timeout;
  private pending?: SavedWorkspace;
  private lastWorkspace?: string;

  constructor(private root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  private read<T>(file: string, schema: ZodType<T>, fallback: T): T {
    const path = join(this.root, file);
    if (!existsSync(path)) return fallback;
    try {
      return schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      /* Keep the original file for recovery. */
    }
    renameSync(path, `${path}.invalid-${Date.now()}`);
    this.warning = "A saved file couldn’t be read. A recovery copy is in the app data folder.";
    return fallback;
  }

  load() {
    const workspace = this.read("workspace.json", savedWorkspace, {
      environments: [],
      tabs: [],
      active: null,
    });
    // Earlier builds could save the browser's own preview tunnel as a
    // local server. Only discard untouched placeholders from that process.
    const local = new Set(workspace.environments.filter((e) => e.local).map((e) => e.id));
    workspace.tabs = workspace.tabs.filter(
      (tab) =>
        tab.server.processName !== "T3 Browser" ||
        !local.has(tab.environmentId) ||
        tab.pinned ||
        tab.title ||
        tab.url !== tab.server.url ||
        tab.id === workspace.active,
    );
    for (const tab of workspace.tabs) {
      // In the original format "desktop" just meant the available window.
      if (!workspace.version && tab.viewport === "desktop") tab.viewport = "fill";
      if (tab.viewport === "desktop" || tab.viewport === "fill") tab.landscape = false;
      tab.online = false;
      if (!tab.server.threadId) tab.destination = undefined;
    }
    const batches = this.read("feedback.json", savedBatches, []);
    for (const batch of batches) {
      if (batch.sending) {
        batch.sending = false;
        batch.problem =
          "The app closed before T3 confirmed delivery. Check the thread before retrying.";
      }
    }
    return { workspace, batches };
  }

  private write(name: string, data: string) {
    const path = join(this.root, name);
    try {
      writeFileSync(`${path}.tmp`, data, { mode: 0o600, flush: true });
      renameSync(`${path}.tmp`, path);
    } catch {
      this.warning =
        "Couldn’t save changes. Check disk space and permissions before closing the app.";
      throw new Error(this.warning);
    }
  }

  saveFeedback(batches: Batch[]) {
    this.write("feedback.json", JSON.stringify(batches));
  }

  schedule(workspace: SavedWorkspace) {
    this.pending = workspace;
    this.timer ??= setTimeout(() => this.flush(), 350);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending) return;
    try {
      const data = JSON.stringify({ ...this.pending, version: 2 });
      if (data !== this.lastWorkspace) this.write("workspace.json", data);
      this.lastWorkspace = data;
      this.pending = undefined;
    } catch {
      /* Keep the last good file and report the warning in the shell. */
    }
  }
}
