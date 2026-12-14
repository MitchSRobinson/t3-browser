import type { Server, Tab } from "../shared";
import type { Directory } from "./t3/discovery";

export const offlineRetention = 24 * 60 * 60 * 1000;

export const tabId = (environmentId: string, server: Server) =>
  JSON.stringify([environmentId, server.threadId ?? server.checkoutThreadId ?? null, server.port]);

export interface Change {
  restarted: string[];
  stopped: string[];
}

// One canonical tab per environment, owning thread, and listening port.
// Process IDs often change on hot restarts. A different owner never inherits
// the previous view, URL, or destination, even when the port is reused.
export function reconcile(
  tabs: Tab[],
  directory: Directory,
  servers: Server[],
  now = Date.now(),
): Change {
  const environmentId = directory.environmentId;
  const existing = new Map(
    tabs.filter((t) => t.environmentId === environmentId).map((t) => [t.id, t]),
  );
  const change: Change = { restarted: [], stopped: [] };
  for (const server of servers) {
    const id = tabId(environmentId, server);
    const tab = existing.get(id);
    // Retain a saved tab as offline, but never create a new tab for a
    // leftover listener whose checkout or thread has gone away.
    if (server.inactive) {
      if (tab) tab.server = server;
      continue;
    }
    const destination = directory.destination(server.threadId ?? server.checkoutThreadId);
    if (!tab) {
      if (tabs.some((t) => t.id === id)) continue;
      tabs.push({
        id,
        environmentId,
        server,
        destination,
        url: server.url,
        title: "",
        pinned: false,
        online: true,
        lastSeen: now,
        viewport: "fill",
        landscape: false,
      });
    } else {
      existing.delete(id);
      const replaced = !!tab.server.pid && !!server.pid && tab.server.pid !== server.pid;
      if (!tab.online || replaced || tab.server.url !== server.url) {
        change.restarted.push(tab.id);
        if (new URL(tab.server.url).origin !== new URL(server.url).origin) {
          const current = new URL(tab.url);
          const base = new URL(server.url);
          if (current.origin === new URL(tab.server.url).origin) {
            base.pathname = current.pathname;
            base.search = current.search;
            base.hash = current.hash;
          }
          tab.url = base.href;
        }
      }
      if (server.threadId) tab.destination = destination ?? tab.destination;
      else if (replaced || !tab.online) tab.destination = destination;
      tab.server = server;
      tab.online = true;
      tab.lastSeen = now;
    }
  }
  for (const tab of existing.values()) {
    if (
      !tab.server.inactive &&
      directory.isSettled(tab.server.threadId ?? tab.server.checkoutThreadId)
    ) {
      tab.server = { ...tab.server, inactive: "settled" };
    }
    if (tab.online) {
      tab.online = false;
      tab.lastSeen = now;
      change.stopped.push(tab.id);
    }
  }
  return change;
}

export function firstLiveTab(tabs: Tab[], previous?: Tab) {
  const live = tabs.filter((t) => t.online);
  const project = previous?.destination?.projectId;
  return (
    (project &&
      live.find(
        (t) => t.environmentId === previous.environmentId && t.destination?.projectId === project,
      )) ||
    live.find((t) => t.pinned) ||
    live.find((t) => t.destination)
  );
}

export function prune(tabs: Tab[], active: string | null, now = Date.now()) {
  return tabs.filter((tab) => {
    if (tab.online || tab.pinned || tab.id === active) return true;
    // Older builds could retain unopened placeholders for foreign T3 homes.
    if (tab.server.threadId && !tab.destination && !tab.title && tab.url === tab.server.url)
      return false;
    return now - tab.lastSeen < offlineRetention;
  });
}
