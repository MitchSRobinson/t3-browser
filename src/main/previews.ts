import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { clipboard, Menu, WebContentsView, type BrowserWindow, type WebContents } from "electron";
import {
  viewportSize,
  type Command,
  type Navigation,
  type Rect,
  type Selection,
  type Tab,
} from "../shared";
import { pageUrl, webNavigationAllowed } from "./urls";
import { picked } from "./schema";

interface Page {
  tab: Tab;
  view: WebContentsView;
  error?: string;
  pendingReload: boolean;
  picking: boolean;
  cursorCSS?: string;
  emulation?: string;
}

interface Hooks {
  update(): void;
  notice(message: string): void;
  selected(selection: Selection): void;
  input(event: Electron.Event, input: Electron.Input): void;
}

export class Previews {
  private pages = new Map<string, Page>();
  private histories = new Map<string, { entries: Electron.NavigationEntry[]; index: number }>();
  private current?: Page;
  private area: { id: string; rect: Rect } | null = null;

  constructor(
    private window: BrowserWindow,
    private hooks: Hooks,
  ) {}

  get navigation(): Navigation {
    const page = this.current;
    const wc = page?.view.webContents;
    if (!wc || wc.isDestroyed())
      return { back: false, forward: false, loading: false, picking: false };
    return {
      back: wc.navigationHistory.canGoBack(),
      forward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoadingMainFrame(),
      picking: !!page?.picking,
      error: page?.error,
    };
  }

  activate(tab?: Tab, profile?: Electron.Session) {
    if (this.current && this.current.tab.id !== tab?.id) {
      this.setPicking(this.current, false);
      this.current.view.setVisible(false);
      this.current = undefined;
    }
    if (!tab || !profile) return;
    let page = this.pages.get(tab.id);
    if (page?.view.webContents.isDestroyed()) {
      this.pages.delete(tab.id);
      page = undefined;
    }
    if (!page) {
      page = this.create(tab, profile);
      this.pages.set(tab.id, page);
    } else {
      // Keep an LRU of live WebContents instead of loading every discovered service.
      this.pages.delete(tab.id);
      this.pages.set(tab.id, page);
    }
    this.current = page;
    if (page.pendingReload) {
      page.pendingReload = false;
      page.error = undefined;
      const wc = page.view.webContents;
      const history = this.histories.get(tab.id);
      this.histories.delete(tab.id);
      if (history && history.entries[history.index]?.url === tab.url) {
        void wc.navigationHistory.restore(history).catch(() => {
          if (this.pages.get(tab.id) === page && !wc.getURL()) this.load(page!, tab.url);
        });
      } else this.load(page, tab.url);
    }
    this.place();
    while (this.pages.size > 10) this.suspend(this.pages.keys().next().value!);
  }

