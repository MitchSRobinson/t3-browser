import type { ElementDetails } from "../shared";

const styleNames = [
  "display",
  "position",
  "box-sizing",
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "padding",
  "margin",
  "gap",
  "grid-template-columns",
  "flex-direction",
  "flex",
  "justify-content",
  "align-items",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-decoration",
  "color",
  "background-color",
  "border",
  "border-radius",
  "box-shadow",
  "opacity",
  "overflow",
  "z-index",
];

export function selectorFor(el: Element) {
  const root = el.getRootNode() as Document | ShadowRoot;
  const parts: string[] = [];
  let cursor: Element | null = el;
  while (cursor && parts.length < 7) {
    let part = cursor.localName;
    if (cursor.id) {
      const id = "#" + CSS.escape(cursor.id);
      if (root.querySelectorAll(id).length === 1) {
        parts.unshift(id);
        break;
      }
    }
    const testId = cursor.getAttribute("data-testid") || cursor.getAttribute("data-test");
    if (testId)
      part += `[${cursor.hasAttribute("data-testid") ? "data-testid" : "data-test"}="${CSS.escape(testId)}"]`;
    else {
      const classes = [...cursor.classList]
        .filter((s) => s.length < 52 && !/\d{4}/.test(s))
        .slice(0, 2);
      part += classes.map((s) => "." + CSS.escape(s)).join("");
    }
    const parent: Element | null = cursor.parentElement;
    if (parent && parent.querySelectorAll(`:scope > ${part}`).length > 1) {
      const siblings = [...parent.children].filter((s) => s.localName === cursor?.localName);
      part += `:nth-of-type(${siblings.indexOf(cursor) + 1})`;
    }
    parts.unshift(part);
    if (root.querySelectorAll(parts.join(" > ")).length === 1) break;
    cursor = parent;
  }
  return parts.join(" > ").slice(0, 2048);
}

function preview(element: Element) {
  // Copy a bounded portion of the DOM, omitting form values and executable
  // content. Avoid invoking custom elements in the inspected page.
  const doc = document.implementation.createHTMLDocument("");
  let remaining = 120;
  function copy(el: Element, depth: number): Element {
    const target = doc.createElement(el.localName);
    for (const attr of [...el.attributes].slice(0, 30)) {
      if (
        /^(value|checked|selected|nonce|srcdoc|on.*)$|token|secret|password|authorization|api-key/i.test(
          attr.name,
        )
      )
        continue;
      if (/^data:|^javascript:/i.test(attr.value)) continue;
      try {
        target.setAttribute(attr.name, attr.value.slice(0, 300));
      } catch {
        /* Invalid HTML attribute. */
      }
    }
    if (
      depth > 8 ||
      el.matches("script,style,noscript,textarea,select,template,[contenteditable],[data-private]")
    )
      return target;
    for (const child of el.childNodes) {
      if (--remaining < 0) break;
      if (child.nodeType === Node.TEXT_NODE)
        target.append((child.textContent || "").slice(0, 1000));
      if (child instanceof Element && !child.matches("script,style,noscript"))
        target.append(copy(child, depth + 1));
    }
    return target;
  }
  return copy(element, 0).outerHTML.slice(0, 8000);
}

// Serialized by contextBridge for execution in the page world. No native
// functions, IPC objects, secrets or application state cross into this function.
export function reactSource(x: number, y: number) {
  type Component = { displayName?: string; name?: string; render?: Component; type?: Component };
  type Fiber = {
    type?: Component | string;
    _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number };
    _debugStack?: { stack?: string };
    _debugOwner?: Fiber;
    return?: Fiber;
  };
  let el = document.elementFromPoint(x, y);
  for (let i = 0; i < 8 && el?.shadowRoot; i++) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return null;
  const key = Object.keys(el).find(
    (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
  );
  let fiber: Fiber | undefined = key ? (el as unknown as Record<string, Fiber>)[key] : undefined;
  let componentName: string | null = null;
  let source: ElementDetails["source"] = null;
  for (let i = 0; fiber && i < 40; i++) {
    const t = fiber.type;
    if (!componentName && t && typeof t !== "string") {
      const name =
        t.displayName || t.name || t.render?.displayName || t.render?.name || t.type?.name;
      if (typeof name === "string" && name.length > 1) componentName = name.slice(0, 2048);
    }
    const loc = fiber._debugSource;
    if (!source && typeof loc?.fileName === "string") {
      source = {
        fileName: loc.fileName.slice(0, 2048),
        functionName: null,
        lineNumber: loc.lineNumber ?? null,
        columnNumber: loc.columnNumber ?? null,
      };
    }
    if (!source && typeof fiber._debugStack?.stack === "string") {
      for (const line of fiber._debugStack.stack.split("\n").slice(1, 12)) {
        if (/node_modules|react-dom|react-jsx|<anonymous>/.test(line)) continue;
        const match = /(?:\(|\s)((?:[a-z]+:\/{1,3}|\/)[^()]+?):(\d+):(\d+)\)?$/i.exec(line);
        if (match) {
          source = {
            fileName: match[1]!.slice(0, 2048),
            lineNumber: Number(match[2]),
            columnNumber: Number(match[3]),
            functionName: null,
          };
          break;
        }
      }
    }
    if (source && componentName) break;
    fiber = fiber._debugOwner || fiber.return;
  }
  if (source) source.functionName = componentName;
  return { componentName, source };
}

export function details(el: Element): ElementDetails {
  const computed = getComputedStyle(el);
  let selector = el.localName;
  try {
    selector = selectorFor(el);
  } catch {
    /* A malformed attribute should not block a pick. */
  }
  return {
    pageUrl: location.href.slice(0, 2048),
    pageTitle: document.title.slice(0, 2048) || null,
    tagName: el.localName.slice(0, 255),
    selector,
    htmlPreview: preview(el),
    styles: styleNames
      .map((name) => `${name}: ${computed.getPropertyValue(name)};`)
      .join("\n")
      .slice(0, 8000),
    componentName: null,
    source: null,
  };
}
