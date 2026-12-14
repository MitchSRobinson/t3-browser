import { randomUUID } from "node:crypto";
import { shell, type BrowserWindow } from "electron";
import {
  isWorking,
  sameTarget,
  type Batch,
  type Command,
  type Destination,
  type LinkedMachine,
  type Selection,
  type Server,
  type ShellEvent,
  type Snapshot,
  type Tab,
  type Shortcut,
} from "../shared";
import { Connection } from "./connection";
import { Previews } from "./previews";
import { Storage, type SavedEnvironment } from "./storage";
import { protect } from "./credentials";
import { pairLinked } from "./t3/peers";
import { firstLiveTab, prune, reconcile } from "./tabs";
import {
  describe,
  exchange,
  hasLocalRuntime,
  localOrigin,
  localToken,
  permissions,
} from "./t3/auth";
import { addNote, dispatchFeedback, noteFrom } from "./t3/feedback";
import { parsePairing, threadLink } from "./urls";

function forReview<T extends Selection>({ screenshot, ...rest }: T) {
  return { ...rest, hasScreenshot: !!screenshot };
}

export class Workspace {
  readonly connections = new Map<string, Connection>();
  readonly previews: Previews;
  private tabs: Tab[];
  private active: string | null;
  private batches: Batch[];
  private draft?: { selection: Selection; destination: Destination };
  private rendering?: NodeJS.Timeout;
  private lastInput = Date.now();
  private activityTimer: NodeJS.Timeout;
  private disposed = false;
  private started = false;
  private pairing = new Map<string, Pick<LinkedMachine, "connecting" | "problem">>();

  constructor(
    private window: BrowserWindow,
    private storage: Storage,
    private requestedLink?: string,
  ) {
    const { workspace, batches } = storage.load();
    this.batches = batches;
    this.active = workspace.active;
    this.tabs = prune(workspace.tabs, this.active);
    if (!this.tabs.some((t) => t.id === this.active)) this.active = null;
    this.previews = new Previews(window, {
      update: () => this.changed(),
      notice: (message) => this.notice(message),
      selected: (selection) => {
        const tab = this.tabs.find((t) => t.id === selection.tabId);
        if (!tab?.destination || tab.id !== this.active) return;
        this.draft = { selection, destination: tab.destination };
        this.emit({ type: "selected", selection: forReview(selection) });
      },
      input: (event, input) => this.input(event, input, true),
    });
    this.activityTimer = setInterval(() => this.report(), 20_000);
    const report = () => this.report();
    window.on("focus", () => {
      this.lastInput = Date.now();
      report();
    });
    window.on("blur", report);
    window.on("show", report);
    window.on("hide", report);
    window.on("minimize", report);
    window.on("restore", report);
    window.webContents.on("before-input-event", this.input);
    for (const saved of workspace.environments)
      this.connections.set(saved.id, new Connection(saved, this));
  }

  // The first snapshot is entirely local. Wait for the shell to mount
  // before touching Keychain, creating site sessions or loading previews.
  // Reloading the interface keeps existing connections and pages alive.
  start() {
    if (this.started || this.disposed) return;
    this.started = true;
    for (const connection of this.connections.values()) void connection.start();
  }

  private connect(saved: SavedEnvironment, token?: string) {
    const old = this.connections.get(saved.id);
    if (old) old.stop();
    const connection = new Connection(saved, this, token);
    this.connections.set(saved.id, connection);
    void connection.start();
    this.changed();
  }

  private async pair(command: Extract<Command, { type: "pair" | "local" }>) {
    const remote = command.type === "pair" ? parsePairing(command.address, command.code) : null;
    const origin = remote ? remote.origin : await localOrigin();
    const meta = await describe(origin);
    const old = this.connections.get(meta.environmentId);
    if (old && old.info.local !== !remote)
      throw new Error("This machine is already connected using a different route.");
    const token = remote ? await exchange(origin, remote.token) : await localToken();
    const customName =
      command.type === "pair"
        ? command.name.trim().slice(0, 64) || old?.saved.customName
        : undefined;
    await this.saveSession(meta, origin, token, !remote, customName);
  }

  private async saveSession(
    meta: Awaited<ReturnType<typeof describe>>,
    origin: string,
    token: string,
    local: boolean,
    customName?: string,
  ) {
    await permissions(origin, token, local);
    if (this.disposed) return;
    const secret = await protect(token);
    if (this.disposed) return;
    const old = this.connections.get(meta.environmentId);
    if (old && old.info.local !== local)
      throw new Error("This environment is already connected another way.");
    this.pairing.delete(meta.environmentId);
    this.connect(
      {
        id: meta.environmentId,
        name: customName || meta.label,
        customName,
        origin,
        local,
        watched: old?.info.watched ?? [],
        secret,
      },
      token,
    );
    this.storage.flush();
  }

