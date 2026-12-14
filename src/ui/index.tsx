import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  sameTarget,
  type Command,
  type Destination,
  type ShellEvent,
  type Snapshot,
} from "../shared";
import { Context, friendlyError, type Panel, type UI } from "./common";
import { Sidebar } from "./Sidebar";
import { Stage, Status, Toolbar } from "./Browser";
import { Assignment, Feedback, Queue, type Editor } from "./Feedback";
import { Connections, Keys, Pair, Watch, Welcome } from "./Connections";
import "./style.css";

function Dialog({ panel, close }: { panel: Panel; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const Component = {
    connections: Connections,
    pair: Pair,
    watch: Watch,
    keys: Keys,
    queue: Queue,
    assign: Assignment,
  }[panel];
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input[autofocus],input")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={panel}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="modal">
        <Component />
      </div>
    </dialog>
  );
}

const empty: Snapshot = {
  tabs: [],
  environments: [],
  linkedMachines: [],
  batches: [],
  navigation: { loading: false, back: false, forward: false, picking: false },
  localAvailable: false,
  active: null,
};

function showFailure(error: unknown) {
  console.error("Browser interface failed to start", error);
  const startup = document.getElementById("startup")!;
  startup.classList.add("failed");
  startup.querySelector("h2")!.textContent = "Couldn’t open T3 Browser";
  window.browser?.bounds(null, null);
}

