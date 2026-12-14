import assert from "node:assert/strict";
import test from "node:test";
import {
  isLoopback,
  pageUrl,
  parsePairing,
  serverUrl,
  threadLink,
  webNavigationAllowed,
} from "../src/main/urls";
import { parseConnect, proxyConfig } from "../src/main/t3/tunnel";
import { socketUrl } from "../src/main/t3/rpc";

test("loopback routes include subdomains, IPv4, IPv6 and IPv4-mapped aliases", () => {
  for (const host of [
    "LOCALHOST.",
    "app.localhost",
    "127.0.0.2",
    "[::1]",
    "::1",
    "[::ffff:7f00:1]",
  ])
    assert.ok(isLoopback(host), host);
  for (const host of [
    "localhost.example.com",
    "foo-localhost",
    "127.0.0.999",
    "127.1.example.com",
    "[::]",
    "10.0.0.1",
    "::ffff:c000:201",
  ])
    assert.equal(isLoopback(host), false, host);
  assert.equal(serverUrl("http://[::]:3000/", 3000), "http://localhost:3000/");
  assert.equal(serverUrl("https://localhost/", 443), "https://localhost/");
  assert.equal(serverUrl("https://localhost/", 80), null);
});

test("the location field accepts routes and web URLs, and rejects credentials and privileged protocols", () => {
  const root = "http://localhost:3000/path/";
  assert.equal(pageUrl("localhost:4173/test").href, "http://localhost:4173/test");
  assert.equal(pageUrl("app.localhost:8000").protocol, "http:");
  assert.equal(pageUrl("localhost.example.test").protocol, "https:");
  assert.equal(pageUrl("127.example.test").protocol, "https:");
  assert.equal(pageUrl("docs.example.com/path").protocol, "https:");
  assert.equal(pageUrl("example.com:8443").port, "8443");
  assert.equal(pageUrl("/next#menu", root).href, "http://localhost:3000/next#menu");
  assert.equal(pageUrl("?filter=yes", root).href, root + "?filter=yes");
  for (const value of [
    "file:/etc/passwd",
    "file:///tmp/example",
    "data:text/html,hello",
    "javascript:alert(1)",
    "t3code://threads/a/b",
    "http://user:password@localhost",
    "",
    "chrome://settings",
  ]) {
    assert.throws(() => pageUrl(value, root));
    assert.equal(webNavigationAllowed(value), false, value);
  }
});

test("plain, hosted and desktop pairing links never retain token-bearing URLs", () => {
  const direct = "https://device.example.test:1234/pair#token=one%2Btwo";
  const result = { origin: "https://device.example.test:1234", token: "one+two", name: undefined };
  assert.deepEqual(parsePairing(direct, ""), result);
  assert.deepEqual(parsePairing("wss://device.example.test:1234/ws", "one+two"), result);
  assert.throws(() => parsePairing("ws://device.example.test/ws", "secret"), /HTTPS/);
  assert.deepEqual(parsePairing("device.example.test:1234", " one+two "), result);
  assert.deepEqual(
    parsePairing("t3code://pair?pairingUrl=" + encodeURIComponent(direct), ""),
    result,
  );
  assert.deepEqual(
    parsePairing(
      "https://app.example.test/?host=device.example.test%3A1234&label=Remote#token=one%2Btwo",
      "",
    ),
    { ...result, name: "Remote" },
  );
  assert.equal(parsePairing("http://127.0.0.1:8888", "12345").origin, "http://127.0.0.1:8888");
  assert.throws(() => parsePairing("https://host.test", ""), /code/);
  for (const address of [
    "http://device.tailnet.ts.net",
    "ftp://example.test",
    "https://me:pass@host.test",
    "file:///test?host=remote.test#token=abc",
    "http://localhost.other:3000",
    "https://app.test/?host=http%3A%2F%2Fdev.test#token=abc",
  ]) {
    assert.throws(() => parsePairing(address, "12345"), address);
  }
});

test("environment and thread identifiers remain distinct path segments", () => {
  assert.equal(threadLink("host?", "feature/x#one"), "t3code://threads/host%3F/feature%2Fx%23one");
  assert.equal(
    socketUrl("https://machine.test", "/api/preview/tunnel").href,
    "wss://machine.test/api/preview/tunnel",
  );
  assert.equal(
    socketUrl("http://localhost:3333", "/ws?orchestrationProtocol=2").href,
    "ws://localhost:3333/ws?orchestrationProtocol=2",
  );
});

function hostname(name: string, port = 5173) {
  return Buffer.from([5, 1, 0, 3, name.length, ...Buffer.from(name), port >> 8, port & 255]);
}

test("SOCKS5 parses fragmented CONNECT requests without consuming following HTTP bytes", () => {
  for (const input of [
    hostname("frontend.localhost"),
    Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 20, 53]),
    Buffer.from([5, 1, 0, 4, ...new Array(15).fill(0), 1, 20, 53]),
    Buffer.from([5, 1, 0, 4, ...new Array(10).fill(0), 255, 255, 127, 0, 0, 1, 20, 53]),
  ]) {
    for (let i = 0; i < input.length; i++)
      assert.equal(parseConnect(input.subarray(0, i)), undefined);
    assert.deepEqual(parseConnect(Buffer.concat([input, Buffer.from("GET /")])), {
      port: 5173,
      size: input.length,
    });
  }
});

test("the preview proxy refuses non-loopback, invalid or non-CONNECT targets", () => {
  for (const input of [
    hostname("example.test"),
    hostname("localhost", 0),
    Buffer.from([5, 1, 0, 1, 192, 168, 0, 1, 0, 80]),
  ])
    assert.deepEqual(parseConnect(input), { refusal: 2 });
  assert.deepEqual(parseConnect(Buffer.from([5, 2, 0, 1, 127, 0, 0, 1, 0, 80])), { refusal: 7 });
  assert.deepEqual(parseConnect(Buffer.from([5, 1, 0, 8, 0])), { refusal: 8 });
  assert.equal(proxyConfig(1234).proxyRules, "socks5://127.0.0.1:1234");
  assert.match(proxyConfig(1234).proxyBypassRules, /<-loopback>/);
});
