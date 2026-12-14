import { useState, type RefObject, type ReactNode } from "react";
import {
  Bot,
  ChevronRight,
  CircleDashed,
  Folder,
  FolderOpen,
  GitBranch,
  Globe2,
  Keyboard,
  LoaderCircle,
  MessageSquareText,
  PanelLeftClose,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  SquareTerminal,
  Unplug,
  X,
} from "lucide-react";
import { isWorking, sameTarget, type Destination, type Tab } from "../shared";
import { Brand, Dot, EnvironmentIcon, IconButton, mod, tagName, useUI } from "./common";

function matches(t: Tab, term: string) {
  const dest = t.destination;
  const thread = t.server.threadId ?? dest?.threadId;
  const path = thread && [t.environmentId, thread].map(encodeURIComponent).join("/");
  return [
    tagName(t),
    t.server.processName,
    t.url,
    t.server.url,
    dest?.title,
    dest?.project,
    dest?.branch,
    dest?.worktreePath,
    t.server.port,
    thread,
    thread && "t3-thread://v2/" + t.environmentId + "/" + thread,
    path && "t3-thread://v2/" + path,
    path && "t3code://threads/" + path,
  ].some((s) => s?.toString().toLowerCase().includes(term));
}

function Branch({
  id,
  label,
  children,
  defaultClosed = false,
  force = false,
  className = "",
  after,
}: {
  id: string;
  label: ReactNode;
  children: ReactNode;
  defaultClosed?: boolean;
  force?: boolean;
  className?: string;
  after?: ReactNode;
}) {
  const key = "branch-" + id;
  const [collapsed, set] = useState(
    () => (localStorage.getItem(key) ?? String(defaultClosed)) === "true",
  );
  const open = !collapsed || force;
  return (
    <section className={`branch ${className} ${open ? "open" : ""}`}>
      <div className="branch-row">
        <button
          className="branch-toggle"
          aria-expanded={open}
          onClick={() => {
            localStorage.setItem(key, String(!collapsed));
            set(!collapsed);
          }}
        >
          <ChevronRight size={13} className="chevron" />
          {label}
        </button>
        {after}
      </div>
      {open && <div className="children">{children}</div>}
    </section>
  );
}

function ServerRow({ tab }: { tab: Tab }) {
  const { state, current, run, go } = useUI();
  const active = tab.id === current?.id;
  const busy = active && state.navigation.loading;
  const inferred =
    !!tab.server.checkoutThreadId && tab.server.checkoutThreadId === tab.destination?.threadId;
  const Icon =
    tab.server.owner === "terminal"
      ? SquareTerminal
      : tab.server.owner === "agent"
        ? Bot
        : inferred
          ? GitBranch
          : Globe2;
  const source =
    tab.server.owner === "terminal"
      ? "Started in a T3 terminal"
      : tab.server.owner === "agent"
        ? "Started by a T3 agent"
        : inferred
          ? "Matched by checkout"
          : "Watched server";
  return (
    <div className={`server-row ${active ? "selected" : ""} ${!tab.online ? "stopped" : ""}`}>
      <button
        className="server-main"
        aria-current={active ? "page" : undefined}
        title={[tab.url, source, tab.server.processName, tab.server.pid && "PID " + tab.server.pid]
          .filter(Boolean)
          .join(" · ")}
        onClick={() => go(tab.id)}
      >
        {busy ? (
          <LoaderCircle size={15} className="spin" />
        ) : tab.online ? (
          <Icon size={15} />
        ) : (
          <Unplug size={15} />
        )}
        <span className="truncate">
          {tab.server.inactive === "removed"
            ? "Checkout removed"
            : tab.server.inactive === "settled"
              ? "Thread settled"
              : tagName(tab)}
        </span>
        <span className="port">:{tab.server.port}</span>
      </button>
      {!tab.online && !tab.pinned ? (
        <IconButton
          label="Remove offline tab"
          className="pin"
          onClick={() => void run({ type: "dismiss", tabId: tab.id })}
        >
          <X />
        </IconButton>
      ) : (
        <IconButton
          label={tab.pinned ? "Unpin tab" : "Pin tab"}
          className={`pin ${tab.pinned ? "kept" : ""}`}
          onClick={() => void run({ type: "pin", tabId: tab.id })}
        >
          {tab.pinned ? (
            <>
              <Pin className="pin-icon" fill="currentColor" />
              <PinOff className="unpin-icon" />
            </>
          ) : (
            <Pin />
          )}
        </IconButton>
      )}
    </div>
  );
}

