import { isIPv4 } from "node:net";

export function isLoopback(host: string): boolean {
  const name = host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    (isIPv4(name) && name.startsWith("127.")) ||
    /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(name)
  );
}

export function pageUrl(value: string, current?: string): URL {
  const raw = value.trim();
  if (!raw || raw.length > 8192) throw new Error("Enter a valid web address.");
  let input = raw;
  if (!/^[a-z][\w+.-]*:\/\//i.test(raw) && !/^[/?#]/.test(raw)) {
    if (/^[a-z][\w+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(raw)) {
      throw new Error("Use an HTTP or HTTPS address.");
    }
    const host = URL.parse("http://" + raw)?.hostname;
    const loopback = host && (isLoopback(host) || host === "0.0.0.0" || host === "[::]");
    input = (loopback ? "http://" : "https://") + raw;
  }
  let url: URL;
  try {
    url = new URL(input, current);
  } catch {
    throw new Error("Enter a valid web address.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS address without embedded credentials.");
  }
  if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "localhost";
  return url;
}

export function webNavigationAllowed(input: string): boolean {
  try {
    const url = new URL(input);
    return /^(http|https):$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function serverUrl(raw: string, port: number): string | null {
  try {
    if (!webNavigationAllowed(raw)) return null;
    const url = pageUrl(raw);
    const actual = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return isLoopback(url.hostname) && port === actual ? url.href : null;
  } catch {
    return null;
  }
}

function pairingAddress(input: string) {
  const url = new URL(input.includes("://") ? input : "https://" + input);
  // T3's desktop and hosted pairing flows also accept WebSocket addresses.
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  if (!webNavigationAllowed(url.href)) throw new TypeError();
  return url;
}

export function parsePairing(address: string, code: string) {
  let raw = address.trim();
  if (!raw) throw new Error("Paste a T3 pairing link or enter the server address.");
  try {
    if (/^t3code(?:-[a-z]+)?:\/\/pair\?/i.test(raw)) {
      raw = new URL(raw).searchParams.get("pairingUrl") ?? "";
    }
    const direct = pairingAddress(raw);
    const params = new URLSearchParams(direct.hash.slice(1));
    const token = (
      code.trim() ||
      params.get("token") ||
      direct.searchParams.get("token") ||
      ""
    ).trim();
    const host = direct.searchParams.get("host")?.trim();
    const target =
      host && (params.has("token") || direct.searchParams.has("token"))
        ? pairingAddress(host)
        : direct;
    if (target.protocol !== "https:" && !isLoopback(target.hostname)) {
      throw new Error(
        "Use HTTPS for a remote machine, such as a Tailscale HTTPS address. HTTP is only allowed on loopback.",
      );
    }
    if (!token) throw new Error("Enter the one-time pairing code from T3 Code.");
    return { origin: target.origin, token, name: direct.searchParams.get("label")?.trim() };
  } catch (error) {
    if (error instanceof TypeError)
      throw new Error("Check the T3 Code pairing link or server address.");
    throw error;
  }
}

export function threadLink(environmentId: string, threadId: string) {
  return `t3code://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}
