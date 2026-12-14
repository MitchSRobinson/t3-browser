import assert from "node:assert/strict";
import test from "node:test";
import { linkedMachines, pairingOrigins } from "../src/main/t3/peers";

test("link discovery uses identities, updates labels, and omits privileged metadata", () => {
  const links = [
    { environmentId: "primary", label: "This computer" },
    { environmentId: "first", label: "Old name" },
    { environmentId: "second", label: "Build Mac", urls: ["https://example.test"] },
    { environmentId: "first", label: "Build Mac", credential: "fixture" },
  ];
  assert.deepEqual(linkedMachines({ links }, "primary"), [
    { id: "first", name: "Build Mac" },
    { id: "second", name: "Build Mac" },
  ]);
  assert.deepEqual(linkedMachines({ links: [] }, "primary"), []);
  assert.throws(() => linkedMachines({ links: [{ id: "oops" }] }, "primary"));
});

test("a one-time pairing credential can only go to a safe, bare endpoint", () => {
  const origins = pairingOrigins([
    "http://untrusted.test",
    "https://somebody@example.test",
    "not a URL",
    "https://example.test/pair#token=test",
    "https://example.test/?q=1",
    "file:///tmp/",
    "https://Remote.test:443/",
    "https://remote.test",
    "http://127.0.0.1:9000/",
  ]);
  assert.deepEqual(origins, ["https://remote.test", "http://127.0.0.1:9000"]);
});
