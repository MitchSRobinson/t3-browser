export type ConnectionState = "connecting" | "connected" | "offline" | "unauthorized";

export interface Environment {
  id: string;
  name: string;
  origin: string;
  local: boolean;
  watched: string[];
  status: ConnectionState;
  problem?: string;
  temporary?: boolean;
  readOnly?: boolean;
  tunnelProblem?: string;
  version?: string;
  discoveryProblem?: string;
}

// A link is visible before this browser has its own session on that machine.
export interface LinkedMachine {
  id: string;
  name: string;
  connecting?: boolean;
  problem?: string;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  branch: string | null;
  worktreePath?: string | null;
  settledAt?: string | null;
  settledOverride?: "active" | "settled" | null;
  status: string;
  activeRunId: string | null;
  updatedAt: string;
}

export interface Target {
  environmentId: string;
  threadId: string;
}

export interface Destination extends Target {
  projectId: string;
  project: string;
  title: string;
  branch: string | null;
  worktreePath?: string;
  status: string;
}

export interface Server {
  port: number;
  url: string;
  pid: number | null;
  processName: string | null;
  threadId: string | null;
  owner: "agent" | "terminal" | null;
  /** Inferred from a unique local checkout. Users may override this choice. */
  checkoutThreadId?: string;
  inactive?: "settled" | "removed";
}

export const presets = {
  desktop: { width: 1920, height: 1080 },
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
};
export type Viewport = "fill" | keyof typeof presets;

export function viewportSize(viewport: Viewport, landscape = false) {
  if (viewport === "fill") return null;
  const size = presets[viewport];
  return landscape && viewport !== "desktop" ? { width: size.height, height: size.width } : size;
}

export function fitViewport(area: Rect, size: ReturnType<typeof viewportSize>) {
  if (!size) return { rect: area, scale: 1 };
  // Leave room for the frame and a 32px caption above it.
  const scale = Math.max(
    0,
    Math.min(1, (area.width - 40) / size.width, (area.height - 78) / size.height),
  );
  const width = Math.round(size.width * scale);
  const height = Math.round(size.height * scale);
  const x = area.x + (area.width - width) / 2;
  const y = area.y + (area.height - height + 32) / 2;
  return { rect: { x, y, width, height }, scale };
}

export interface Tab {
  id: string;
  environmentId: string;
  server: Server;
  destination?: Destination;
  url: string;
  title: string;
  pinned: boolean;
  online: boolean;
  lastSeen: number;
  viewport: Viewport;
  landscape: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementDetails {
  pageUrl: string;
  pageTitle: string | null;
  tagName: string;
  selector: string | null;
  htmlPreview: string;
  componentName: string | null;
  source: {
    functionName: string | null;
    fileName: string | null;
    lineNumber: number | null;
    columnNumber: number | null;
  } | null;
  styles: string;
}

export interface Selection {
  id: string;
  tabId: string;
  element: ElementDetails;
  screenshot?: string;
}

export interface Note extends Selection {
  comment: string;
}

export interface Batch {
  id: string;
  destination: Destination;
  notes: Note[];
  sending?: boolean;
  problem?: string;
  unavailable?: boolean;
}

// The main process owns the JPEGs. A toolbar or loading-state change should
// never copy every screenshot in the queue across the renderer boundary.
export interface ReviewSelection extends Omit<Selection, "screenshot"> {
  hasScreenshot: boolean;
}
export interface ReviewNote extends ReviewSelection {
  comment: string;
}
export interface ReviewBatch extends Omit<Batch, "notes"> {
  notes: ReviewNote[];
}

export interface Navigation {
  back: boolean;
  forward: boolean;
  loading: boolean;
  error?: string;
  picking: boolean;
}

export interface Snapshot {
  environments: Environment[];
  linkedMachines: LinkedMachine[];
  tabs: Tab[];
  active: string | null;
  navigation: Navigation;
  batches: ReviewBatch[];
  localAvailable: boolean;
  storageWarning?: string;
}

export type Shortcut =
  | "location"
  | "search"
  | "feedback"
  | "sidebar"
  | "pick"
  | "cancel"
  | "next"
  | "previous"
  | "settings"
  | "send";
export type Command =
  | { type: "local" }
  | { type: "connect-linked"; environmentId: string }
  | { type: "refresh-machines" }
  | { type: "pair"; address: string; code: string; name: string }
  | { type: "watch" | "unwatch"; environmentId: string; url: string }
  | { type: "reconnect" | "forget"; environmentId: string }
  | { type: "activate" | "pin" | "dismiss"; tabId: string }
  | { type: "navigate"; tabId: string; url: string }
  | {
      type: "browser";
      tabId: string;
      action: "back" | "forward" | "home" | "stop" | "reload" | "hardReload" | "inspect" | "copy";
    }
  | { type: "viewport"; tabId: string; viewport: Viewport; landscape: boolean }
  | { type: "thread"; target: Target }
  | { type: "assign"; tabId: string; threadId: string | null }
  | { type: "pick"; tabId: string; enabled: boolean }
  | { type: "cancel-selection"; id: string }
  | { type: "add"; selectionId: string; comment: string; screenshot: boolean }
  | { type: "edit"; batchId: string; noteId: string; comment: string; screenshot: boolean }
  | { type: "remove"; batchId: string; noteId: string }
  | { type: "clear"; batchId: string }
  | { type: "send"; batchId: string };

export type ShellEvent =
  | { type: "state"; state: Snapshot }
  | { type: "shortcut"; shortcut: Shortcut }
  | { type: "selected"; selection: ReviewSelection }
  | { type: "notice"; message: string };

export interface Bridge {
  mac: boolean;
  ready(): void;
  initial(): Promise<Snapshot>;
  screenshot(id: string): Promise<string | undefined>;
  command(command: Command): Promise<void>;
  bounds(tabId: string | null, rect: Rect | null): void;
  searchThreads(environmentId: string, filter: string): Promise<Destination[]>;
  listen(fn: (event: ShellEvent) => void): () => void;
}

export function sameTarget(a?: Target, b?: Target): boolean {
  return !!a && !!b && a.environmentId === b.environmentId && a.threadId === b.threadId;
}

export function isWorking(status?: string) {
  return !!status && ["preparing", "starting", "running", "waiting", "queued"].includes(status);
}

export const maxNotes = 100;
export const maxComment = 8000;
