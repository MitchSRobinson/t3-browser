# T3 Browser guide

[Quick start](../README.md#quick-start) · [Using the browser](#using-the-browser) · [Shortcuts](#keyboard-shortcuts) · [Linked machines](#linked-machines) · [Manual pairing](#pair-a-remote-machine-manually) · [Troubleshooting](#local-data-and-troubleshooting)

## Using the browser

- **Find a tab** by project, thread title, T3 thread link, branch, worktree, hostname, process, or port. Click the thread name in the status bar or feedback drawer to open it in T3 Code.
- **Watch an external server** using the **+** button. Choose the machine and enter an address such as `localhost:5173`. When an unowned server responds it appears under **Unassigned**. Choose a thread in that environment to enable annotations for the current server session. Remove watched addresses in **Environments**.
- **Check ownership** using the agent and terminal icons. A branch icon shows a local checkout match. Use **Change** in the status bar to correct an inferred destination. If several active threads share a checkout, an unmarked web server appears under **Unassigned**. A server reported by another T3 home is excluded from automatic tabs. An explicitly watched URL whose T3 owner is unavailable can still be browsed without sending it feedback.
- **Recognize stale tabs** under **Offline**. Settling a thread or deleting a checkout can leave its processes listening. The browser keeps existing tabs and feedback separate from the live checkout and prefers a live server in the same project when the active tab becomes stale. It does not kill or restart your development processes. Check the live port if a new dev server moved to the next available one.
- **Pin** a server to keep it in place while it is down. Other stopped servers move to **Offline**. Unpinned inactive entries expire after 24 hours on reconciliation. Matching restarts restore the last route and keep recent Back and Forward history in the current app session. Reusing a port in a different thread creates a separate tab.
- **Test layouts** with Desktop (1920 × 1080, 16:9), Tablet (768 × 1024), or Phone (390 × 844). New tabs fill the available space with no preset selected. Click the selected button again to return to that view. A preset keeps its CSS dimensions as the preview scales to fit. Tablet and Phone can rotate. Each tab remembers its choice.
- **Review feedback** by expanding a target to inspect the URL, selector, HTML excerpt, computed styles, and React source when available. The picker works on the top-level page and open shadow roots. It selects the frame element for embedded frames. Screenshots are optional and include the visible viewport with the chosen element outlined.
- **All feedback** lists saved batches by environment and thread, including offline ones. Edit or remove individual comments, or clear an entire batch. On an interrupted send, check the thread before retrying. An unchanged retry reuses the original command and message IDs.

### Keyboard shortcuts

| Action | macOS |
| --- | --- |
| Find a server / focus address | ⌘K / ⌘L |
| Show or hide sidebar / environments | ⌘B / ⌘, |
| Next / previous tab | Ctrl Tab / Ctrl ⇧ Tab |
| Back / forward | ⌘[ / ⌘] |
| Reload / bypass cache | ⌘R / ⌘⇧R |
| Pick an element / cancel | ⌘⇧C / Esc |
| Open or close feedback | ⌘⇧F |
| Add or update a note / insert a line break | Return / ⇧Return |
| Send the reviewed batch with focus in the browser controls | ⌘Return |
| Page developer tools | ⌥⌘I |

The keyboard icon in the sidebar lists platform shortcuts. On other platforms use Ctrl for ⌘ and Ctrl Shift I for developer tools.

## Linked machines

After connecting this computer, T3 Browser reads its name and linked machines from T3 Code. Press **⌘B** if the sidebar is hidden. The list refreshes every minute, or you can use **Environments → Refresh linked machines** for an immediate update. Connections are matched by environment ID, so renaming a machine keeps its tabs and feedback together. A connected machine stays visible even when it has no servers running.

Choose **Connect** in **Environments** to authorize a linked machine. A full-access T3 link can issue a separate browser session without copying a pairing code. The browser checks the remote identity before redeeming the one-time credential. If the link has limited access or the server needs a manual pairing, use **Pair remote**.

Discovery uses the existing local read permission. Connecting through a link briefly requires a local session with `access:write` and the three browser scopes below. T3 Browser requests its revocation immediately after pairing, and it expires after two minutes. The browser stores only its own regular session. Forgetting a machine leaves the T3 link in place. Removing a T3 link does not revoke a browser session already granted on the remote machine.

For an explicitly selected machine, launching with `--connect-linked=<environment-id>` requests that connection once when the primary machine reports the link. Other links remain visible until you choose whether to connect.

## Pair a remote machine manually

1. Make the remote T3 Code server reachable over HTTPS. With Tailscale, put both computers on your tailnet and use **Settings → Sharing & access → Tailscale HTTPS** on the remote T3 installation. Leave dev servers on localhost. Enable T3’s preview tunnel if it has been disabled.
2. Create a fresh T3 pairing link on that machine. In T3 Browser choose **Environments → Pair remote** and paste the link. Alternatively, supply the HTTPS address and a one-time pairing code separately.
3. If you need to issue a scoped credential from the remote command line, run the following there. Paste the `credential` value only into the pairing dialog. Keep the code private.

```sh
t3 auth pairing create --json \
  --scope orchestration:read \
  --scope orchestration:operate \
  --scope terminal:operate
```

T3 requires `terminal:operate` for its preview tunnel. The companion uses that tunnel for remote localhost traffic, including API requests and WebSocket hot reload. The app itself issues no terminal commands. The local session needs only `orchestration:read` and `orchestration:operate`.

Each environment has its own Chromium partition, cookies, local storage, and routing. A remote `localhost:3000` belongs to that machine, even when another machine uses port 3000 too. Public assets load directly. If remote routing fails, local requests to that environment fail closed. The remote proxy currently supports macOS and Linux. Plain HTTP pairing is limited to loopback, including local port forwards.

## Local data and troubleshooting

- **If the controls disappear**, choose **View → Reload Browser Interface**. The interface loads before Keychain access and server discovery. Reloading it preserves live page sessions, saved tabs, and saved feedback. An unfinished comment in the editor can be lost.
- **Local connection** reads `~/.t3/userdata/server-runtime.json` and calls `t3 auth session issue` for a 30-day session. `T3CODE_HOME` overrides that home. If T3 restarts on another port, the companion checks the server identity before reconnecting. Renew an expired local session in **Environments**. Use a fresh pairing link to renew a remote session.
- **Local discovery** supplements T3’s own listener list on macOS and Linux with `lsof` when available. It checks listening web runtimes owned by the current user and matches their working directories to known T3 worktrees and project roots. T3 checks candidate localhost URLs for web responses, with manual watches taking priority in its 32-URL budget. Remote environments use their own T3 discovery and watches.
- **Missing service** usually means discovery has no owner or the service is not responding over HTTP. Check the running server and the selected environment, then try **Watch a server**. T3 controls background scan timing. Bring the browser into view to refresh its activity lease.
- **Data on disk** lives in Electron’s user data directory, normally `~/Library/Application Support/T3 Browser/` on macOS. Set `T3_BROWSER_DATA_DIR` for an isolated profile. Session tokens use Electron safe storage backed by the OS keychain. Without secure storage they stay in memory for the current launch.
- **Review before sending**. Saved URLs, titles, and unsent notes, including any opted-in screenshots, are private local files without additional encryption. DOM previews omit common form values and executable content. URLs, visible text, styles, and screenshots can still contain sensitive information. Only browse and pair trusted development environments.
- **Forget environment** removes its saved connection, site data, tabs, and unsent feedback after confirmation. Revoke the issued session separately in T3 Code if needed.
