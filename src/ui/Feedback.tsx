import { useEffect, useRef, useState, type RefObject } from "react";
import {
  ArrowUpRight,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CodeXml,
  CornerDownLeft,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  SendHorizontal,
  SquareMousePointer,
  Trash2,
  X,
} from "lucide-react";
import {
  isWorking,
  maxComment,
  sameTarget,
  type ReviewBatch as Batch,
  type Destination,
  type ElementDetails,
  type ReviewNote as Note,
  type ReviewSelection as Selection,
} from "../shared";
import { ErrorBox, IconButton, ModalHeader, mod, shift, useUI } from "./common";

function DestinationHeader({ target }: { target: Destination }) {
  const { state, run } = useUI();
  const environment = state.environments.find((e) => e.id === target.environmentId);
  return (
    <div className="destination">
      <div className="truncate">
        {environment?.name} / {target.project}
      </div>
      <button
        className="thread-link"
        title="Open thread in T3 Code"
        onClick={() => void run({ type: "thread", target })}
      >
        <span className="truncate">{target.title}</span>
        <ArrowUpRight size={14} />
      </button>
    </div>
  );
}

function ElementInfo({ element }: { element: ElementDetails }) {
  const [expanded, setExpanded] = useState(false);
  const source = element.source;
  let path = element.pageUrl;
  try {
    const url = new URL(path);
    path = url.host + url.pathname;
  } catch {
    /* Truncated URL */
  }
  return (
    <>
      <button
        className="element-label"
        title="Inspect annotation details"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <CodeXml size={15} />
        <span className="truncate">
          {element.componentName || element.selector || element.tagName}
        </span>
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      <div className="element-path truncate" title={element.pageUrl}>
        {path}
      </div>
      {expanded && (
        <div className="element-info">
          {source?.fileName && (
            <>
              <label>Source</label>
              <code>
                {source.fileName}
                {source.lineNumber ? `:${source.lineNumber}` : ""}
              </code>
            </>
          )}
          <label>Selector</label>
          <code>{element.selector}</code>
          <label>HTML</label>
          <pre>{element.htmlPreview}</pre>
          <label>Computed styles</label>
          <pre>{element.styles}</pre>
          <label>Page</label>
          <code>{element.pageUrl}</code>
        </div>
      )}
    </>
  );
}

export interface Editor {
  selection: Selection;
  comment: string;
  attach: boolean;
  batchId?: string;
}
export interface FeedbackActions {
  sendRef: RefObject<HTMLButtonElement | null>;
  editor: Editor | null;
  setEditor(editor: Editor | null): void;
  cancelEdit(): void;
  save(): Promise<void>;
  close(): void;
  batch?: Batch;
}

function Capture({ id, alt }: { id: string; alt: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.browser.screenshot(id).then((value) => {
      if (current) setUrl(value);
    });
    return () => {
      current = false;
    };
  }, [id]);
  return url ? <img className="capture" alt={alt} src={url} /> : null;
}

function Compose({ editor, setEditor, cancelEdit, save }: FeedbackActions) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [editor?.selection.id]);
  if (!editor) return null;
  const { selection, comment, attach, batchId } = editor;
  return (
    <div className="compose">
      <ElementInfo element={selection.element} />
      <textarea
        aria-label="Element feedback"
        ref={ref}
        rows={4}
        maxLength={maxComment}
        placeholder="What would you like to change?"
        value={comment}
        onChange={(e) => setEditor({ ...editor, comment: e.target.value })}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            !e.metaKey &&
            !e.ctrlKey
          ) {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            cancelEdit();
          }
        }}
      />
      {selection.hasScreenshot && (
        <div className="screenshot">
          <label>
            <input
              type="checkbox"
              checked={attach}
              onChange={(e) => setEditor({ ...editor, attach: e.target.checked })}
            />
            <Camera size={14} />
            Include screenshot
          </label>
          {attach && <Capture key={selection.id} id={selection.id} alt="Captured viewport" />}
        </div>
      )}
      <div className="row end">
        <button className="ghost" onClick={cancelEdit}>
          Cancel
        </button>
        <button className="primary" disabled={!comment.trim()} onClick={() => void save()}>
          {batchId ? "Save changes" : "Add to batch"}
          <CornerDownLeft />
        </button>
      </div>
    </div>
  );
}