  private create(tab: Tab, profile: Electron.Session): Page {
    const view = new WebContentsView({
      webPreferences: {
        session: profile,
        preload: join(__dirname, "picker.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        navigateOnDragDrop: false,
        enableWebSQL: false,
      },
    });
    const wc = view.webContents;
    const page: Page = { tab, view, picking: false, pendingReload: true };
    view.setVisible(false);
    view.setBackgroundColor("#ffffff");
    this.window.contentView.addChildView(view);
    wc.setWindowOpenHandler((details) => {
      if (this.current === page && webNavigationAllowed(details.url) && !details.postBody) {
        setImmediate(() => {
          if (this.current === page) this.load(page, details.url);
        });
      }
      return { action: "deny" };
    });
    wc.on("will-navigate", (event) => {
      if (!webNavigationAllowed(event.url)) event.preventDefault();
    });
    wc.on("will-redirect", (event) => {
      if (event.isMainFrame && !webNavigationAllowed(event.url)) event.preventDefault();
    });
    let httpError: number | undefined;
    wc.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        httpError = undefined;
        this.setPicking(page, false);
        page.error = undefined;
        page.emulation = undefined;
        this.hooks.update();
      }
    });
    const navigated = (url: string) => {
      if (webNavigationAllowed(url)) tab.url = url;
      this.hooks.update();
    };
    wc.on("did-navigate", (_, url, code) => {
      httpError = code >= 400 ? code : undefined;
      navigated(url);
    });
    // Chromium displays a blank document for an empty HTTP error. Preserve
    // real framework error pages, including custom 404s, for debugging.
    wc.on("did-finish-load", () => {
      if (!httpError) return;
      const code = httpError;
      const url = wc.getURL();
      void wc
        .executeJavaScriptInIsolatedWorld(1001, [
          {
            code: "!document.body?.innerText.trim() && !document.body?.querySelector(':not(pre)')",
          },
        ])
        .then((empty) => {
          if (!empty || wc.isDestroyed() || httpError !== code || wc.getURL() !== url) return;
          page.error = `The server returned HTTP ${code} with an empty response.`;
          view.setVisible(false);
          this.hooks.update();
        })
        .catch(() => {
          /* A navigation may have replaced the document. */
        });
    });
    wc.on("did-navigate-in-page", (_, url, main) => {
      if (main) navigated(url);
    });
    wc.on("page-title-updated", (_, title) => {
      if (page.error || wc.getURL().startsWith("chrome-error:")) return;
      tab.title = title.trim().slice(0, 150);
      this.hooks.update();
    });
    wc.on("did-start-loading", () => this.hooks.update());
    wc.on("did-stop-loading", () => this.hooks.update());
    wc.on("dom-ready", () => {
      if (this.current === page) this.place();
    });
    wc.on("did-fail-load", (_, code, description, url, main) => {
      if (!main || code === -3) return;
      if (webNavigationAllowed(url)) tab.url = url;
      page.error = description || "This page couldn’t be loaded.";
      view.setVisible(false);
      this.hooks.update();
    });
    wc.on("render-process-gone", (_, info) => {
      if (!this.pages.has(tab.id)) return;
      page.error = `The page stopped running (${info.reason}).`;
      view.setVisible(false);
      this.hooks.update();
    });
    wc.on("before-input-event", (event, input) => {
      if (this.current === page) this.hooks.input(event, input);
    });
    wc.on("context-menu", (_, params) => {
      if (this.current !== page || page.picking) return;
      const menu = Menu.buildFromTemplate([
        {
          label: "Back",
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack(),
        },
        {
          label: "Forward",
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward(),
        },
        { label: "Reload", click: () => wc.reload() },
        { type: "separator" },
        { role: "cut", enabled: params.editFlags.canCut },
        { role: "copy", enabled: params.editFlags.canCopy },
        { role: "paste", enabled: params.editFlags.canPaste },
        {
          label: "Copy link address",
          visible: !!params.linkURL,
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: "separator" },
        { label: "Inspect element", click: () => wc.inspectElement(params.x, params.y) },
      ]);
      menu.popup({ window: this.window });
    });
    return page;
  }

  private load(page: Page, url: string) {
    if (!webNavigationAllowed(url)) throw new Error("Only web addresses can be opened.");
    page.error = undefined;
    page.tab.url = url;
    void page.view.webContents.loadURL(url).catch(() => {
      // did-fail-load reports network errors. Chromium also rejects loadURL
      // when a redirect or newer navigation supersedes this one.
    });
    this.hooks.update();
  }

  bounds(id: string | null, rect: Rect | null) {
    this.area = id && rect ? { id, rect } : null;
    this.place();
  }

  private place() {
    const page = this.current;
    if (!page || page.view.webContents.isDestroyed()) return;
    if (this.area?.id !== page.tab.id || page.error) {
      page.view.setVisible(false);
      return;
    }
    const rect = this.area.rect;
    const [width, height] = this.window.getContentSize();
    const x = Math.max(0, Math.round(rect.x)),
      y = Math.max(0, Math.round(rect.y));
    const bounds = {
      x,
      y,
      width: Math.min(width! - x, Math.round(rect.width)),
      height: Math.min(height! - y, Math.round(rect.height)),
    };
    if (bounds.width < 2 || bounds.height < 2) {
      page.view.setVisible(false);
      return;
    }
    page.view.setBounds(bounds);
    page.view.setBorderRadius(["phone", "tablet"].includes(page.tab.viewport) ? 10 : 0);
    const wc = page.view.webContents;
    const { viewport, landscape } = page.tab;
    const key = [viewport, landscape, bounds.width, bounds.height].join("-");
    if (page.emulation !== key) {
      const size = viewportSize(viewport, landscape);
      if (!size) {
        if (page.emulation && !page.emulation.startsWith("fill-")) wc.disableDeviceEmulation();
      } else {
        // Set an exact CSS viewport. Chromium's mobile mode can silently
        // substitute its 980px layout viewport on an already loaded page.
        wc.enableDeviceEmulation({
          screenPosition: "desktop",
          screenSize: size,
          viewSize: size,
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 0,
          scale: Math.min(1, bounds.width / size.width, bounds.height / size.height),
        });
      }
      page.emulation = key;
    }
    page.view.setVisible(true);
  }

  action(command: Extract<Command, { type: "browser" | "navigate" | "pick" }>) {
    const page = this.current;
    if (!page || page.tab.id !== command.tabId) throw new Error("Select a running server first.");
    const wc = page.view.webContents;
    if (command.type === "pick") {
      if (command.enabled && (page.error || !webNavigationAllowed(wc.getURL())))
        throw new Error("Wait for the page to load.");
      this.setPicking(page, command.enabled);
      if (command.enabled) wc.focus();
      this.hooks.update();
      return;
    }
    this.setPicking(page, false);
    if (command.type === "navigate") {
      this.load(page, pageUrl(command.url, page.tab.url).href);
      wc.focus();
      return;
    }
    switch (command.action) {
      case "back":
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        break;
      case "forward":
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        break;
      case "home":
        this.load(page, page.tab.server.url);
        break;
      case "stop":
        wc.stop();
        break;
      case "reload":
      case "hardReload":
        if (page.error || wc.isCrashed()) this.load(page, page.tab.url);
        else if (command.action === "hardReload") wc.reloadIgnoringCache();
        else wc.reload();
        break;
      case "inspect":
        wc.isDevToolsOpened() ? wc.closeDevTools() : wc.openDevTools({ mode: "detach" });
        break;
      case "copy":
        clipboard.writeText(page.tab.url);
        this.hooks.notice("Address copied");
        break;
    }
    this.hooks.update();
  }

  private setPicking(page: Page, on: boolean) {
    const wc = page.view.webContents;
    if (page.picking === on || wc.isDestroyed()) return;
    page.picking = on;
    wc.send("pick", on);
    if (on) {
      void wc
        .insertCSS("* { cursor: crosshair !important } iframe { pointer-events:none !important }", {
          cssOrigin: "user",
        })
        .then((key) => {
          if (page.picking) page.cursorCSS = key;
          else if (!wc.isDestroyed()) void wc.removeInsertedCSS(key).catch(() => {});
        })
        .catch(() => {});
    } else if (page.cursorCSS) {
      void wc.removeInsertedCSS(page.cursorCSS).catch(() => {});
      page.cursorCSS = undefined;
    }
  }

  async picked(sender: WebContents, raw: unknown) {
    const page = this.current;
    if (!page?.picking || page.view.webContents !== sender) return;
    this.setPicking(page, false);
    this.hooks.update();
    if (raw === null) return;
    const result = picked.safeParse(raw);
    const url = sender.getURL();
    if (!result.success || result.data.pageUrl !== url.slice(0, 2048)) {
      this.hooks.notice("Couldn’t read that element. Try picking it again.");
      return;
    }
    const selection: Selection = { id: randomUUID(), tabId: page.tab.id, element: result.data };
    try {
      let image = await sender.capturePage();
      const { width, height } = image.getSize();
      if (Math.max(width, height) > 1440)
        image = image.resize(width >= height ? { width: 1440 } : { height: 1440 });
      if (!image.isEmpty())
        selection.screenshot = "data:image/jpeg;base64," + image.toJPEG(82).toString("base64");
    } catch {
      /* An annotation can still be submitted without a screenshot. */
    }
    if (this.current !== page || sender.isDestroyed() || sender.getURL() !== url || page.picking)
      return;
    this.window.webContents.focus();
    this.hooks.selected(selection);
  }

  // Release background JS, HMR connections and service clients as soon as
  // their owner stops. Keep only web history in memory, never form state.
  suspend(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    const wc = page.view.webContents;
    if (!wc.isDestroyed() && !wc.isCrashed()) {
      const history = wc.navigationHistory;
      const index = history.getActiveIndex();
      const start = Math.max(index - 24, 0);
      const entries = history
        .getAllEntries()
        .slice(start, index + 25)
        .map(({ url, title }) => ({ url, title }));
      if (entries.length > 1 && entries.every((entry) => webNavigationAllowed(entry.url))) {
        this.histories.set(id, { entries, index: index - start });
      }
    }
    this.release(id);
  }

  drop(id: string) {
    this.histories.delete(id);
    this.release(id);
  }

  private release(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    this.pages.delete(id);
    if (this.current === page) this.current = undefined;
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(page.view);
    if (!page.view.webContents.isDestroyed())
      page.view.webContents.close({ waitForBeforeUnload: false });
  }

  close() {
    for (const id of this.pages.keys()) this.drop(id);
  }
}
