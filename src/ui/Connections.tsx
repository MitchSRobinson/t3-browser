import { useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  Cloud,
  Laptop,
  Link2,
  LoaderCircle,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import type { Command, Environment } from "../shared";
import {
  Brand,
  Dot,
  EnvironmentIcon,
  ErrorBox,
  friendlyError,
  IconButton,
  Illustration,
  ModalHeader,
  mod,
  shift,
  useUI,
} from "./common";

function useConnect() {
  const { show } = useUI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return {
    busy,
    error,
    connect: async (command: Command) => {
      if (busy) return;
      setBusy(true);
      setError(undefined);
      try {
        await window.browser.command(command);
        show(null);
      } catch (err) {
        setError(friendlyError(err));
      } finally {
        setBusy(false);
      }
    },
  };
}

export function Welcome() {
  const { state, show } = useUI();
  const { busy, error, connect } = useConnect();
  return (
    <div className="welcome">
      <div className="drag welcome-bar">
        <span className="traffic" />
        <Brand size={20} />
        <b>T3 Browser</b>
      </div>
      <div className="welcome-main">
        <Illustration />
        <h1>Connect to T3 Code</h1>
        <p>
          See your dev servers grouped by project and thread, then send feedback straight from the
          page.
        </p>
        <div className="start-choices">
          <button
            className="choice"
            disabled={busy}
            onClick={() => void connect({ type: "local" })}
          >
            <span className="choice-icon">
              <Laptop size={21} />
            </span>
            <span>
              <b>{window.browser.mac ? "This Mac" : "This computer"}</b>
              <small>
                {busy
                  ? "Creating a scoped session…"
                  : state.localAvailable
                    ? "Local T3 Code detected"
                    : "Open T3 Code to connect"}
              </small>
            </span>
            <span className="connect-action">
              {busy ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <>
                  Connect
                  <ArrowRight size={14} />
                </>
              )}
            </span>
          </button>
          <button className="choice" disabled={busy} onClick={() => show("pair")}>
            <span className="choice-icon">
              <Cloud size={21} />
            </span>
            <span>
              <b>Remote environment</b>
              <small>Pair with a link or code</small>
            </span>
            <ChevronRight size={17} />
          </button>
        </div>
        <ErrorBox error={error} />
        <div className="welcome-caption">Local access allows discovery and sending feedback.</div>
      </div>
    </div>
  );
}