function group<T>(items: T[], key: (value: T) => string) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const rows = result.get(id) ?? [];
    rows.push(item);
    result.set(id, rows);
  }
  return [...result];
}

function ThreadLabel({ destination }: { destination: Destination }) {
  const { state } = useUI();
  const count = state.batches.find((b) => sameTarget(b.destination, destination))?.notes.length;
  return (
    <>
      {isWorking(destination.status) ? <Dot status="working" /> : <CircleDashed size={13} />}
      <span
        className="truncate"
        title={[destination.title, destination.branch, destination.worktreePath]
          .filter(Boolean)
          .join("\n")}
      >
        {destination.title}
      </span>
      {count ? <span className="badge">{count}</span> : null}
    </>
  );
}

function Tree({ id, items, search }: { id: string; items: Tab[]; search: boolean }) {
  const { current } = useUI();
  const online = items
    .filter((t) => t.online || t.pinned)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.server.port - b.server.port);
  const offline = items.filter((t) => !t.online && !t.pinned);
  const projects = group(
    online.filter((t) => t.destination),
    (t) => t.destination!.projectId,
  );
  const free = online.filter((t) => !t.destination && !t.server.threadId);
  const unavailable = online.filter((t) => !t.destination && t.server.threadId);
  return (
    <>
      {projects.map(([projectId, tabs]) => (
        <Branch
          key={projectId}
          id={id + projectId}
          className="project"
          force={search}
          label={
            <>
              <Folder size={15} className="folder-closed" />
              <FolderOpen size={15} className="folder-open" />
              <span className="truncate">{tabs[0]!.destination!.project}</span>
            </>
          }
        >
          {group(tabs, (t) => t.destination!.threadId).map(([threadId, group]) => (
            <Branch
              key={threadId}
              id={id + threadId}
              className="thread"
              force={search}
              label={<ThreadLabel destination={group[0]!.destination!} />}
            >
              {group.map((tab) => (
                <ServerRow key={tab.id} tab={tab} />
              ))}
            </Branch>
          ))}
        </Branch>
      ))}
      {!!free.length && (
        <Branch
          id={"free" + id}
          className="project free"
          label={
            <>
              <Globe2 size={15} />
              Unassigned
            </>
          }
          force={search}
        >
          {free.map((t) => (
            <ServerRow key={t.id} tab={t} />
          ))}
        </Branch>
      )}
      {!!unavailable.length && (
        <Branch
          id={"unavailable" + id}
          className="project unavailable"
          force={search}
          label={
            <>
              <CircleDashed size={15} />
              <span title="T3 reported an owner outside the active thread list. Feedback is disabled.">
                Thread unavailable
              </span>
            </>
          }
        >
          {unavailable.map((t) => (
            <ServerRow key={t.id} tab={t} />
          ))}
        </Branch>
      )}
      {!!offline.length && (
        <Branch
          id={"offline" + id}
          defaultClosed
          force={search || offline.some((t) => t.id === current?.id)}
          className="project offline"
          label={
            <>
              <Unplug size={14} />
              Offline <span className="count">{offline.length}</span>
            </>
          }
        >
          {offline.map((t) => (
            <ServerRow key={t.id} tab={t} />
          ))}
        </Branch>
      )}
    </>
  );
}

