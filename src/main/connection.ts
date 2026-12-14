import { createHash } from "node:crypto";
import { session } from "electron";
import type { Environment, LinkedMachine, Server } from "../shared";
import { AuthError, describe, localOrigin, localToken, permissions } from "./t3/auth";
import { Directory, parseServers } from "./t3/discovery";
import {
  checkoutMatches,
  configuredUrls,
  localListeners,
  resolveServers,
  type LocalListener,
} from "./t3/local";
import { Rpc } from "./t3/rpc";
import { linkedMachines } from "./t3/peers";
import { proxyConfig, Tunnel } from "./t3/tunnel";
import type { SavedEnvironment } from "./storage";
import { protect, unlock } from "./credentials";
import { isLoopback, pageUrl } from "./urls";

export interface Observer {
  update(connection: Connection, servers?: Server[]): void;
  activity(connection: Connection): void;
}

function allow(permission: string, origin: string) {
  if (permission === "clipboard-sanitized-write") return true;
  if (!["local-network", "local-network-access", "loopback-network"].includes(permission))
    return false;
  try {
    return isLoopback(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function profileFor(id: string) {
  const partition = `persist:t3-browser-${createHash("sha256").update(id).digest("hex")}`;
  const profile = session.fromPartition(partition);
  profile.setPermissionCheckHandler((_, permission, origin) => allow(permission, origin));
  profile.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allow(permission, contents.getURL())),
  );
  profile.webRequest.onBeforeRequest(
    {
      urls: ["http", "https", "ws", "wss"].flatMap((scheme) => [
        `${scheme}://0.0.0.0/*`,
        `${scheme}://[::]/*`,
      ]),
    },
    (details, cb) => {
      const url = new URL(details.url);
      if (url.protocol.startsWith("ws")) return cb({ cancel: true });
      url.hostname = "localhost";
      cb({ redirectURL: url.href });
    },
  );
  return profile;
}

export class Connection {
  readonly info: Environment;
  machines: LinkedMachine[] = [];
  private session?: Electron.Session;
  directory: Directory;
  rpc?: Rpc;
  private retry?: NodeJS.Timeout;
  private startup?: NodeJS.Timeout;
  private tunnel?: Tunnel;
  private retryCount = 0;
  private run = 0;
  private token?: string;
  private stopDiscovery?: () => void;
  private servers?: Server[];
  private localTimer?: NodeJS.Timeout;
  private metadataTimer?: NodeJS.Timeout;
  private refreshing?: number;
  private supportsLinks = false;
  private listeners?: LocalListener[];
  private subscriptionKey?: string;
  private displayedKey?: string;

  constructor(
    readonly saved: SavedEnvironment,
    private observer: Observer,
    freshToken?: string,
  ) {
    this.token = freshToken;
    const { id, name, origin, local, watched } = saved;
    this.info = {
      id,
      name,
      origin,
      local,
      watched: watched ?? [],
      status: "connecting",
      temporary: !saved.secret,
    };
    this.directory = new Directory(id);
  }

  get profile() {
    return (this.session ??= profileFor(this.info.id));
  }

  async start(renew = false) {
    this.stop();
    const generation = this.run;
    this.info.status = "connecting";
    this.info.problem = undefined;
    this.info.tunnelProblem = undefined;
    this.observer.update(this);
    try {
      const origin = this.info.local ? await localOrigin() : this.info.origin;
      const meta = await describe(origin);
      if (generation !== this.run) return;
      if (meta.environmentId !== this.info.id)
        throw new AuthError("The server identity changed. Add it as a new environment.");
      const previousName = this.info.name;
      this.describeMachine(meta);
      if (this.info.name !== previousName) this.observer.update(this);
      if (this.info.local && renew) {
        const token = await localToken();
        if (generation !== this.run) return;
        const secret = await protect(token);
        if (generation !== this.run) return;
        this.token = token;
        this.saved.secret = secret;
        this.info.temporary = !secret;
      } else if (!this.token && this.saved.secret) {
        const token = await unlock(this.saved.secret);
        if (generation !== this.run) return;
        this.token = token;
      }
      if (!this.token)
        throw new AuthError(
          this.info.local
            ? "Connect again to create a local session."
            : "Pair again to refresh this session.",
        );
      const { readOnly } = await permissions(origin, this.token, this.info.local);
      if (generation !== this.run) return;
      this.info.origin = this.saved.origin = origin;
      this.info.readOnly = readOnly;
      const endpoint = { origin, token: this.token };
      if (!this.info.local) {
        const tunnel = (this.tunnel = new Tunnel(endpoint, (problem) => {
          if (generation !== this.run || this.info.tunnelProblem === problem) return;
          this.info.tunnelProblem = problem;
          this.observer.update(this);
        }));
        const port = await tunnel.listen();
        if (generation !== this.run) {
          tunnel.close();
          return;
        }
        await this.profile.setProxy(proxyConfig(port));
      } else {
        await this.profile.setProxy({ mode: "direct" });
      }
      if (generation !== this.run) return;
      await this.profile.closeAllConnections();
      if (generation !== this.run) return;
      this.directory = new Directory(this.info.id);
      this.startup = setTimeout(
        () => this.failed(new Error("T3 Code took too long to return the first snapshots.")),
        35_000,
      );
      const rpc: Rpc = (this.rpc = new Rpc(
        endpoint,
        () => {
          this.observer.activity(this);
          // Link discovery reads names only, on the primary session. Do not
          // traverse peers' links or block normal server discovery on it.
          void this.refreshMachines(false);
          rpc.subscribe(
            "orchestration.subscribeShell",
            { requestCompletionMarker: true, acceptShellDeltas: true },
            (item) => {
              if (this.directory.apply(item)) this.refresh();
            },
          );
          if (this.info.local) void this.pollLocal(generation);
          else this.listeners = [];
        },
        (error) => this.failed(error),
      ));
    } catch (error) {
      if (generation === this.run) this.failed(error);
    }
  }

  private describeMachine(meta: Awaited<ReturnType<typeof describe>>) {
    const { local } = this.info;
    const name = (!local && this.saved.customName) || meta.label.trim() || this.info.name;
    this.info.name = this.saved.name = name;
    this.info.version = meta.serverVersion;
    this.supportsLinks = local && meta.capabilities?.peerLinks === true;
  }

  async refreshMachines(refreshName = true) {
    const rpc = this.rpc;
    const generation = this.run;
    if (!rpc || this.refreshing === generation) return;
    this.refreshing = generation;
    clearTimeout(this.metadataTimer);
    const snapshot = () =>
      JSON.stringify([
        this.info.name,
        this.info.version,
        this.info.discoveryProblem,
        this.machines,
      ]);
    const before = snapshot();
    try {
      if (refreshName) {
        const meta = await describe(this.info.origin);
        if (generation !== this.run) return;
        if (meta.environmentId !== this.info.id) {
          this.failed(new AuthError("The server identity changed. Reconnect this environment."));
          return;
        }
        this.describeMachine(meta);
      }
      if (this.supportsLinks) {
        const result = await rpc.call("peerLinks.names", {});
        if (generation !== this.run) return;
        this.machines = linkedMachines(result, this.info.id);
      } else this.machines = [];
      this.info.discoveryProblem = undefined;
    } catch {
      // A temporary failure must not remove a previously seen machine or
      // disconnect an otherwise healthy preview.
      if (generation === this.run && this.info.local)
        this.info.discoveryProblem = "Couldn’t refresh linked machines. Try refreshing again.";
    } finally {
      if (generation === this.run) {
        this.refreshing = undefined;
        this.metadataTimer = setTimeout(() => void this.refreshMachines(), 60_000);
        if (before !== snapshot()) this.observer.update(this);
      }
    }
  }

  private async pollLocal(generation: number) {
    // Local metadata is supplemental. If lsof is unavailable, native T3
    // discovery and explicitly watched URLs must continue to work.
    const next = await localListeners().catch(() => this.listeners ?? []);
    if (generation !== this.run) return;
    if (JSON.stringify(next) !== JSON.stringify(this.listeners)) {
      this.listeners = next;
      this.refresh();
    }
    this.localTimer = setTimeout(() => void this.pollLocal(generation), 6000);
  }

  watch(raw: string, enabled: boolean) {
    const url = pageUrl(raw);
    if (!isLoopback(url.hostname) || url.href.length > 2048 || url.search || url.hash) {
      throw new Error("Use a localhost URL without a query or fragment, like localhost:5173.");
    }
    const watched = this.info.watched.filter((value) => value !== url.href);
    if (enabled) watched.push(url.href);
    if (watched.length > 32)
      throw new Error("T3 Code accepts up to 32 additional URLs per environment.");
    this.info.watched = this.saved.watched = watched;
    this.refresh();
    this.observer.update(this);
  }

  private refresh() {
    if (!this.directory.hasSnapshot || !this.listeners || !this.rpc) return;
    const matches = checkoutMatches(this.directory, this.listeners);
    const urls = configuredUrls(this.info.watched, matches);
    const subscriptionKey = JSON.stringify(urls);
    if (subscriptionKey !== this.subscriptionKey) {
      this.stopDiscovery?.();
      this.subscriptionKey = subscriptionKey;
      this.servers = undefined;
      this.stopDiscovery = this.rpc.subscribe(
        "subscribeDiscoveredLocalServers",
        { configuredUrls: urls },
        (item) => {
          this.servers = parseServers(item);
          this.refresh();
        },
      );
    }
    if (!this.servers) return;
    const servers = resolveServers(
      this.directory,
      this.servers,
      matches,
      this.info.watched,
      this.info.local ? process.pid : undefined,
    );
    const key = JSON.stringify(servers);
    const first = this.info.status !== "connected";
    clearTimeout(this.startup);
    this.info.status = "connected";
    this.retryCount = 0;
    this.observer.update(this, first || key !== this.displayedKey ? servers : undefined);
    this.displayedKey = key;
  }

  private failed(error: unknown) {
    this.stop();
    this.info.status = error instanceof AuthError ? "unauthorized" : "offline";
    this.info.problem = error instanceof Error ? error.message : "Unable to connect to T3 Code.";
    this.observer.update(this);
    if (this.info.status === "offline") {
      const wait = Math.min(30_000, 1200 * 2 ** this.retryCount++);
      this.retry = setTimeout(() => void this.start(), wait + Math.random() * 500);
    }
  }

  stop() {
    this.run++;
    clearTimeout(this.retry);
    clearTimeout(this.startup);
    clearTimeout(this.localTimer);
    clearTimeout(this.metadataTimer);
    this.listeners = undefined;
    this.subscriptionKey = undefined;
    this.displayedKey = undefined;
    this.servers = undefined;
    this.rpc?.close();
    this.rpc = undefined;
    this.stopDiscovery = undefined;
    this.tunnel?.close();
    this.tunnel = undefined;
  }

  async forget() {
    this.stop();
    this.token = undefined;
    await this.profile.closeAllConnections();
    await this.profile.clearStorageData();
    await this.profile.clearCache();
    await this.profile.clearAuthCache();
  }
}
