import { contextBridge, ipcRenderer } from "electron";
import { details, reactSource } from "./element";

let overlay: HTMLDivElement | null = null;
let marker: HTMLDivElement | null = null;
let frame = 0;
let pointer: { x: number; y: number } | null = null;

function hit(x: number, y: number) {
  let el = document.elementFromPoint(x, y);
  for (let i = 0; i < 8 && el?.shadowRoot; i++) {
    const next = el.shadowRoot.elementFromPoint(x, y);
    if (!next || next === el) break;
    el = next;
  }
  return el;
}

function render() {
  if (!overlay || !pointer) return;
  const target = hit(pointer.x, pointer.y);
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const box = overlay.shadowRoot!.querySelector("div")!;
  const tag = overlay.shadowRoot!.querySelector("span")!;
  Object.assign(box.style, {
    left: rect.x + "px",
    top: rect.y + "px",
    width: rect.width + "px",
    height: rect.height + "px",
  });
  tag.textContent =
    target.localName +
    (target.id ? "#" + target.id.slice(0, 24) : "") +
    `   ${Math.round(rect.width)} × ${Math.round(rect.height)}`;
  tag.style.left = Math.max(6, Math.min(rect.x, innerWidth - tag.offsetWidth - 6)) + "px";
  tag.style.top =
    (rect.y > 32 ? rect.y - 30 : Math.max(5, Math.min(rect.bottom + 6, innerHeight - 30))) + "px";
}

function stop() {
  cancelAnimationFrame(frame);
  overlay?.remove();
  overlay = null;
  pointer = null;
}

function start() {
  if (overlay || !document.documentElement) return;
  overlay = document.createElement("div");
  overlay.style.cssText =
    "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
  const shadow = overlay.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    div,span{position:fixed;box-sizing:border-box;pointer-events:none}
    div{border:2px solid #9d78ff;box-shadow:0 0 0 1px #21104055;background:rgba(143,98,255,.13);border-radius:3px}
    span{font:600 12px/1.25 ui-monospace,monospace;white-space:pre;letter-spacing:0;padding:5px 8px;background:#6541c9;color:white;border-radius:5px;box-shadow:0 3px 8px #170b4344}
    span:empty{display:none}
  `);
  shadow.adoptedStyleSheets = [sheet];
  shadow.append(document.createElement("div"), document.createElement("span"));
  document.documentElement.append(overlay);
}

// Keep a thin ring on the captured viewport without covering the selected
// content. Create it after extracting the DOM and remove it on capture ack.
function outline(rect: DOMRect) {
  const node = document.createElement("div");
  node.setAttribute("aria-hidden", "true");
  node.style.cssText = `
    all:initial!important;position:fixed!important;pointer-events:none!important;
    z-index:2147483647!important;left:${rect.left - 2}px!important;top:${rect.top - 2}px!important;
    width:${rect.width + 4}px!important;height:${rect.height + 4}px!important;
    border-radius:5px!important;outline:3px solid #8b55ff!important;
    box-shadow:0 0 0 5px #ffffffb8,0 0 0 6px #26145855!important;
  `;
  document.documentElement.append(node);
  return node;
}

async function report(payload: ReturnType<typeof details> | null) {
  try {
    await ipcRenderer.invoke("picked", payload);
  } finally {
    marker?.remove();
    marker = null;
  }
}

ipcRenderer.on("pick", (_, enabled: boolean) => (enabled ? start() : stop()));

window.addEventListener(
  "pointermove",
  (event) => {
    if (!overlay || !event.isTrusted) return;
    pointer = { x: event.clientX, y: event.clientY };
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  },
  true,
);

window.addEventListener(
  "scroll",
  () => {
    if (overlay) render();
  },
  true,
);

for (const name of [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "dblclick",
  "auxclick",
  "dragstart",
  "contextmenu",
]) {
  window.addEventListener(
    name,
    (event) => {
      if (!overlay && !marker) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (overlay && event.isTrusted && name === "contextmenu") {
        stop();
        void report(null);
      }
    },
    true,
  );
}

window.addEventListener(
  "click",
  (event) => {
    if (!overlay && !marker) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!overlay || !event.isTrusted || event.button !== 0) return;
    const { clientX: x, clientY: y } = event;
    const target = hit(x, y);
    if (!target) return;
    stop();
    try {
      const element = details(target);
      try {
        const result = contextBridge.executeInMainWorld({ func: reactSource, args: [x, y] });
        if (result) {
          element.componentName = result.componentName;
          element.source = result.source;
        }
      } catch {
        /* React development metadata is optional. */
      }
      marker = outline(target.getBoundingClientRect());
      requestAnimationFrame(() => requestAnimationFrame(() => void report(element)));
    } catch {
      void report(null);
    }
  },
  true,
);