function App() {
  const [state, setState] = useState<Snapshot>(empty);
  const [loaded, setLoaded] = useState(false);
  const [sidebar, setSidebar] = useState(() => localStorage.getItem("sidebar") !== "hidden");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [reviewing, setReviewing] = useState<Destination>();
  const [editor, setEditor] = useState<Editor | null>(null);
  const timer = useRef<number>(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const locationRef = useRef<HTMLInputElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const current = state.tabs.find((t) => t.id === state.active);
  const env = state.environments.find((e) => e.id === current?.environmentId);
  const batch = state.batches.find((b) =>
    sameTarget(b.destination, reviewing ?? current?.destination),
  );
  const configured = state.environments.length > 0;
  const saving = useRef(false);

  function notice(text: string) {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(""), 4200);
  }
  async function run(command: Command) {
    try {
      await window.browser.command(command);
      return true;
    } catch (error) {
      notice(friendlyError(error));
      return false;
    }
  }
  function show(next: Panel | null) {
    if (next === "assign" && !allowChange()) return;
    if (next && state.navigation.picking && current)
      void run({ type: "pick", tabId: current.id, enabled: false });
    setPanel(next);
  }
  function cancelEdit() {
    if (editor && !editor.batchId) void run({ type: "cancel-selection", id: editor.selection.id });
    setEditor(null);
  }
  function allowChange() {
    if (!editor) return true;
    if (editor.comment.trim()) {
      notice("Save or cancel this comment first.");
      return false;
    }
    cancelEdit();
    return true;
  }
  function go(id: string) {
    if (!allowChange()) return;
    setReviewing(undefined);
    void run({ type: "activate", tabId: id });
    setPanel(null);
  }
  function review(destination: Destination) {
    setPanel(null);
    if (!allowChange()) return;
    const tab =
      state.tabs.find((t) => t.online && sameTarget(t.destination, destination)) ??
      state.tabs.find((t) => sameTarget(t.destination, destination));
    if (tab) void run({ type: "activate", tabId: tab.id });
    setReviewing(destination);
    setDrawer(true);
  }
  function closeDrawer() {
    if (!allowChange()) return;
    setDrawer(false);
    setReviewing(undefined);
  }
  function toggleFeedback() {
    if (drawer) closeDrawer();
    else if (current) {
      setReviewing(undefined);
      setDrawer(true);
    } else show("queue");
  }
  function toggleSidebar() {
    localStorage.setItem("sidebar", sidebar ? "hidden" : "visible");
    setSidebar(!sidebar);
  }
  function annotate() {
    if (!current?.online) return;
    if (!allowChange()) return;
    if (!current.destination) {
      if (current.server.threadId) notice("The original thread is no longer available.");
      else show("assign");
      return;
    }
    setReviewing(undefined);
    void run({ type: "pick", tabId: current.id, enabled: !state.navigation.picking });
  }
  async function save() {
    if (!editor || !editor.comment.trim() || saving.current) return;
    saving.current = true;
    const common = { comment: editor.comment, screenshot: editor.attach };
    const ok = await run(
      editor.batchId
        ? { type: "edit", batchId: editor.batchId, noteId: editor.selection.id, ...common }
        : { type: "add", selectionId: editor.selection.id, ...common },
    );
    saving.current = false;
    if (ok) setEditor(null);
  }

  const receive = useEffectEvent((event: ShellEvent) => {
    if (event.type === "state") {
      setLoaded(true);
      setState(event.state);
      if (!event.state.environments.length) {
        setDrawer(false);
        setReviewing(undefined);
        setEditor(null);
        if (panel !== "pair") setPanel(null);
      }
      if (
        editor &&
        (editor.batchId
          ? !event.state.batches.some((b) => b.id === editor.batchId)
          : !event.state.tabs.some((t) => t.id === editor.selection.tabId))
      )
        setEditor(null);
      if (reviewing && !event.state.batches.some((b) => sameTarget(b.destination, reviewing))) {
        setReviewing(undefined);
        if (!sameTarget(reviewing, current?.destination)) setDrawer(false);
      }
      return;
    }
    if (event.type === "notice") return notice(event.message);
    if (event.type === "selected") {
      setReviewing(undefined);
      setDrawer(true);
      setEditor({ selection: event.selection, comment: "", attach: false });
      return;
    }
    if (panel || !configured) return;
    switch (event.shortcut) {
      case "location":
        locationRef.current?.focus();
        locationRef.current?.select();
        break;
      case "search":
        if (!sidebar) toggleSidebar();
        requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        });
        break;
      case "settings":
        show("connections");
        break;
      case "feedback":
        toggleFeedback();
        break;
      case "sidebar":
        toggleSidebar();
        break;
      case "pick":
        annotate();
        break;
      case "send":
        if (document.activeElement instanceof HTMLInputElement) return;
        if (editor) void save();
        else sendRef.current?.click();
        break;
      case "cancel":
        if (state.navigation.picking) annotate();
        break;
      case "next":
      case "previous": {
        const tabs = state.tabs.filter((t) => t.online || t.pinned);
        if (!tabs.length) return;
        const index = tabs.findIndex((t) => t.id === current?.id);
        go(tabs[(index + tabs.length + (event.shortcut === "next" ? 1 : -1)) % tabs.length]!.id);
        break;
      }
    }
  });

  useEffect(() => {
    const off = window.browser.listen(receive);
    void window.browser.initial().then((next) => {
      setState(next);
      setLoaded(true);
    }, showFailure);
    return () => {
      off();
      clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (loaded) window.browser.ready();
  }, [loaded]);

  const ui: UI = {
    state,
    current,
    env,
    show,
    run,
    go,
    review,
    annotate,
    feedbackOpen: drawer,
    toggleFeedback,
    sidebar,
    toggleSidebar,
  };
  if (!loaded) return null;
  return (
    <Context.Provider value={ui}>
      <div
        className={`app ${window.browser.mac ? "mac" : ""} ${drawer ? "drawer-open" : ""} ${sidebar ? "" : "compact"}`}
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            !panel &&
            !e.defaultPrevented &&
            drawer &&
            !state.navigation.picking &&
            !(e.target instanceof HTMLInputElement)
          ) {
            if (editor) cancelEdit();
            else closeDrawer();
          }
        }}
      >
        {!configured ? (
          <Welcome />
        ) : (
          <>
            {sidebar && <Sidebar searchRef={searchRef} />}
            <div className="browser">
              <Toolbar locationRef={locationRef} />
              {state.navigation.loading && <div className="load-line" />}
              <div className="workspace">
                <div className="viewport">
                  <Stage hidden={!!panel} />
                  <Status notice={message || state.storageWarning || ""} />
                </div>
                {drawer && (
                  <Feedback
                    {...{ editor, setEditor, cancelEdit, save, close: closeDrawer, batch, sendRef }}
                  />
                )}
              </div>
            </div>
          </>
        )}
        {panel && <Dialog key={panel} panel={panel} close={() => show(null)} />}
      </div>
    </Context.Provider>
  );
}

createRoot(document.getElementById("root")!, { onUncaughtError: showFailure }).render(<App />);