  private get primary() {
    return [...this.connections.values()].find((c) => c.info.local);
  }

  private async connectLinked(id: string) {
    const primary = this.primary;
    if (
      !primary ||
      primary.info.status !== "connected" ||
      !primary.machines.some((m) => m.id === id)
    )
      throw new Error("Reconnect the primary machine and refresh its linked machines.");
    if (this.connections.has(id) || this.pairing.get(id)?.connecting) return;
    this.pairing.set(id, { connecting: true });
    this.changed();
    try {
      const { meta, origin, token } = await pairLinked(primary.info.id, id);
      if (
        this.disposed ||
        this.primary !== primary ||
        this.connections.has(id) ||
        !primary.machines.some((m) => m.id === id)
      )
        return;
      await this.saveSession(meta, origin, token, false);
    } catch (error) {
      this.pairing.set(id, {
        problem: error instanceof Error ? error.message : "Couldn’t connect this machine.",
      });
      throw error;
    } finally {
      if (this.pairing.get(id)?.connecting) this.pairing.delete(id);
      this.changed();
    }
  }

  activity(connection: Connection) {
    if (this.disposed || this.window.isDestroyed()) return;
    void connection.rpc
      ?.reportActivity(
        this.window.isVisible() && !this.window.isMinimized(),
        this.window.isFocused(),
        Date.now() - this.lastInput < 90_000,
      )
      .catch(() => {});
  }

  private report() {
    for (const connection of this.connections.values()) this.activity(connection);
  }

  update(connection: Connection, servers?: Server[]) {
    const { info, directory } = connection;
    if (this.connections.get(info.id) !== connection || this.disposed) return;
    const online = info.status === "connected";
    // A launch can explicitly request one already-linked machine. Discovery
    // alone never grants the browser access to newly added peers.
    if (
      online &&
      info.local &&
      this.requestedLink &&
      connection.machines.some((m) => m.id === this.requestedLink)
    ) {
      const id = this.requestedLink;
      this.requestedLink = undefined;
      void this.connectLinked(id).catch(() =>
        this.notice("Check Environments to finish connecting the linked machine."),
      );
    }
    if (servers) {
      const current = this.tabs.find((t) => t.id === this.active && t.environmentId === info.id);
      const wasInactive = current?.server.inactive;
      const { restarted, stopped } = reconcile(this.tabs, directory, servers);
      for (const id of [...restarted, ...stopped]) this.previews.suspend(id);
      if (current?.server.inactive && !wasInactive)
        this.active = firstLiveTab(this.tabs, current)?.id ?? null;
      const retained = prune(this.tabs, this.active);
      if (retained.length !== this.tabs.length) {
        const keep = new Set(retained.map((t) => t.id));
        for (const tab of this.tabs) if (!keep.has(tab.id)) this.previews.drop(tab.id);
        this.tabs = retained;
      }
    }
    for (const tab of this.tabs) {
      if (tab.environmentId !== info.id) continue;
      if (!online) {
        this.previews.suspend(tab.id);
        tab.online = false;
        continue;
      }
      const threadId = tab.server.threadId ?? tab.destination?.threadId;
      if (threadId)
        tab.destination =
          directory.destination(threadId) ?? (tab.online ? undefined : tab.destination);
    }
    if (online) {
      for (const batch of this.batches) {
        if (batch.destination.environmentId !== info.id) continue;
        const dest = directory.destination(batch.destination.threadId);
        if (dest) batch.destination = dest;
      }
    }
    if (!this.active) {
      // Only open owned services automatically. An unassigned listener
      // might be a non-project local utility.
      const first = firstLiveTab(this.tabs);
      if (first) this.active = first.id;
    }
    this.sync();
    this.changed();
  }

  private sync() {
    const current = this.tabs.find((t) => t.id === this.active);
    const host = current && this.connections.get(current.environmentId);
    if (current?.online && host?.info.status === "connected")
      this.previews.activate(current, host.profile);
    else this.previews.activate();
  }

  private emit(event: ShellEvent) {
    if (!this.disposed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send("shell", event);
    }
  }

  private notice(message: string) {
    this.emit({ type: "notice", message });
  }

  screenshot(id: string) {
    if (this.draft?.selection.id === id) return this.draft.selection.screenshot;
    for (const batch of this.batches) {
      const note = batch.notes.find((note) => note.id === id);
      if (note) return note.screenshot;
    }
    return undefined;
  }

