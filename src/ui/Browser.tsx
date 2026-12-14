import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CodeXml,
  Copy,
  CornerDownLeft,
  GitBranch,
  Globe2,
  House,
  LoaderCircle,
  LockKeyhole,
  MessageSquareText,
  Monitor,
  PanelLeftOpen,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCw,
  Smartphone,
  SquareMousePointer,
  Tablet,
  Unplug,
  X,
} from "lucide-react";
import { fitViewport, isWorking, presets, sameTarget, viewportSize, type Command } from "../shared";
import { Dot, EnvironmentIcon, IconButton, Illustration, mod, shift, useUI } from "./common";

type BrowserAction = Extract<Command, { type: "browser" }>["action"];

export function Toolbar({ locationRef }: { locationRef: RefObject<HTMLInputElement | null> }) {
  const { state, current, run, sidebar, toggleSidebar, annotate, toggleFeedback, feedbackOpen } =
    useUI();
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(0);
  const nav = state.navigation;
  const url = current?.url ?? "";
  const disabled = !current?.online;
  const count = state.batches.find((b) => sameTarget(b.destination, current?.destination))?.notes
    .length;
  const action = (action: BrowserAction) =>
    current && void run({ type: "browser", tabId: current.id, action });
  function togglePreset(preset: keyof typeof presets) {
    if (!current) return;
    const viewport = current.viewport === preset ? "fill" : preset;
    void run({ type: "viewport", viewport, landscape: false, tabId: current.id });
  }
  useEffect(() => {
    setEditing(false);
    setCopied(false);
    locationRef.current?.blur();
  }, [current?.id, locationRef]);
  return (
    <header className="toolbar drag">
      {!sidebar && (
        <>
          <span className="traffic" />
          <IconButton label="Show sidebar" keys={mod + "B"} onClick={toggleSidebar}>
            <PanelLeftOpen />
          </IconButton>
        </>
      )}
      <div className="toolbar-group history">
        <IconButton
          label="Back"
          keys={mod + "["}
          disabled={!nav.back}
          onClick={() => action("back")}
        >
          <ArrowLeft />
        </IconButton>
        <IconButton
          label="Forward"
          keys={mod + "]"}
          disabled={!nav.forward}
          onClick={() => action("forward")}
        >
          <ArrowRight />
        </IconButton>
        <IconButton
          label={nav.loading ? "Stop loading" : "Reload"}
          keys={mod + "R"}
          disabled={disabled}
          onClick={() => action(nav.loading ? "stop" : "reload")}
        >
          {nav.loading ? <X /> : <RotateCw />}
        </IconButton>
      </div>
      <form
        className={`address ${disabled ? "disabled" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (current && value.trim()) {
            void run({ type: "navigate", tabId: current.id, url: value }).then((success) => {
              if (success) locationRef.current?.blur();
            });
          }
        }}
      >
        <IconButton label="Server home" disabled={disabled} onClick={() => action("home")}>
          {editing ? <Globe2 /> : url.startsWith("https:") ? <LockKeyhole /> : <House />}
        </IconButton>
        <input
          ref={locationRef}
          disabled={disabled}
          aria-label="Address"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Select a server"
          onFocus={(e) => {
            setValue(url);
            setEditing(true);
            e.currentTarget.select();
          }}
          onClick={(e) => {
            if (!editing) e.currentTarget.select();
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          value={editing ? value : url}
          onChange={(e) => setValue(e.target.value)}
        />
        {editing ? (
          <button
            type="submit"
            className="icon-button"
            title="Go"
            aria-label="Go"
            onMouseDown={(e) => e.preventDefault()}
          >
            <CornerDownLeft />
          </button>
        ) : (
          <IconButton
            label="Copy address"
            disabled={!current?.online}
            onClick={() => {
              action("copy");
              setCopied(true);
              window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setCopied(false), 1300);
            }}
          >
            {copied ? <Check className="success" /> : <Copy />}
          </IconButton>
        )}
      </form>
      <div className="toolbar-group devices" role="group" aria-label="Viewport">
        {(["desktop", "tablet", "phone"] as const).map((key, i) => {
          const Icon = [Monitor, Tablet, Smartphone][i]!;
          const { width, height } = presets[key];
          const label = key === "desktop" ? "Desktop" : key === "tablet" ? "Tablet" : "Phone";
          const title = `${label} · ${width} × ${height}`;
          const selected = current?.viewport === key;
          return (
            <IconButton
              key={key}
              label={title}
              title={selected ? title + " · Click again to fit the window" : title}
              disabled={disabled}
              aria-pressed={selected}
              onClick={() => togglePreset(key)}
            >
              <Icon />
            </IconButton>
          );
        })}
      </div>
      <div className="divider" />
      <button
        className="annotate"
        disabled={disabled || !!nav.error}
        aria-pressed={nav.picking}
        aria-label="Annotate"
        title={`Annotate  ${mod}${shift}C`}
        onClick={annotate}
      >
        <SquareMousePointer size={16} />
        <span>{nav.picking ? "Picking" : "Annotate"}</span>
      </button>
      <IconButton
        label="Feedback"
        className="feedback-toggle"
        keys={mod + shift + "F"}
        onClick={toggleFeedback}
        aria-pressed={feedbackOpen}
      >
        <MessageSquareText />
        {count ? <span className="badge">{count}</span> : null}
      </IconButton>
    </header>
  );
}

function Waiting() {
  const { current, env, state, run, show, go } = useUI();
  const connecting = env
    ? env.status === "connecting"
    : !current && state.environments.some((e) => e.status === "connecting");
  const live = state.tabs.some((t) => t.online);
  const error = state.navigation.error;
  const connected = env
    ? env.status === "connected"
    : state.environments.some((e) => e.status === "connected");
  const inactive = current && connected && current.server.inactive;
  const replacement =
    inactive &&
    current.destination &&
    state.tabs.find(
      (tab) =>
        tab.online &&
        tab.environmentId === current.environmentId &&
        tab.destination?.projectId === current.destination?.projectId,
    );
  const heading = error
    ? "Couldn’t load this page"
    : connecting
      ? "Connecting to T3 Code"
      : current
        ? connected
          ? inactive === "removed"
            ? "Checkout removed"
            : inactive === "settled"
              ? "Thread settled"
              : "Server stopped"
          : "Environment offline"
        : !connected
          ? "Connection unavailable"
          : live
            ? "Select a server"
            : "Listening for dev servers";
  const detail = error
    ? env?.tunnelProblem || error
    : current && connected
      ? inactive === "removed"
        ? `The process on port ${current.server.port} was started in a directory that no longer exists.`
        : inactive === "settled"
          ? "The original thread is settled. Its saved feedback stays with that thread."
          : `Restart the server on port ${current.server.port} to reopen this page. Your address and feedback are saved.`
      : connecting
        ? "Looking for projects, threads and running servers."
        : !connected
          ? (env?.problem ?? "Check the connection to your T3 Code environment.")
          : live
            ? "Pick a server in the sidebar to open it here."
            : "Start a dev server in a T3 Code thread. Its tab will appear here automatically.";
  return (
    <div className="waiting">
      {!current && connected ? (
        <Illustration waiting />
      ) : (
        <div className="large-icon">
          {connecting ? <LoaderCircle className="spin" /> : <Unplug />}
        </div>
      )}
      <h2>{heading}</h2>
      <p>{detail}</p>
      {error && current ? (
        <div className="row">
          {current.url !== current.server.url && (
            <button
              className="secondary"
              onClick={() => void run({ type: "browser", action: "home", tabId: current.id })}
            >
              <House />
              Server home
            </button>
          )}
          <button
            className="secondary"
            onClick={() => void run({ type: "browser", action: "reload", tabId: current.id })}
          >
            <RefreshCw />
            Try again
          </button>
        </div>
      ) : replacement ? (
        <button className="secondary" onClick={() => go(replacement.id)}>
          Open {new URL(replacement.server.url).host}
        </button>
      ) : !connected && !connecting ? (
        <button className="secondary" onClick={() => show("connections")}>
          Manage environments
        </button>
      ) : connecting ? null : current ? (
        <button className="secondary" onClick={() => void run({ type: "pin", tabId: current.id })}>
          {current.pinned ? <PinOff /> : <Pin />}
          {current.pinned ? "Unpin tab" : "Keep tab pinned"}
        </button>
      ) : (
        !live &&
        !connecting && (
          <button className="secondary" onClick={() => show("watch")}>
            <Plus />
            Watch a URL
          </button>
        )
      )}
    </div>
  );
}

// A WebContentsView composites above HTML. Send its exact physical slot to
// the host, or hide it when a modal takes focus. No iframe or page access.
export function Stage({ hidden }: { hidden: boolean }) {
  const { state, current, run } = useUI();
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const mode = current?.viewport ?? "fill";
  const ready = current?.online && !state.navigation.error;
  const size = viewportSize(mode, current?.landscape);
  useLayoutEffect(() => {
    const el = ref.current;
    if (hidden || !el || !ready || !current) {
      window.browser.bounds(null, null);
      return;
    }
    const measure = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const fitted = fitViewport({ x, y, width, height }, size);
      setScale(fitted.scale);
      window.browser.bounds(current.id, fitted.rect);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => {
      resize.disconnect();
      window.browser.bounds(null, null);
    };
  }, [current?.id, ready, mode, current?.landscape, hidden]);
  return (
    <main className={`stage ${size ? "device-stage" : ""}`} ref={ref}>
      {!ready ? (
        <Waiting />
      ) : size && current ? (
        <>
          <div className="device-caption">
            <span>
              {size.width} × {size.height}
            </span>
            <span>{Math.round(100 * scale)}%</span>
            {mode !== "desktop" && (
              <IconButton
                label="Rotate viewport"
                onClick={() =>
                  void run({
                    type: "viewport",
                    viewport: mode,
                    tabId: current.id,
                    landscape: !current.landscape,
                  })
                }
              >
                <RotateCw />
              </IconButton>
            )}
          </div>
          <div
            className="device-shadow"
            style={{
              width: Math.round(size.width * scale),
              height: Math.round(size.height * scale),
              borderRadius: mode === "desktop" ? 0 : undefined,
            }}
          />
        </>
      ) : null}
    </main>
  );
}

export function Status({ notice }: { notice: string }) {
  const { state, current, env, show, run, annotate } = useUI();
  const dest = current?.destination;
  return (
    <div className="status">
      {notice ? (
        <span role="status" className="status-message">
          {notice}
        </span>
      ) : state.navigation.picking ? (
        <>
          <SquareMousePointer size={15} className="accent" />
          <b>Click an element to leave feedback</b>
          <button className="cancel-pick" onClick={annotate}>
            Cancel <kbd>Esc</kbd>
          </button>
        </>
      ) : current && env ? (
        <>
          <EnvironmentIcon local={env.local} size={14} />
          <span className="env-crumb truncate">{env.name}</span>
          <ChevronRight size={12} />
          {dest ? (
            <>
              <span className="truncate project-crumb">{dest.project}</span>
              <ChevronRight size={12} />
              <button
                className="thread-link"
                title="Open thread in T3 Code"
                onClick={() => void run({ type: "thread", target: dest })}
              >
                {isWorking(dest.status) && <Dot status="working" />}
                <span className="truncate">{dest.title}</span>
                <ArrowUpRight size={13} />
              </button>
              {!current.server.threadId && current.online && (
                <button
                  className="subtle-link"
                  title={
                    current.server.checkoutThreadId === dest.threadId
                      ? "Matched by checkout. Choose a different thread."
                      : "Choose another thread"
                  }
                  onClick={() => show("assign")}
                >
                  Change
                </button>
              )}
              {dest.branch && (
                <span className="git">
                  <GitBranch size={13} />
                  <span className="truncate">{dest.branch}</span>
                </span>
              )}
            </>
          ) : (
            <button
              className="subtle-link"
              disabled={!!current.server.threadId}
              onClick={() => show("assign")}
            >
              {current.server.threadId ? "Thread unavailable" : "Choose feedback thread"}
            </button>
          )}
        </>
      ) : (
        <span>Automatic discovery</span>
      )}
      <div className="spacer" />
      {env?.readOnly && <span>Read only</span>}
      {!notice && current && (
        <span
          className="process"
          title={current.server.pid ? `PID ${current.server.pid}` : undefined}
        >
          <Dot status={current.online ? "live" : "offline"} />
          {current.online ? current.server.processName || "Live" : "Offline"}
          {current.server.port && <span className="port">:{current.server.port}</span>}
        </span>
      )}
      {!current && (
        <span>{state.environments.filter((e) => e.status === "connected").length} connected</span>
      )}
      {current && (
        <IconButton
          label="Developer tools"
          keys={window.browser.mac ? "⌥⌘I" : "Ctrl+Shift+I"}
          disabled={!current.online}
          onClick={() => void run({ type: "browser", tabId: current.id, action: "inspect" })}
        >
          <CodeXml />
        </IconButton>
      )}
    </div>
  );
}