export function Sidebar({ searchRef }: { searchRef: RefObject<HTMLInputElement | null> }) {
  const { state, show, go, toggleSidebar } = useUI();
  const [filter, setFilter] = useState("");
  const term = filter.toLowerCase().trim();
  const linked = state.linkedMachines.filter((machine) =>
    machine.name.toLowerCase().includes(term),
  );
  const total = state.batches.reduce((sum, b) => sum + b.notes.length, 0);
  const results = state.tabs.filter(
    (t) =>
      matches(t, term) ||
      state.environments.some(
        (e) => e.id === t.environmentId && e.name.toLowerCase().includes(term),
      ),
  );
  return (
    <aside className="sidebar" aria-label="Servers">
      <div className="sidebar-top drag">
        <span className="traffic" />
        <IconButton label="Hide sidebar" keys={mod + "B"} onClick={toggleSidebar}>
          <PanelLeftClose />
        </IconButton>
      </div>
      <div className="sidebar-brand">
        <Brand />
        <b>T3 Browser</b>
        <IconButton label="Watch a server" onClick={() => show("watch")}>
          <Plus />
        </IconButton>
      </div>
      <div className="search-box">
        <Search size={15} />
        <input
          ref={searchRef}
          type="text"
          placeholder="Find a server"
          aria-label="Find a server"
          title="Search by port, project, branch, worktree or T3 thread link"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setFilter("");
              e.currentTarget.blur();
            }
            if (e.key === "Enter" && results.length) {
              go(results[0]!.id);
              setFilter("");
              e.currentTarget.blur();
            }
          }}
        />
        {filter ? (
          <IconButton label="Clear search" onClick={() => setFilter("")}>
            <X />
          </IconButton>
        ) : (
          <kbd>{mod}K</kbd>
        )}
      </div>
      <nav className="tree">
        {state.environments.map((env) => {
          const items = results.filter((t) => t.environmentId === env.id);
          if (term && !items.length && !env.name.toLowerCase().includes(term)) return null;
          return (
            <Branch
              key={env.id}
              id={env.id}
              className="machine"
              force={!!term}
              label={
                <>
                  <EnvironmentIcon local={env.local} />
                  <span className="truncate" title={env.name}>
                    {env.name}
                  </span>
                  <Dot status={env.status} />
                  <span className="count">{items.filter((t) => t.online).length}</span>
                </>
              }
            >
              {env.status !== "connected" && env.status !== "connecting" && (
                <button className="tree-hint warning" onClick={() => show("connections")}>
                  {env.status === "unauthorized" ? "Sign in again" : "Connection lost"}
                </button>
              )}
              {!items.length && (env.status === "connected" || env.status === "connecting") && (
                <div className="tree-hint">
                  {env.status === "connected" ? "No servers running" : "Looking for servers…"}
                </div>
              )}
              <Tree id={env.id} items={items} search={!!term} />
            </Branch>
          );
        })}
        {linked.map((machine) => (
          <section key={machine.id} className="machine">
            <div className="branch-row">
              <button
                className="branch-toggle linked-machine"
                title={machine.problem ?? "Linked through T3 Code. Open Environments to connect."}
                onClick={() => show("connections")}
              >
                <EnvironmentIcon local={false} />
                <span className="truncate">{machine.name}</span>
                {machine.connecting ? (
                  <Dot status="connecting" />
                ) : (
                  <span className="count">{machine.problem ? "Retry" : "Connect"}</span>
                )}
              </button>
            </div>
          </section>
        ))}
        {term &&
          !results.length &&
          !linked.length &&
          !state.environments.some((env) => env.name.toLowerCase().includes(term)) && (
            <div className="search-empty">No matching servers</div>
          )}
      </nav>
      <footer className="sidebar-footer">
        <button className="footer-item" onClick={() => show("queue")}>
          <MessageSquareText size={16} />
          All feedback
          <span className={total ? "badge" : "count"}>{total}</span>
        </button>
        <div className="footer-last">
          <button className="footer-item" onClick={() => show("connections")}>
            <Settings2 size={16} />
            Environments
          </button>
          <IconButton label="Keyboard shortcuts" onClick={() => show("keys")}>
            <Keyboard />
          </IconButton>
        </div>
      </footer>
    </aside>
  );
}
