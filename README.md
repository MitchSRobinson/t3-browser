# T3 Browser

**Point at a UI element and send feedback straight to the T3 Code thread that built it.**

T3 Browser is a standalone Electron companion for [T3 Code](https://github.com/pingdotgg/t3code). It finds running dev servers and groups them by machine, project, and thread. If your laptop and a remote machine both run `localhost:3000`, each gets its own tab with separate cookies and storage.

![T3 Browser showing a Save changes button selected for feedback, with the owning thread and an optional screenshot in the sidebar](docs/feedback.png)

*Fern and Harbor are simulated machines running the same ports. The note on the right goes to Fern’s “Refine dashboard” thread.*

## Quick start

Open T3 Code and make sure the `t3` CLI is on your path. From the repository root, use Node.js 22.18+ and pnpm 12 to run the app.

```sh
pnpm install --frozen-lockfile
pnpm start
```

1. Choose **This Mac → Connect**. Start a dev server in a T3 thread’s terminal or ask the agent to start one. The first server with a known thread opens automatically.
2. Click **Annotate** (⌘⇧C), then pick an element. Try “Make this button wider on mobile.” Press **Return** to add the note.
3. Keep browsing. Add notes across pages, then review the thread name and everything you’re about to send. **Send all** starts a turn in an idle thread. **Queue all** puts the message behind an active turn.

Tested on Apple silicon with macOS and T3 Code Beta 0.1.16 (orchestration protocol v2). The companion uses T3’s existing APIs, which can change between releases.

## What goes into a note?

Click a target in the feedback drawer to inspect the URL, selector, HTML excerpt, computed styles, and React source when available. Include a screenshot to show the whole viewport with the element outlined. Notes for the same thread travel together in one message.

Drafts stay on disk in T3 Browser until you send or discard them. URLs, page content, and screenshots can contain sensitive information. Review them before sending and use trusted dev environments. [How sessions and local data work](docs/guide.md#local-data-and-troubleshooting)

## Working across tabs and machines

- **Check a layout** in phone or tablet mode. Rotate the viewport, switch tabs, and come back to the same size.
- **Find the right preview** with ⌘K. Search by branch, worktree, thread, or port. Use **+** to [watch a server](docs/guide.md#using-the-browser) you started outside T3.
- **Open a remote app** from [Environments](docs/guide.md#linked-machines). T3’s preview tunnel carries localhost requests and WebSocket hot reload while the dev server stays on the remote machine.

[User guide](docs/guide.md) · [Keyboard shortcuts](docs/guide.md#keyboard-shortcuts) · [Manual pairing](docs/guide.md#pair-a-remote-machine-manually) · [Troubleshooting](docs/guide.md#local-data-and-troubleshooting)

## Development

The main process owns T3 sessions, tab reconciliation, native views, and delivery. The React shell has a narrow preload bridge. Sandboxed development pages get only the picker preload, with no T3 session or browser control API. See [third-party notices](THIRD_PARTY_NOTICES.md) for the T3 source revision and attribution.

`pnpm run package` builds for the current OS and architecture under `release/`. On macOS it generates the icon, applies Electron fuses and an ad-hoc code signature, then verifies the signature. This build is for local use and has no Apple notarization.

## Verification

| Command | Coverage |
| --- | --- |
| `pnpm run check` | TypeScript, unit tests, and production bundles |
| `pnpm run test:shell` | Windowless Chromium check of device controls, layout and linked machines with a simulated bridge. Requires Playwright’s Chromium headless shell. |
| `pnpm run test:links` | Two isolated, windowless T3 servers, link discovery, scoped client pairing, a tunneled page load, read-only access limits, and unlinking |
| `pnpm run test:desktop` | Electron with two simulated T3 environments, same-port routing, HMR, storage isolation, device layouts, picking, screenshots, restart and retry |
| `pnpm run test:t3` | Isolated T3 CLI instance, scoped sign-in, actual discovery, preview tunnel, and native context readback |
| `pnpm run test:remote` | Electron pairing over HTTPS, a real T3 server, and independent page, API, and hot-reload connections through its encrypted tunnel |
| `pnpm run package && pnpm run test:package` | Local packaged app, isolated T3 terminal, agent ownership marker, external server assignment, queued screenshot message, and stop detection |

The desktop tests need a graphical session. The T3 integration tests require the `t3` CLI. They create temporary server homes and profiles, hold test turns without releasing them to a provider, and remove their fixtures afterward. The packaged test uses a disposable T3 terminal to start its HTTP fixture. The remote tests run on loopback and require no live tailnet. The HTTPS test uses `openssl` to generate a temporary certificate trusted only by the test process.

## License

T3 Browser is licensed under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for T3 Code attribution.
