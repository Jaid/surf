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

# Running JavaScript on the page

Use `--eval <code>` for inline JavaScript or TypeScript, or `--eval-file <path>` to read a local script. Choose one source. Both run in the launch tab’s main frame, and `--eval-timing <mode>` selects when:

| Mode | When the snippet runs |
| --- | --- |
| `context-ready` | As soon as Surf can evaluate in the new document’s main JavaScript context. The body may not exist yet; this does not guarantee execution before the page’s own scripts. |
| `dom-ready` (default) | After `DOMContentLoaded`. The DOM is parsed and `document.body` is available on HTML pages; images need not have loaded. |
| `page-load` | After the page’s `load` event, including resources that delay it, such as non-lazy images. This does not wait for later API requests. |
| `network-idle` | When Chromium first reports `networkIdle` for the main frame. A busy page may never reach it; network quiet does not mean rendering or animations have finished. |

For example, `dom-ready` is enough to center a viewport-height-wide strip of content for a square showcase recording:

```powershell
surf localhost:5173 --app --eval "const body: HTMLElement = document.body; body.style.width = '100vh'; body.style.justifySelf = 'center'" --eval-timing dom-ready --eval-always
```

To keep the same setup in `showcase.ts`:

```ts
const body: HTMLElement = document.body
body.style.width = '100vh'
body.style.justifySelf = 'center'
```

```powershell
surf localhost:5173 --app --eval-file ./showcase.ts --eval-always
```

`--eval-compiler` applies to both sources:

- `babel` (default) compiles once before navigation, targeting the Chromium major version reported by the running browser. Inline code and `.ts`, `.mts` and `.cts` files are parsed as TypeScript; `.js` files are parsed as JavaScript. Surf does not load project Babel configs, type-check or bundle dependencies. Write a self-contained page script: `import type` is fine, but static runtime imports and exports are not. A Babel compile error fails startup.
- `false` skips Babel and passes the source text unchanged to Chromium. Use this for raw JavaScript semantics. TypeScript annotations are not removed; syntax errors are reported by the page at the selected eval timing instead of during startup. For example: `surf localhost:5173 --eval-compiler false --eval "document.title = 'Showcase'"`.

Surf resolves file paths from the launch directory (`~/` also works) and reads the file as UTF-8 once before navigation. An unreadable file fails startup in either mode. `--dump` shows the compiler and source (inline text or resolved path) without reading files, compiling code or starting a browser.

The snippet runs once by default. `--eval-always` reapplies it at the **same milestone** on each full reload of that tab, including a hard refresh or `location.reload()`. In either compiler mode, reloads reuse the same script; relaunch Surf to pick up file edits. Navigating to another page does not trigger it, but reloading that page does. If the document is replaced before the milestone, its pending eval is skipped. Same-document history changes, iframes and other tabs do not trigger it. The example styles the page, not the browser window or recording dimensions.

Use trusted scripts only. The return value is ignored; page execution errors go to stderr (or the `--background` session log) without closing the browser. `--detached` has no page connection and cannot run scripts. Library launches accept `eval` or `evalFile` with the same options, for example `{evalFile: './showcase.ts', evalTiming: 'dom-ready', evalAlways: true}`. Set `evalCompiler: false` to disable compilation. Surf exports the `EvalCompiler` and `EvalTiming` types and the `evalTimings` list.

# Loading local extensions

Repeat `--extension <path>` for each unpacked folder, ZIP or CRX you want installed in the session. Each occurrence takes one path; spaces and commas in quoted paths are fine. Put Surf flags before the `--` separator for browser arguments.

```powershell
surf localhost:5173 --background --extension './my dev extension' --extension './releases/theme.zip' --extension './releases/tools.crx'
```

Unpacked folders must contain `manifest.json`. Archives can contain the manifest at the root or in one enclosing folder. Surf checks a CRX2 or CRX3 package’s developer signature and preserves its extension ID. A ZIP without a manifest `key` gets a path-derived ID that can change between sessions. ZIP and CRX inputs are limited to 512 MB each, with at most 65 536 entries and 1 GB of extracted data per archive. Only install packages you trust: a valid signature establishes package integrity, not that the extension is safe or reviewed by a store.

Surf loads folders in place and keeps extracted files in a temporary directory until the browser exits, including with `--background`. It does not delete your source files. Installation uses Chromium’s `Extensions.loadUnpacked` debugging API rather than a comma-separated browser switch. Use a current Chrome or Brave build that supports it; browser extension policies and supported manifest versions still apply. `--detached` cannot install session extensions. Use a dedicated profile rather than installing over an existing extension with the same ID.