export function Pair() {
  const { state } = useUI();
  const { busy, error, connect } = useConnect();
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const link = /[?#&]token=|^t3code(-[a-z]+)?:/i.test(address.trim());
  return (
    <>
      <ModalHeader
        title="Pair an environment"
        back={state.environments.length ? "connections" : undefined}
      />
      <form
        className="modal-body"
        onSubmit={(e) => {
          e.preventDefault();
          void connect({ type: "pair", address, code: link ? "" : code, name });
        }}
      >
        <p>
          In T3 Code, open <b>Sharing &amp; access</b> on the other machine. Copy a pairing link or
          use its HTTPS address and one-time code.
        </p>
        <label>
          Pairing link or server address
          <input
            autoFocus
            className="field"
            required
            placeholder="https://machine.tailnet.ts.net"
            type={link ? "password" : "text"}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        {link ? (
          <span className="valid">
            <Check size={14} />
            Pairing token included
          </span>
        ) : (
          <label>
            Pairing code
            <input
              className="field"
              type="password"
              value={code}
              required
              autoComplete="one-time-code"
              placeholder="One-time code"
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        <label>
          Display name <span className="muted">· optional</span>
          <input
            className="field"
            maxLength={64}
            value={name}
            placeholder="Use the machine name"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="hint">
          T3 Browser requests read and send access to threads. T3’s remote preview tunnel also
          requires <code>terminal:operate</code>. Only pair machines you trust.
        </div>
        <ErrorBox error={error} />
        <div className="row end">
          <button className="primary" disabled={busy || !address.trim() || (!link && !code.trim())}>
            {busy ? <LoaderCircle className="spin" /> : <Link2 />}
            {busy ? "Pairing…" : "Pair environment"}
          </button>
        </div>
      </form>
    </>
  );
}

function Machine({ env }: { env: Environment }) {
  const { state, show, run } = useUI();
  const [confirm, setConfirm] = useState(false);
  const drafts = state.batches.filter((b) => b.destination.environmentId === env.id);
  const repairing = env.status === "unauthorized" && !env.local;
  return (
    <div className="connection">
      <div className="row">
        <EnvironmentIcon local={env.local} size={18} />
        <div className="connection-name">
          <div className="row">
            <b className="truncate">{env.name}</b>
            <Dot status={env.status} />
          </div>
          <small className="truncate">
            {env.origin}
            {env.version ? ` · v${env.version}` : ""}
          </small>
        </div>
        {repairing ? (
          <button className="secondary" onClick={() => show("pair")}>
            Pair again
          </button>
        ) : (
          <IconButton
            label="Reconnect"
            disabled={env.status === "connecting"}
            onClick={() => void run({ type: "reconnect", environmentId: env.id })}
          >
            <RefreshCw />
          </IconButton>
        )}
        <IconButton
          label="Forget environment"
          disabled={drafts.some((b) => b.sending)}
          onClick={() => setConfirm(true)}
        >
          <Trash2 />
        </IconButton>
      </div>
      {env.temporary && (
        <div className="hint">Keychain unavailable. Sign in again after you quit.</div>
      )}
      {env.readOnly && (
        <div className="hint">Read only. Pair with orchestration:operate to send feedback.</div>
      )}
      <ErrorBox error={env.problem || env.tunnelProblem} />
      <ErrorBox error={env.discoveryProblem} />
      {env.watched.map((url) => (
        <div className="watch-entry" key={url}>
          <span className="truncate">{url}</span>
          <IconButton
            label="Stop watching URL"
            onClick={() => void run({ type: "unwatch", environmentId: env.id, url })}
          >
            <X />
          </IconButton>
        </div>
      ))}
      {confirm && (
        <div className="confirm">
          <p>
            Forget {env.name}? This removes its saved connection, tabs, site data
            {drafts.length ? ", and unsent feedback" : ""} from T3 Browser. You can revoke the
            session in T3 Code.
          </p>
          <div className="row end">
            <button className="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              className="danger"
              onClick={() => void run({ type: "forget", environmentId: env.id })}
            >
              Forget environment
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Connections() {
  const { state, show, run } = useUI();
  const { busy, error, connect } = useConnect();
  const [refreshing, setRefreshing] = useState(false);
  const primary = state.environments.find((env) => env.local);
  return (
    <>
      <ModalHeader title="Environments" />
      <div className="modal-body">
        {state.environments.map((env) => (
          <Machine key={env.id} env={env} />
        ))}
        {state.linkedMachines.length > 0 && (
          <>
            <div>
              <h3>Linked through {primary?.name}</h3>
              <p className="linked-description">
                Connect to browse servers and send feedback. T3 can authorize previews through a
                full-access link.
              </p>
            </div>
            {state.linkedMachines.map((machine) => (
              <div className="connection" key={machine.id}>
                <div className="row">
                  <EnvironmentIcon local={false} size={18} />
                  <div className="connection-name">
                    <b className="truncate" title={machine.name}>
                      {machine.name}
                    </b>
                  </div>
                  <button
                    className="secondary"
                    disabled={machine.connecting || primary?.status !== "connected"}
                    onClick={() => void run({ type: "connect-linked", environmentId: machine.id })}
                  >
                    {machine.connecting ? <LoaderCircle className="spin" /> : <Link2 />}
                    {machine.connecting ? "Connecting…" : machine.problem ? "Retry" : "Connect"}
                  </button>
                </div>
                <ErrorBox error={machine.problem} />
              </div>
            ))}
          </>
        )}
        <ErrorBox error={error} />
        {!state.environments.some((e) => e.local) && (
          <button
            className="secondary"
            disabled={busy}
            onClick={() => void connect({ type: "local" })}
          >
            <Laptop />
            {busy ? "Connecting…" : "Connect this computer"}
          </button>
        )}
        <div className="row end">
          {primary && (
            <>
              <IconButton
                label="Refresh linked machines"
                disabled={refreshing || primary.status !== "connected"}
                onClick={async () => {
                  setRefreshing(true);
                  try {
                    await run({ type: "refresh-machines" });
                  } finally {
                    setRefreshing(false);
                  }
                }}
              >
                <RefreshCw className={refreshing ? "spin" : ""} />
              </IconButton>
              <div className="spacer" />
            </>
          )}
          <button className="secondary" onClick={() => show("watch")}>
            <Plus />
            Watch URL
          </button>
          <button className="primary" onClick={() => show("pair")}>
            <Cloud />
            Pair remote
          </button>
        </div>
      </div>
    </>
  );
}

export function Watch() {
  const { state, env } = useUI();
  const [environmentId, setId] = useState(env?.id ?? state.environments[0]?.id ?? "");
  const [url, setUrl] = useState("");
  const { busy, error, connect } = useConnect();
  return (
    <>
      <ModalHeader title="Watch a server" />
      <form
        className="modal-body"
        onSubmit={(e) => {
          e.preventDefault();
          void connect({ type: "watch", environmentId, url });
        }}
      >
        <p>
          For servers started outside T3 Code, add a localhost address to discovery. It will appear
          when the server responds.
        </p>
        <label>
          Environment
          <select className="field" value={environmentId} onChange={(e) => setId(e.target.value)}>
            {state.environments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Server address
          <input
            className="field"
            required
            autoFocus
            placeholder="localhost:5173"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            spellCheck={false}
          />
        </label>
        <ErrorBox error={error} />
        <div className="row end">
          <button className="primary" disabled={busy || !url.trim()}>
            <Plus />
            Watch server
          </button>
        </div>
      </form>
    </>
  );
}

export function Keys() {
  return (
    <>
      <ModalHeader title="Keyboard shortcuts" />
      <div className="modal-body keys">
        {[
          ["Find a server", mod + "K"],
          ["Focus address", mod + "L"],
          ["Toggle sidebar", mod + "B"],
          ["Next / previous tab", "Ctrl+Tab / Ctrl+" + shift + "Tab"],
          ["Go back / forward", mod + "[ / " + mod + "]"],
          ["Reload", mod + "R"],
          ["Hard reload", mod + shift + "R"],
          ["Pick an element", mod + shift + "C"],
          ["Toggle feedback", mod + shift + "F"],
          ["Add to batch", "Enter"],
          ["New line", shift + "Enter"],
          ["Send reviewed batch", mod + "Enter"],
          ["Cancel", "Esc"],
          ["Environments", mod + ","],
          ["Developer tools", window.browser.mac ? "⌥⌘I" : "Ctrl+Shift+I"],
        ].map(([name, key]) => (
          <div key={name}>
            {name}
            <kbd>{key}</kbd>
          </div>
        ))}
      </div>
    </>
  );
}
