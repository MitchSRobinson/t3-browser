import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Bridge, Command, Destination, Environment, Snapshot, Tab } from "../shared";
import { Cloud, Laptop, LoaderCircle, MousePointer2, X } from "lucide-react";

declare global {
  interface Window {
    browser: Bridge;
  }
}

export const mod = window.browser.mac ? "⌘" : "Ctrl+";
export const shift = window.browser.mac ? "⇧" : "Shift+";

export type Panel = "connections" | "pair" | "watch" | "assign" | "queue" | "keys";

export interface UI {
  state: Snapshot;
  current?: Tab;
  env?: Environment;
  run(command: Command): Promise<boolean>;
  show(panel: Panel | null): void;
  go(id: string): void;
  review(destination: Destination): void;
  annotate(): void;
  feedbackOpen: boolean;
  toggleFeedback(): void;
  sidebar: boolean;
  toggleSidebar(): void;
}

export const Context = createContext<UI | null>(null);
export const useUI = () => useContext(Context)!;

export function IconButton({
  label,
  keys,
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; keys?: string }) {
  return (
    <button
      type="button"
      title={label + (keys ? "  " + keys : "")}
      aria-label={label}
      className={`icon-button ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Brand({ size = 23 }: { size?: number }) {
  return (
    <svg className="brand" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <path
        d="M3 19.8 15.1 26a2 2 0 0 0 1.8 0L29 19.8v4L17 30a2.15 2.15 0 0 1-2 0L3 23.8z"
        fill="#8a72ec"
      />
      <path
        d="M3 13 15.1 19.2a2 2 0 0 0 1.8 0L29 13v4l-12 6.2a2.15 2.15 0 0 1-2 0L3 17z"
        fill="#b5a5ff"
      />
      <path
        d="M3.8 7.45 15 1.65a2.15 2.15 0 0 1 2 0l11.2 5.8c1.12.58 1.12 2.1 0 2.68L17 15.94a2.15 2.15 0 0 1-2 0L3.8 10.13c-1.1-.58-1.1-2.1 0-2.68Z"
        fill="#ded5ff"
      />
    </svg>
  );
}

export function EnvironmentIcon({ local, size = 16 }: { local: boolean; size?: number }) {
  return local ? <Laptop size={size} /> : <Cloud size={size} />;
}

export function Dot({ status }: { status: Environment["status"] | "live" | "working" }) {
  return status === "connecting" ? (
    <LoaderCircle className="spin" size={12} aria-label="Connecting" />
  ) : (
    <span className={`dot ${status}`} title={status} aria-label={status} />
  );
}

export function tagName(tab: Tab) {
  const name = tab.server.processName;
  if (tab.title && !/^https?:\/\//i.test(tab.title) && tab.title !== `localhost:${tab.server.port}`)
    return tab.title;
  if (!name || /^(?:node|bun|deno|npm|pnpm|yarn)$/i.test(name)) return "localhost";
  return name.replace(/\.exe$/i, "");
}

export function Illustration({ waiting = false }: { waiting?: boolean }) {
  return (
    <svg className="illustration" viewBox="0 0 330 166" fill="none" aria-hidden>
      <defs>
        <linearGradient id="pane" x1="0" y1="0" x2="0.9" y2="1">
          <stop stopColor="#39364a" />
          <stop offset="1" stopColor="#1a1b22" />
        </linearGradient>
        <linearGradient id="edge" x1=".1" x2=".7" y2="1">
          <stop stopColor="#aba1e0" />
          <stop offset="1" stopColor="#514967" />
        </linearGradient>
        <linearGradient id="pointer" x2=".8" y2="1">
          <stop stopColor="#f0eaff" />
          <stop offset="1" stopColor="#a486ff" />
        </linearGradient>
        <pattern id="matrix" height="13" width="13" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="6" r="1" fill="#9184c5" opacity=".42" />
        </pattern>
        <radialGradient id="fade">
          <stop stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="soft">
          <ellipse cx="165" cy="82" rx="165" ry="82" fill="url(#fade)" />
        </mask>
      </defs>
      <path mask="url(#soft)" fill="url(#matrix)" d="M0 0h330v166H0z" />
      <g strokeWidth="1.3" strokeLinejoin="round">
        <g transform="rotate(-13 146 88)">
          <rect x="73" y="24" width="127" height="93" rx="11" fill="#23212f" stroke="#574879" />
          <path d="M74 42h123" stroke="#504265" />
        </g>
        <g transform="rotate(10 196 92)">
          <rect x="126" y="24" width="125" height="94" rx="11" fill="#282538" stroke="#6f609a" />
          <path d="M128 43h121" stroke="#564675" />
        </g>
        <rect x="92" y="43" width="146" height="98" rx="12" fill="url(#pane)" stroke="url(#edge)" />
        <path d="M93 63h144M130 64v76" stroke="#625b77" opacity=".72" />
        <g fill="#9790b3">
          <circle cx="105" cy="53" r="2" />
          <circle cx="112" cy="53" r="2" />
          <circle cx="119" cy="53" r="2" />
        </g>
        <rect x="145" y="50" width="63" height="6" rx="3" fill="#9589bb" opacity=".23" />
        <g strokeLinecap="round" strokeWidth="3">
          <path d="M102 76h17m-17 11h11m-11 11h18m-18 11h14" stroke="#78728e" />
          <path d="M102 87h11" stroke="#c2b3f6" />
        </g>
        <rect
          x="145"
          y="77"
          width="77"
          height="47"
          rx="5"
          stroke="#9981ee"
          strokeDasharray="4 3"
          fill="#8b71fa"
          fillOpacity=".09"
        />
        {waiting ? (
          <g transform="translate(183 100)">
            <circle r="4" fill="#82dcbd" />
            <circle r="10" stroke="#82dcbd" opacity=".5" />
            <circle r="16" stroke="#82dcbd" opacity=".25" />
          </g>
        ) : (
          <path
            d="m177 94-7 6 7 6m13-12 7 6-7 6m-9 3 5-18"
            stroke="#c6b6ff"
            strokeWidth="2"
            strokeLinecap="round"
          />
        )}
        <g transform="translate(201,105) rotate(-9)" color="#211a36">
          <MousePointer2
            width="48"
            height="48"
            fill="url(#pointer)"
            stroke="#201b2f"
            strokeWidth="1.4"
          />
        </g>
        <path d="M57 90v12m-6-6h12m205-39v10m-5-5h10" stroke="#9289c7" strokeLinecap="round" />
        <path d="m219 8 2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="#a795fa" />
        <path d="m76 130 1.5 4.5L82 136l-4.5 1.5L76 142l-1.5-4.5L70 136l4.5-1.5z" fill="#7867b1" />
      </g>
    </svg>
  );
}

export function ModalHeader({
  title,
  back,
  children,
}: {
  title: string;
  back?: Panel;
  children?: ReactNode;
}) {
  const { show } = useUI();
  return (
    <div className="modal-header">
      <h2>{title}</h2>
      {children}
      <IconButton label="Close" onClick={() => show(back ?? null)}>
        <X />
      </IconButton>
    </div>
  );
}

export function ErrorBox({ error }: { error?: string }) {
  return error ? (
    <div className="error-box" role="alert">
      {error}
    </div>
  ) : null;
}

export const friendlyError = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong. Try again.";