  snapshot(): Snapshot {
    const primary = this.primary;
    return {
      active: this.active,
      tabs: this.tabs,
      environments: [...this.connections.values()].map((c) => c.info),
      linkedMachines: (primary?.machines ?? [])
        .filter((machine) => !this.connections.has(machine.id))
        .map((machine) => ({ ...machine, ...this.pairing.get(machine.id) })),
      navigation: this.previews.navigation,
      localAvailable: hasLocalRuntime(),
      storageWarning: this.storage.warning,
      batches: this.batches.map((batch) => {
        const conn = this.connections.get(batch.destination.environmentId);
        const unavailable =
          conn?.info.status !== "connected" ||
          conn.info.readOnly ||
          !conn.directory.destination(batch.destination.threadId);
        return { ...batch, notes: batch.notes.map(forReview), unavailable };
      }),
    };
  }

  private changed() {
    if (this.disposed) return;
    this.storage.schedule({
      environments: [...this.connections.values()].map((c) => c.saved),
      tabs: this.tabs,
      active: this.active,
    });
    this.rendering ??= setTimeout(() => {
      this.rendering = undefined;
      this.emit({ type: "state", state: this.snapshot() });
    }, 16);
  }

  private host(id: string) {
    const connection = this.connections.get(id);
    if (!connection) throw new Error("This environment is no longer connected.");
    return connection;
  }

  // Commit a local edit only after the recovery file is safely replaced.
  // In-flight batches keep their identity while other threads are edited.
  private commitFeedback(batches: Batch[]) {
    this.storage.saveFeedback(batches);
    this.batches = batches;
  }

  private async forget(id: string) {
    const connection = this.host(id);
    if (this.batches.some((b) => b.destination.environmentId === id && b.sending))
      throw new Error("Wait for feedback to finish sending.");
    this.commitFeedback(this.batches.filter((b) => b.destination.environmentId !== id));
    for (const tab of this.tabs) if (tab.environmentId === id) this.previews.drop(tab.id);
    this.connections.delete(id);
    this.tabs = this.tabs.filter((t) => t.environmentId !== id);
    if (!this.tabs.some((t) => t.id === this.active))
      this.active = this.tabs.find((t) => t.online)?.id ?? null;
    if (this.draft?.destination.environmentId === id) this.draft = undefined;
    this.sync();
    this.changed();
    this.storage.flush();
    await connection.forget();
  }

  private async feedback(command: Extract<Command, { batchId: string }>) {
    const batch = this.batches.find((b) => b.id === command.batchId);
    if (!batch) throw new Error("This feedback batch is no longer available.");
    if (batch.sending) throw new Error("This feedback is being sent.");
    if (command.type === "send") {
      const conn = this.host(batch.destination.environmentId);
      const { threadId } = batch.destination;
      if (
        !conn.rpc ||
        conn.info.status !== "connected" ||
        conn.info.readOnly ||
        !conn.directory.destination(threadId)
      ) {
        throw new Error("Reconnect the original environment and thread before sending.");
      }
      batch.sending = true;
      batch.problem = undefined;
      this.changed();
      try {
        // Persist the id before dispatch so a retry after a lost response
        // reuses the same T3 command and message IDs.
        this.storage.saveFeedback(this.batches);
        await dispatchFeedback(conn.rpc, batch, () => {
          const thread = conn.directory.threads.get(threadId);
          if (!thread || !conn.directory.destination(threadId))
            throw new Error("This thread is no longer available.");
          return !!thread.activeRunId || isWorking(thread.status);
        });
        this.batches = this.batches.filter((b) => b !== batch);
        this.notice(`Sent feedback to ${batch.destination.title}`);
      } catch (error) {
        batch.problem = error instanceof Error ? error.message : "Couldn’t deliver feedback.";
        throw error;
      } finally {
        batch.sending = false;
        this.changed();
        this.storage.saveFeedback(this.batches);
      }
      return;
    }
    if (command.type === "clear") {
      this.commitFeedback(this.batches.filter((b) => b !== batch));
      return;
    }
    const note = batch.notes.find((n) => n.id === command.noteId);
    if (!note) return;
    const notes =
      command.type === "remove"
        ? batch.notes.filter((n) => n !== note)
        : batch.notes.map((n) =>
            n === note ? noteFrom(note, command.comment, command.screenshot) : n,
          );
    const replacement = {
      ...batch,
      notes,
      id: batch.problem ? randomUUID() : batch.id,
      problem: undefined,
    };
    this.commitFeedback(
      this.batches.map((b) => (b === batch ? replacement : b)).filter((b) => b.notes.length),
    );
  }

