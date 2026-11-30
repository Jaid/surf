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

| Timeout flag (milliseconds) | Default | When it runs |
| --- | --- | --- |
| `--tool-call-timeout` | `300000` (5 minutes) | Starts when Surf invokes a tool, not while looking for it. Each call gets a fresh budget. |
| `--tool-chain-timeout` | `900000` (15 minutes) | Starts when Surf finds the launch page target, before navigation or the first tool lookup. Covers all discovery waits and executions without resetting between calls. |

The first deadline to expire stops the queue with an error, requests cancellation of any active invocation and skips the remaining calls. Set either flag to `0` to disable just that deadline, or both to `0` to wait indefinitely. Neither replaces the separate browser startup and CDP command `--timeout`.

A nonempty queue enables Chromium’s `WebMCP` feature. Use a compatible browser (Chrome 151+) and a secure context such as HTTPS or localhost. `--dump` shows the parsed calls without running them.

Startup and tracing don’t wait for the queue. Results go to stderr, or to the session log with `--background`; `--detached` cannot make tool calls. Completing the queue leaves the browser open. A failed invocation stops the queue without retrying and the foreground process (or background worker) exits with an error. Closing the page or session cancels outstanding work.

Library launches accept `toolCalls: [{name: 'refresh'}]`, `toolCallTimeout` and `toolChainTimeout` (milliseconds). `await session.toolCallResults` returns the outputs in order, rejects on failure or timeout, or returns just the completed outputs if the page or session was closed early. If the chain expires during initial navigation, the launch itself rejects.