function QueuedNote({
  note,
  batch,
  index,
  actions,
}: {
  note: Note;
  batch: Batch;
  index: number;
  actions: FeedbackActions;
}) {
  const { run } = useUI();
  const [showCapture, setShowCapture] = useState(false);
  if (actions.editor?.selection.id === note.id) return <Compose {...actions} />;
  return (
    <article className="queued-note">
      <div className="note-actions">
        <span className="note-number">{String(index + 1).padStart(2, "0")}</span>
        <div className="spacer" />
        <IconButton
          label="Edit feedback"
          disabled={!!actions.editor || batch.sending}
          onClick={() => {
            setShowCapture(false);
            actions.setEditor({
              selection: note,
              comment: note.comment,
              attach: note.hasScreenshot,
              batchId: batch.id,
            });
          }}
        >
          <Pencil />
        </IconButton>
        <IconButton
          label="Remove feedback"
          disabled={batch.sending}
          onClick={() => void run({ type: "remove", batchId: batch.id, noteId: note.id })}
        >
          <Trash2 />
        </IconButton>
      </div>
      <ElementInfo element={note.element} />
      <p>{note.comment}</p>
      {note.hasScreenshot && (
        <details onToggle={(e) => setShowCapture(e.currentTarget.open)}>
          <summary>
            <Camera size={14} />
            Screenshot
          </summary>
          {showCapture && <Capture id={note.id} alt="Queued screenshot" />}
        </details>
      )}
    </article>
  );
}

export function Feedback(actions: FeedbackActions) {
  const { current, show, run, annotate, state } = useUI();
  const { editor, close, batch } = actions;
  const dest = batch?.destination ?? current?.destination;
  const other = !!batch && !sameTarget(batch.destination, current?.destination);
  const [clear, setClear] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setClear(false);
  }, [batch?.id]);
  useEffect(() => {
    if (editor && !editor.batchId) scroll.current?.scrollTo(0, 0);
  }, [editor?.selection.id]);
  return (
    <aside className="drawer" aria-label="Feedback drawer">
      <div className="drawer-head">
        <h2>Feedback</h2>
        {!!batch && <span className="badge">{batch.notes.length}</span>}
        <div className="spacer" />
        <IconButton label="Close feedback" onClick={close}>
          <X />
        </IconButton>
      </div>
      {dest && <DestinationHeader target={dest} />}
      <div className="drawer-scroll" ref={scroll}>
        {editor && !editor.batchId && <Compose {...actions} />}
        {!editor && !batch && (
          <div className="drawer-empty">
            <SquareMousePointer size={28} />
            <h3>{dest ? "No feedback yet" : "Choose a thread"}</h3>
            <p>
              {dest
                ? "Pick elements across pages and send all your notes in one message."
                : "Link this server to a T3 thread to start annotating."}
            </p>
            {dest ? (
              <button
                className="secondary"
                disabled={!current?.online || !!state.navigation.error || state.navigation.picking}
                onClick={annotate}
              >
                Pick element{" "}
                <kbd>
                  {mod}
                  {shift}C
                </kbd>
              </button>
            ) : (
              <button
                className="secondary"
                disabled={!current || !!current.server.threadId}
                onClick={() => show("assign")}
              >
                Choose thread
              </button>
            )}
          </div>
        )}
        {batch?.notes.map((note, index) => (
          <QueuedNote key={note.id} {...{ note, batch, index, actions }} />
        ))}
        {batch && !other && !editor && current?.online && !state.navigation.error && (
          <button className="pick-another" disabled={state.navigation.picking} onClick={annotate}>
            <SquareMousePointer size={15} />
            {state.navigation.picking ? "Select an element…" : "Pick another element"}
          </button>
        )}
      </div>
      {batch && (
        <footer className="drawer-foot">
          <ErrorBox
            error={
              batch.problem ||
              (batch.unavailable
                ? "The original environment or thread is unavailable for sending. Your notes are saved."
                : undefined)
            }
          />
          {clear ? (
            <>
              <p>Delete all feedback for this thread?</p>
              <div className="row end">
                <button className="ghost" onClick={() => setClear(false)}>
                  Cancel
                </button>
                <button
                  className="danger"
                  onClick={() => void run({ type: "clear", batchId: batch.id })}
                >
                  Delete all
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="row">
                <button
                  className="ghost"
                  disabled={batch.sending || !!editor}
                  onClick={() => setClear(true)}
                >
                  Clear
                </button>
                <div className="spacer" />
                <button
                  ref={actions.sendRef}
                  className="primary send"
                  title={"Send batch  " + mod + "↵"}
                  disabled={!!editor || batch.sending || batch.unavailable}
                  onClick={() => void run({ type: "send", batchId: batch.id })}
                >
                  {batch.sending ? <LoaderCircle className="spin" /> : <SendHorizontal />}
                  {batch.sending
                    ? "Sending…"
                    : isWorking(batch.destination.status)
                      ? "Queue all"
                      : "Send all"}
                  <kbd aria-hidden>{mod}↵</kbd>
                </button>
              </div>
              <small>
                {isWorking(batch.destination.status)
                  ? "Queues one message after the active turn."
                  : "Sends one message to the thread above."}
              </small>
            </>
          )}
        </footer>
      )}
    </aside>
  );
}