  async command(command: Command) {
    this.lastInput = Date.now();
    try {
      if ("batchId" in command) return await this.feedback(command);
      switch (command.type) {
        case "refresh-machines":
          await Promise.all([...this.connections.values()].map((c) => c.refreshMachines()));
          return;
        case "connect-linked":
          return await this.connectLinked(command.environmentId);
        case "local":
        case "pair":
          return await this.pair(command);
        case "forget":
          return await this.forget(command.environmentId);
        case "reconnect": {
          const conn = this.host(command.environmentId);
          return await conn.start(conn.info.local && conn.info.status === "unauthorized");
        }
        case "watch":
        case "unwatch":
          return this.host(command.environmentId).watch(command.url, command.type === "watch");
        case "thread": {
          const { environmentId, threadId } = command.target;
          this.host(environmentId);
          return await shell.openExternal(threadLink(environmentId, threadId));
        }
        case "cancel-selection":
          if (this.draft?.selection.id === command.id) this.draft = undefined;
          return;
        case "add": {
          const selected = this.draft;
          const tab = this.tabs.find((t) => t.id === selected?.selection.tabId);
          if (
            !selected ||
            command.selectionId !== selected.selection.id ||
            !sameTarget(tab?.destination, selected.destination)
          ) {
            throw new Error("The selected page or its owner changed. Select the element again.");
          }
          const next = this.batches.map((b) =>
            sameTarget(b.destination, selected.destination) ? { ...b, notes: [...b.notes] } : b,
          );
          addNote(
            next,
            selected.destination,
            noteFrom(selected.selection, command.comment, command.screenshot),
          );
          this.commitFeedback(next);
          this.draft = undefined;
          return;
        }
      }
      const tab = this.tabs.find((t) => t.id === command.tabId);
      if (!tab) throw new Error("This tab no longer exists.");
      switch (command.type) {
        case "activate":
          this.active = tab.id;
          this.sync();
          break;
        case "pin":
          tab.pinned = !tab.pinned;
          break;
        case "dismiss":
          if (tab.online) throw new Error("Running servers are managed by T3 Code.");
          this.tabs = this.tabs.filter((t) => t !== tab);
          this.previews.drop(tab.id);
          if (this.active === tab.id) this.active = this.tabs.find((t) => t.online)?.id ?? null;
          this.sync();
          break;
        case "assign": {
          if (tab.server.threadId) throw new Error("T3 Code already owns this tab.");
          const dest = this.host(tab.environmentId).directory.destination(command.threadId);
          if (command.threadId && !dest) throw new Error("The thread is no longer available.");
          tab.destination = dest;
          break;
        }
        case "viewport":
          tab.viewport = command.viewport;
          tab.landscape = command.landscape;
          this.sync();
          break;
        case "pick":
          if (command.enabled && !tab.destination)
            throw new Error("Choose a T3 thread for feedback first.");
          if (command.enabled && this.host(tab.environmentId).info.readOnly)
            throw new Error("Pair with orchestration:operate to send feedback.");
          this.previews.action(command);
          break;
        case "browser":
        case "navigate":
          this.previews.action(command);
          break;
      }
    } finally {
      this.changed();
    }
  }

  private input = (event: Electron.Event, input: Electron.Input, fromPage = false) => {
    if (input.type !== "keyDown") return;
    this.lastInput = Date.now();
    const mod = process.platform === "darwin" ? input.meta : input.control;
    const key = input.key.toLowerCase();
    const shortcut: Shortcut | undefined =
      key === "escape" && this.previews.navigation.picking
        ? "cancel"
        : input.control && key === "tab"
          ? input.shift
            ? "previous"
            : "next"
          : mod && key === "l"
            ? "location"
            : mod && key === "k"
              ? "search"
              : mod && key === "b"
                ? "sidebar"
                : mod && key === ","
                  ? "settings"
                  : mod && input.shift && key === "c"
                    ? "pick"
                    : mod && input.shift && key === "f"
                      ? "feedback"
                      : !fromPage && mod && key === "enter"
                        ? "send"
                        : undefined;
    if (shortcut) {
      event.preventDefault();
      if (!input.isAutoRepeat) {
        this.window.webContents.focus();
        this.emit({ type: "shortcut", shortcut });
      }
      return;
    }
    if (!mod || !this.active) return;
    const action =
      key === "r"
        ? input.shift
          ? "hardReload"
          : "reload"
        : key === "["
          ? "back"
          : key === "]"
            ? "forward"
            : (input.alt || input.shift) && key === "i"
              ? "inspect"
              : null;
    if (action) {
      event.preventDefault();
      void this.command({ type: "browser", tabId: this.active, action }).catch(() => {});
    }
  };

  close() {
    this.disposed = true;
    clearInterval(this.activityTimer);
    clearTimeout(this.rendering);
    for (const conn of this.connections.values()) conn.stop();
    this.previews.close();
    this.storage.flush();
  }
}
