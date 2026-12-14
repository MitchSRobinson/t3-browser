import { z } from "zod";
import type { Destination, Server, Thread } from "../../shared";
import { serverUrl } from "../urls";

const project = z.object({
  id: z.string(),
  title: z.string(),
  workspaceRoot: z.string().optional(),
});
const thread = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullish(),
  settledAt: z.string().nullish(),
  settledOverride: z.enum(["active", "settled"]).nullish(),
  activeRunId: z.string().nullable(),
  status: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullish(),
  deletedAt: z.string().nullish(),
});
const shell = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    snapshot: z.object({ projects: z.array(project), threads: z.array(thread) }),
    resolvedRepositoryIdentityRoots: z.array(z.string()).optional(),
  }),
  z.object({ kind: z.literal("thread.updated"), thread, location: z.string() }),
  z.object({
    kind: z.literal("thread.patched"),
    patch: thread.partial(),
    threadId: z.string(),
    location: z.string(),
  }),
  z.object({ kind: z.literal("thread.removed"), threadId: z.string(), location: z.string() }),
  z.object({ kind: z.literal("project.updated"), project }),
  z.object({ kind: z.literal("project.removed"), projectId: z.string() }),
  z.object({ kind: z.enum(["cursor", "synchronized", "snapshot-required"]) }),
]);

const owner = z.object({ threadId: z.string().min(1) }).nullish();
const discovery = z.object({
  servers: z.array(
    z.object({
      port: z.int().min(1).max(65535),
      url: z.string(),
      processName: z.string().nullable(),
      pid: z.number().nullable(),
      agent: owner,
      terminal: owner,
    }),
  ),
});

export function parseServers(value: unknown): Server[] {
  const result: Server[] = [];
  for (const entry of discovery.parse(value).servers) {
    const url = serverUrl(entry.url, entry.port);
    if (!url) continue;
    const { port, pid, processName } = entry;
    result.push({
      port,
      url,
      pid,
      processName,
      owner: entry.terminal ? "terminal" : entry.agent ? "agent" : null,
      threadId: entry.terminal?.threadId ?? entry.agent?.threadId ?? null,
    });
  }
  return result;
}

export class Directory {
  readonly projects = new Map<string, string>();
  readonly roots = new Map<string, string>();
  readonly threads = new Map<string, Thread>();
  hasSnapshot = false;

  constructor(readonly environmentId: string) {}

  apply(value: unknown): boolean {
    const parsed = shell.safeParse(value);
    if (!parsed.success) {
      if (
        typeof value === "object" &&
        value &&
        "kind" in value &&
        typeof value.kind === "string" &&
        ![
          "snapshot",
          "thread.updated",
          "thread.patched",
          "thread.removed",
          "project.updated",
          "project.removed",
        ].includes(value.kind)
      )
        return false;
      throw parsed.error;
    }
    const item = parsed.data;
    switch (item.kind) {
      case "snapshot":
        // The second, enrichment-only snapshot carries projects but no threads.
        if (!this.hasSnapshot || !item.resolvedRepositoryIdentityRoots) {
          this.projects.clear();
          this.roots.clear();
          this.threads.clear();
          this.hasSnapshot = true;
        }
        for (const p of item.snapshot.projects) this.putProject(p);
        for (const row of item.snapshot.threads) this.put(row);
        break;
      case "thread.updated":
        return item.location === "active"
          ? this.put(item.thread)
          : this.threads.delete(item.thread.id);
      case "thread.patched": {
        const prev = this.threads.get(item.threadId);
        if (!prev) return false;
        return item.location === "active"
          ? this.put({ ...prev, ...item.patch, id: prev.id })
          : this.threads.delete(prev.id);
      }
      case "thread.removed":
        return item.location === "active" && this.threads.delete(item.threadId);
      case "project.updated":
        return this.putProject(item.project);
      case "project.removed":
        this.roots.delete(item.projectId);
        return this.projects.delete(item.projectId);
      case "snapshot-required":
        throw new Error("Shell snapshot required");
      default:
        return false;
    }
    return true;
  }

  private putProject(row: z.infer<typeof project>) {
    const changed =
      this.projects.get(row.id) !== row.title ||
      (!!row.workspaceRoot && this.roots.get(row.id) !== row.workspaceRoot);
    this.projects.set(row.id, row.title);
    if (row.workspaceRoot) this.roots.set(row.id, row.workspaceRoot);
    return changed;
  }

  private put(row: Thread & { archivedAt?: string | null; deletedAt?: string | null }) {
    if (row.archivedAt || row.deletedAt) return this.threads.delete(row.id);
    const prev = this.threads.get(row.id);
    // T3 streams item counts and timestamps during every turn. Update
    // recency for search without redrawing browser tabs for each token.
    this.threads.set(row.id, row);
    return (
      !prev ||
      prev.projectId !== row.projectId ||
      prev.title !== row.title ||
      prev.branch !== row.branch ||
      prev.worktreePath !== row.worktreePath ||
      prev.settledAt !== row.settledAt ||
      prev.settledOverride !== row.settledOverride ||
      prev.status !== row.status ||
      prev.activeRunId !== row.activeRunId
    );
  }

  isSettled(id?: string | null) {
    const row = id && this.threads.get(id);
    if (!row) return false;
    return row.settledOverride ? row.settledOverride === "settled" : !!row.settledAt;
  }

  destination(id?: string | null): Destination | undefined {
    const row = id && this.threads.get(id);
    if (!row || this.isSettled(id)) return;
    const project = this.projects.get(row.projectId);
    if (!project) return;
    return {
      environmentId: this.environmentId,
      threadId: row.id,
      projectId: row.projectId,
      title: row.title || "Untitled thread",
      status: row.status,
      branch: row.branch,
      project,
      ...(row.worktreePath ? { worktreePath: row.worktreePath } : {}),
    };
  }

  search(filter: string) {
    const query = filter.trim().toLowerCase();
    return [...this.threads.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .flatMap((row) => {
        const dest = this.destination(row.id);
        return dest &&
          [dest.project, dest.title, dest.branch, dest.worktreePath, row.id].some((field) =>
            field?.toLowerCase().includes(query),
          )
          ? [dest]
          : [];
      })
      .slice(0, 50);
  }
}