export function Queue() {
  const { state, review } = useUI();
  return (
    <>
      <ModalHeader title="All feedback" />
      {!state.batches.length ? (
        <div className="drawer-empty">
          <MessageSquareText size={28} />
          <h3>No unsent feedback</h3>
          <p>Use Annotate on a running server to collect feedback for its thread.</p>
        </div>
      ) : (
        <div className="modal-body">
          {state.batches.map((batch) => (
            <button key={batch.id} className="target-row" onClick={() => review(batch.destination)}>
              <span className="truncate">
                <small>
                  {state.environments.find((e) => e.id === batch.destination.environmentId)?.name} /{" "}
                  {batch.destination.project}
                </small>
                <b className="truncate">{batch.destination.title}</b>
              </span>
              <span className="badge">{batch.notes.length}</span>
              {batch.unavailable && <small>Offline</small>}
              {batch.sending ? (
                <LoaderCircle className="spin" size={15} />
              ) : (
                <ChevronRight size={15} />
              )}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function Assignment() {
  const { current, run, show } = useUI();
  const [text, setText] = useState("");
  const [results, setResults] = useState<Destination[]>([]);
  useEffect(() => {
    if (!current) return;
    let active = true;
    void window.browser.searchThreads(current.environmentId, text).then((rows) => {
      if (active) setResults(rows);
    });
    return () => {
      active = false;
    };
  }, [current?.environmentId, text]);
  const choose = async (id: string | null) => {
    if (current && (await run({ type: "assign", tabId: current.id, threadId: id }))) show(null);
  };
  return (
    <>
      <ModalHeader title="Feedback destination" />
      <div className="modal-body">
        <p>
          Choose a thread for {current?.server.url}. This applies to the current server session.
        </p>
        <input
          className="field"
          autoFocus
          value={text}
          placeholder="Search by project, thread or branch"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="results">
          {current?.destination && (
            <button className="target-row" onClick={() => void choose(null)}>
              Unassign thread
            </button>
          )}
          {!results.length && <p>No matching threads in this environment.</p>}
          {results.map((dest) => (
            <button
              className="target-row"
              key={dest.threadId}
              onClick={() => void choose(dest.threadId)}
            >
              <span className="truncate">
                <small>
                  {dest.project}
                  {dest.branch && " / " + dest.branch}
                </small>
                <b className="truncate">{dest.title}</b>
              </span>
              {sameTarget(current?.destination, dest) ? (
                <Check size={16} />
              ) : (
                <ChevronRight size={16} />
              )}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
