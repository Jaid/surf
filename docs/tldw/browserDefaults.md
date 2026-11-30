For managed sessions, Surf suppresses first-run/default-browser prompts and disables background mode so closing the final window can end the session. It deliberately avoids Puppeteer's automation argument preset and viewport emulation.

`--performance` carries forward the high-performance GPU, GPU rasterization, zero-copy, and background-throttling switches from the earlier launchers. These are requests to the browser, not guarantees of improved performance.

Sandboxing, download safety, self-XSS protection, syncing, and ordinary browser networking are not silently disabled. The old launchers' unsafe convenience switches can be supplied explicitly after `--` if desired.

Every managed session has a loopback CDP endpoint. `--port 0` (default) selects a free port; use a fixed port when another tool needs to attach:

```powershell
surf localhost:5173 --port 9222 --background
```

`--grant` pre-answers permission prompts for the URL’s origin, which is handy because throwaway profiles forget “Remember my decision” choices. For example, a public site sending telemetry to `*.lan` hosts needs Chromium’s Local Network Access permission:

```powershell
surf slop.gallery --app --grant local-network
```

Use web permission names as accepted by `navigator.permissions.query()`, like `local-network` (other devices on the local network), `loopback-network` (localhost), `notifications` or `camera`; repeat the flag to combine them. Grants apply to the launch URL’s origin only and last for the browser session. Surf opens a placeholder page first, grants over CDP, then navigates, so even the first requests are allowed. It requires a managed session and an HTTP(S) URL; library options accept `grant: ['local-network']`.

Brave asks where to save each file by default, and since throwaway profiles never remember a choice, every download opens a folder picker. `--download-folder` saves them straight to a folder instead, which is created if necessary:

```powershell
surf artboard.ing --app --download-folder ~/Pictures/artboard
```

Files keep the names the page suggests; Chromium appends “ (1)” rather than overwriting an existing file. “Save page as” dialogs also start in that folder. The setting is seeded into the temporary profile’s preferences, so it requires a managed session without `--user-data-dir`; persistent profiles keep whatever download location was chosen in the browser’s settings. Library options accept `downloadFolder: '~/Pictures/artboard'`.

CDP grants full control over the session. Do not expose its port outside loopback or use it with a profile whose data you do not want local debugging clients to access.

# Calling WebMCP tools

Pass `--tool-calls` a single JSON5 array to call tools exposed by the launch page. Each entry has a `name` and an optional `args` object. Omitted arguments are sent as `{}`.

```powershell
surf localhost:5173 --tool-calls "[{name: 'setTheme', args: {theme: 'dark'}}, {name: 'refresh'}]"
```

Surf looks for the **next** tool immediately, then once per second. After 60 unsuccessful checks for that tool, it checks once per minute until the tool appears or the chain times out. It waits for the invocation to return before looking for the next name, so a tool can register another tool and names can be repeated. Only the launch tab’s main frame is searched, including across navigation in that tab – not iframes or other tabs.

- `--tool-calls-required` defaults to **true**. A failed invocation or timeout stops the chain and makes the foreground process or background worker exit with code `1`. With `--tool-calls-required=false`, Surf still logs the error and skips the remaining calls in that chain, but keeps the browser and any trace running. This does not suppress browser startup or configuration errors.
- `--tool-calls-always` defaults to **false** (run once). Enable it to start over at the first call on every committed full reload of the launch tab, including a hard refresh or `location.reload()`. If a chain is still waiting or executing, Surf cancels it before starting a fresh chain with fresh timeouts. Ordinary navigation, iframe reloads and same-document changes such as `history.pushState()` do not trigger a replay. A tool that unconditionally reloads the tab will keep triggering new chains.

For example, to reapply a tool on reload without closing the browser if it fails:

```powershell
surf localhost:5173 --background --tool-calls "[{name: 'setTheme', args: {theme: 'dark'}}]" --tool-calls-always --tool-calls-required=false
```

| Timeout flag (milliseconds) | Default | When it runs |
| --- | --- | --- |
| `--tool-call-timeout` | `300000` (5 minutes) | Starts when Surf invokes a tool, not while looking for it. Each call gets a fresh budget. |
| `--tool-chain-timeout` | `900000` (15 minutes) | Starts when Surf finds the launch page target, or when a reload commits for a replay. Covers all discovery waits and executions without resetting between calls. |

The first deadline to expire stops the queue with an error, requests cancellation of any active invocation and skips the remaining calls. Set either flag to `0` to disable just that deadline, or both to `0` to wait indefinitely. Neither replaces the separate browser startup and CDP command `--timeout`.

A nonempty queue enables Chromium’s `WebMCP` feature. Use a compatible browser (Chrome 151+) and a secure context such as HTTPS or localhost. `--dump` shows the parsed calls without running them.

Startup and tracing don’t wait for tool execution. Results and errors go to stderr, or to the session log with `--background`. A background launcher that already returned cannot report a later worker failure via its own exit code. `--detached` cannot make tool calls. Completing the chain leaves the browser open. Closing the page or session cancels outstanding work and stops watching for reloads.

Library launches accept `toolCalls`, `toolCallsRequired`, `toolCallsAlways`, `toolCallTimeout` and `toolChainTimeout`. `session.toolCallResults` is the promise for the latest chain at the time you read it. It returns that chain’s outputs in order, rejects on failure even if the chain is optional or returns the completed prefix if a reload or close interrupted it. `session.outcome` reports the browser exit code or `1` on a required failure; `session.exited` still waits for the browser process itself. If a required chain times out during initial navigation, the launch itself rejects.