Extensions are installed in the specified order before navigation to the requested URL, so content scripts can run on the first load. A failed install fails startup instead of silently opening the page without the extension. Launch info includes `extensions: [{source, id}]`; `--dump` shows resolved source paths without reading or extracting packages. Library launches accept `extensions: ['./my-extension', './theme.zip']`.

# Calling WebMCP tools

Use `--tool refresh` to call the launch page’s `refresh` tool without arguments. If the value starts with `{` or `[` after trimming whitespace, Surf parses it as JSON5: pass one `{name, args?}` object or an array of those objects. Omitted arguments are sent as `{}`. Repeat `--tool` to append calls in command-line order, including duplicates. An empty array adds no calls.

```powershell
surf localhost:5173 --tool "{name: 'setTheme', args: {theme: 'dark'}}" --tool refresh
```

Surf looks for the **next** tool immediately, then once per second. After 60 unsuccessful checks for that tool, it checks once per minute until the tool appears or the chain times out. It waits for the invocation to return before looking for the next name, so a tool can register another tool and names can be repeated. Only the launch tab’s main frame is searched, including across navigation in that tab – not iframes or other tabs.

- `--tool-objective` makes the tool chain the purpose of the session. For example, `surf localhost:5173 --tool prepare --tool export --tool-objective` waits for `export` to return, then closes the browser and exits with code `0`. A failure or timeout also closes the session; an active Surf trace is saved before shutdown. Without the flag, a successful chain leaves the browser open.
- `--tool-calls-required` defaults to **true**. A failed invocation or timeout stops the chain and makes the foreground process or background worker exit with code `1`. With `--tool-calls-required=false`, Surf still logs the error and skips the remaining calls. It keeps the session open unless `--tool-objective` is set, in which case it closes with code `0`. This does not suppress browser startup or configuration errors.
- `--tool-calls-always` defaults to **false** (run once). Enable it to start over at the first call on every committed full reload of the launch tab, including a hard refresh or `location.reload()`. If a chain is still waiting or executing, Surf cancels it before starting a fresh chain with fresh timeouts. A canceled pass does not satisfy `--tool-objective`; Surf waits for the replacement pass. Ordinary navigation, iframe reloads and same-document changes such as `history.pushState()` do not trigger a replay. A tool that unconditionally reloads the tab will keep triggering new chains.

For example, to reapply a tool on reload without closing the browser if it fails:

```powershell
surf localhost:5173 --background --tool "{name: 'setTheme', args: {theme: 'dark'}}" --tool-calls-always --tool-calls-required=false
```

| Timeout flag (milliseconds) | Default | When it runs |
| --- | --- | --- |
| `--tool-call-timeout` | `300000` (5 minutes) | Starts when Surf invokes a tool, not while looking for it. Each call gets a fresh budget. |
| `--tool-chain-timeout` | `900000` (15 minutes) | Starts when Surf finds the launch page target, or when a reload commits for a replay. Covers all discovery waits and executions without resetting between calls. |

The first deadline to expire stops the queue with an error, requests cancellation of any active invocation and skips the remaining calls. Set either flag to `0` to disable just that deadline, or both to `0` to wait indefinitely. Neither replaces the separate browser startup and CDP command `--timeout`.

A nonempty queue enables Chromium’s `WebMCP` feature. Use a compatible browser (Chrome 151+) and a secure context such as HTTPS or localhost. `--dump` shows the parsed calls without running them.

Startup and tracing don’t wait for tool execution. Results and errors go to stderr, or to the session log with `--background`. A background launcher that already returned cannot report a later worker failure via its own exit code. `--detached` cannot make tool calls. Closing the page or session cancels outstanding work and stops watching for reloads.

Library launches accept `toolCalls` as one `ToolCall`, a readonly array of calls or a string in the same format as a single `--tool` value. Use `toolObjective: true` for automatic shutdown. The other policy and timeout options are `toolCallsRequired`, `toolCallsAlways`, `toolCallTimeout` and `toolChainTimeout`. `session.toolCallResults` is the promise for the latest chain at the time you read it. It returns that chain’s outputs in order, rejects on failure even if the chain is optional or returns the completed prefix if a reload or close interrupted it. `session.outcome` reports the run’s exit code; `session.exited` waits for the browser process itself. If a required chain times out during initial navigation, the launch itself rejects.
