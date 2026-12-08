<center><a href="https://github.com/Jaid/surf/raw/HEAD/license.txt"><img src="https://shieldcn.dev/github/license/Jaid/surf.svg?variant=secondary" alt="License"/></a></center>

# Surf

Launch and supervise Chromium browser sessions, app windows, and performance traces

A Bun CLI for dedicated Chromium browser sessions: ordinary windows, chromeless app windows, fullscreen kiosks, persistent or disposable profiles, performance traces, and sharper Windows taskbar icons.

## getting started

Requires current Bun and an installed Chromium-family browser (Brave, Chrome, Edge, or Chromium). Surf does not download a browser.

```powershell
bun install --frozen-lockfile
bun src/main.ts --help
bun link
```

```powershell
# Startup/login app: normal browser profile, no Surf worker
surf pro.x.com --app --detached

# Same browser/profile as other apps; existing login sessions are reused
surf "github.com/repos?q=sort%3Aupdated+owner%3Ajaid,jaidlab" --app --detached
surf discord.com/channels/@me --app --detached --profile profile_jaid

# Coupled browser, disposable profile
surf example.com

# Chromeless game/app window; keep Surf attached
surf localhost:5173 --app --performance

# Background-supervised app with a theme-aware taskbar icon
surf github.com --app --better-icon --background

# Reuse a persistent data directory, or create it if missing
surf example.com --user-data-dir C:/Users/jaid/surf/work --profile "Profile 1"

# Fullscreen is separate from chromeless app mode
surf example.com --kiosk --background

# Inspect the executable and argument vector without creating a profile
surf example.com --app --dump
```

The URL is optional and defaults to `https://google.com`. `--url` is an alternative to the positional URL. Bare hosts get HTTPS; localhost and loopback addresses get HTTP. Explicit URLs, including `about:blank`, `file:///`, and browser-internal URLs, are accepted. Existing query encoding, repeated parameters, and `+` characters are preserved.

Executable selection: `--executable-file`, then `BROWSER`, then PATH/standard install locations. Supply an executable path, **not a shell command with arguments**. Chromium's `chrome_proxy.exe`-style launchers are resolved to the sibling browser executable.

Additional browser switches go after `--`, one argument per switch:

```powershell
surf localhost:5173 -- --enable-features=OverlayScrollbar --auto-open-devtools-for-tabs
```

Use `--switch=value` for switches with values. Surf rejects passthrough switches that would override its profile, debugging endpoint, or window/lifecycle settings. Arguments are never interpolated into a shell command.

## lifetime and profiles

| Setting | Behavior |
| --- | --- |
| Default | Surf waits for the browser process. Ctrl+C closes it and cleans up. |
| `--background`, `-b` | Surf returns after startup. A background Surf worker supervises the browser and performs cleanup. |
| `--detached`, `-d` | Spawn directly and exit: no worker, CDP connection, icon helper, or cleanup. |
| No `--user-data-dir` (managed) | A unique OS-temporary profile is created and removed after the browser exits. |
| Explicit `--user-data-dir` | The directory is created if necessary and **never deleted by Surf**. |
| `--profile` | A directory name inside the user data directory; defaults to `Default`. |

Coupled (default) and `--background` sessions are *managed*: Surf owns the browser process. `--background` and `--detached` cannot be combined. Paths can be relative to the current working directory or start with `~/`.

**Managed sessions:** A data directory must not already be open in another browser process, including another Surf session. Surf requires an independently owned process: it does not attach to or close your everyday browser. Chromium itself enforces profile exclusivity; a handoff to an existing process is treated as a failed launch. Recent Chrome also refuses remote debugging with its default everyday data directory; use a dedicated directory.

Existing profile files are not rewritten by Surf. Empty/new managed directories receive a small Brave P3A opt-out `Local State`; subsequent preference updates belong to the browser. Temporary profiles additionally turn off “Offer to save passwords” (`credentials_enable_service`), since anything saved would be deleted with the profile; persistent directories keep the browser default. With `--download-folder`, temporary profiles also save downloads to that folder without asking.

Normal shutdown is graceful, with a process-tree termination fallback after 10 seconds if the browser is stuck. OS crashes, force-killing Surf, and power loss can leave temporary profiles behind. Do not delete a profile while its browser is running.

A successful managed launch prints one JSON object to stdout with the browser PID, executable, URL, data directory, temporary status, and CDP WebSocket URL. Background launches also report their log file. Diagnostics go to stderr or the background session log.

Windows workers break away from the launching console and its Job Object. Background session status/logs remain under `<cache>/sessions/<id>/`; the browser's temporary data directory is still removed. Completed session directories can be deleted when their logs are no longer needed.

### Detached startup apps

Use `--detached` for ordinary, long-lived apps such as the app entries in `hello`. The browser’s normal data directory is used unless `--user-data-dir` selects an explicit persistent directory. Surf never creates throwaway profiles or changes profile preferences in this mode.

Multiple app launches can share a running browser and its login sessions. Chromium handles the handoff; Surf neither connects to nor owns that browser. No Surf process remains after launch, and no session directory or log is created. On Windows the browser is launched independently of the terminal and its Job Object.

The JSON result has `mode: "detached"` and `spawnedPid`, not an owned browser `pid`, debugging URL, or log path. The spawned process may exit immediately after handing the request to an existing browser. Success means the OS accepted the spawn, not that a window or page finished loading; later browser failures are not monitored.

`--trace` and `--better-icon` are rejected rather than silently starting supervision. Use managed sessions when those features are needed. Detached launches only add the window/profile flags and explicitly requested performance or passthrough switches; they do not alter browser background mode or enable remote debugging by default. Explicit `--port` adds a loopback debugging endpoint without a worker or CDP connection; Surf does not wait for it or discover its WebSocket URL. Browser restrictions on debugging its normal data directory still apply. When handing off to an existing browser, startup-only flags such as the debugging port cannot reconfigure that process.

## browser defaults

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

### Running JavaScript on the page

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

### Loading local extensions

Repeat `--extension <path>` for each unpacked folder, ZIP or CRX you want installed in the session. Each occurrence takes one path; spaces and commas in quoted paths are fine. Put Surf flags before the `--` separator for browser arguments.

```powershell
surf localhost:5173 --background --extension './my dev extension' --extension './releases/theme.zip' --extension './releases/tools.crx'
```

Unpacked folders must contain `manifest.json`. Archives can contain the manifest at the root or in one enclosing folder. Surf checks a CRX2 or CRX3 package’s developer signature and preserves its extension ID. A ZIP without a manifest `key` gets a path-derived ID that can change between sessions. ZIP and CRX inputs are limited to 512 MB each, with at most 65 536 entries and 1 GB of extracted data per archive. Only install packages you trust: a valid signature establishes package integrity, not that the extension is safe or reviewed by a store.

Surf loads folders in place and keeps extracted files in a temporary directory until the browser exits, including with `--background`. It does not delete your source files. Installation uses Chromium’s `Extensions.loadUnpacked` debugging API rather than a comma-separated browser switch. Use a current Chrome or Brave build that supports it; browser extension policies and supported manifest versions still apply. `--detached` cannot install session extensions. Use a dedicated profile rather than installing over an existing extension with the same ID.

Extensions are installed in the specified order before navigation to the requested URL, so content scripts can run on the first load. A failed install fails startup instead of silently opening the page without the extension. Launch info includes `extensions: [{source, id}]`; `--dump` shows resolved source paths without reading or extracting packages. Library launches accept `extensions: ['./my-extension', './theme.zip']`.

### Calling WebMCP tools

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

## tracing

### Launch and record together

```powershell
surf localhost:5173 --trace --reload
surf localhost:5173 --trace ./trace.msgpack.br --reload
surf localhost:5173 --app --performance --trace ./game.msgpack.br --duration 15000
```

Bare `--trace` (or `--trace=`) chooses a unique `tempy.temporaryFile({extension: 'msgpack.br'})` path in the OS temporary directory. The recording and saved-output messages print its full path. Surf retains both completed files after the browser/session closes; normal OS temporary-file cleanup can still remove it later. `--trace <path>` or `--trace=<path>` selects an explicit output stem or either pair filename; neither member is ever overwritten.

When placing the URL after `--trace`, use `--url` so it is not interpreted as the optional output path; alternatively put the positional URL before `--trace`. `--dump` shows the resolved output path without creating a file. The separate `surf trace` command retains its existing working-directory default when `--output` is omitted.

- Enter saves the trace and leaves the coupled browser open. Press Enter again to start a new recording.
- Ctrl+C saves the trace **before** closing the browser.
- `--duration` is in milliseconds; reaching it saves the trace but does not close the browser.
- Buffer exhaustion also stops and saves recording.
- `--title-updates` defaults to true for both launch-time tracing and `surf trace`. In an interactive terminal, ANSI title sequences show `42.3% 2m 7s slop.gallery`. Elapsed recording time updates every second; buffer fill updates on Chromium’s reports (every five seconds). The hostname comes from the selected page URL when recording starts (omitted for URLs without a hostname). While saving, the title freezes at the final recording duration. The previous title is restored once Chromium has finalized the recording, or on failure. Redirected stderr stays escape-free. Disable with `--title-updates=false`; without tracing it has no effect.
- Closing the browser window during recording cannot flush its in-memory trace. Stop recording first; Surf reports a failure and removes partial output if the connection is lost.

### Attach to a running browser

```powershell
surf trace --port 9222
surf trace --port 9222 --output ./trace.msgpack.br --duration 10000 --reload
```

`surf trace` never closes the browser. In an interactive terminal, Enter saves and another Enter starts a fresh recording; Ctrl+C saves and detaches. Without an interactive terminal, it exits after one recording. The optional duration stops each recording. Launch-time `--trace` cannot be combined with `--background` or `--detached`; use this separate command instead.

The trace is browser-wide. Console events and optional reload belong to the first page target, or the page selected with `surf trace --target-id <id>`. The default trace buffer is 4,000,000,000 bytes; change it with `--buffer`.

### Repeated recordings

In an interactive terminal, both launch-time tracing and `surf trace` stay ready for another recording:

- Enter while recording stops and saves it.
- Enter while finalizing queues **one** restart; repeated presses coalesce. The restart begins as soon as Chromium releases the tracing session, even while the previous trace is still downloading/compressing.
- Enter while idle starts the next recording immediately (after any configured `--trace-delay`).
- Ctrl+C cancels a queued restart, stops an active recording, and waits for all pending saves before closing the owned browser or detaching.
- `--exit-after-trace` remains single-shot and ignores queued restarts. Non-interactive sessions also record only once.

Each recording gets a new UUID, console collection, buffer, duration timer, and terminal-title timer. Categories/presets, reload, delay, and duration apply to every recording; `--trace-start manual` gates only the first recording.

Bare `--trace` chooses a fresh tempy output for each recording. With an explicit stem, the first recording keeps the exact path; subsequent recordings use `game2.*`, `game3.*`, skipping existing pairs and reservations without overwriting anything. Default attachment filenames remain `trace.*`, `trace2.*`.

The library's `recordBrowserTrace()` remains single-shot by default. Opt into interactive repetition with `repeat: true`; it returns the last saved sidecar after exiting. `TraceRecorder.readyForNext` resolves when Chromium has finalized the stream, before `finished` resolves; the browser must remain connected until outstanding downloads finish.

### Context menu controls

```powershell
surf localhost:5173 --trace --surf-controls
```

`--surf-controls` loads a small MV3 extension into the launched browser that adds **Stop trace** and **End session** to the right-click menu. **Stop trace** acts like Enter in the terminal: while recording it stops and saves; afterward the item reads **Start trace** and starts the next recording (also the first one with `--trace-start manual`). **End session** acts like Ctrl+C: it saves an active recording, then closes the browser. With `--exit-after-trace`, where both keys end the session, only **End session** is shown. The extension reaches Surf through a token-protected WebSocket on 127.0.0.1 and is deleted with the session. Since menu clicks replace Enter, repeated recordings also work without an interactive terminal. It requires launch-time `--trace` and uses the same session installer as `--extension`; you can use both together.

### Saving and finalization timeouts

Enter requests a stop, but Chromium must still finalize its trace stream before Surf can download it. The old fixed 30-second wait could discard a recording even with plenty of buffer space remaining. Buffer fill is not export progress.

`--trace-stop-timeout <milliseconds>` defaults to 900,000 (fifteen minutes). It bounds the stop request plus the wait for Chromium's completion event, and separately each stream read. It overrides the ordinary CDP command timeout for these operations; it does not limit recording duration or local compression. Set it to 0 to disable these deadlines. Both launch-time tracing and `surf trace` support it.

Surf prints the finalization, download, and compression stages, with elapsed-time reminders every ten seconds while waiting for Chromium. Keep the browser open until the saved-files message. A disconnected browser still fails promptly. With a disabled deadline, a stalled browser can wait indefinitely; closing it abandons the recording. Timeout/disconnection cleanup removes partial outputs, so increase the limit **before** recording, not after a failed save.

### Two-file trace format

Each recording produces:

- **`<name>.pftrace.br`**: the original Perfetto protobuf, Brotli-compressed without conversion.
- **`<name>.msgpack.br`**: Surf's console events and metadata in a versioned MessagePack/Brotli sidecar. This replaces the old combined format: the sidecar has **no `traceEvents` array**.

Surf downloads CDP's gzip stream to a temporary protobuf file, then compresses both outputs concurrently at Brotli quality 6. Console entries are encoded incrementally. No traceconv download/execution or intermediate JSON/MessagePack files are needed at runtime.

The sidecar schema is exported as `TraceSidecar`:

```ts
{
  formatVersion: 1,
  consoleEvents: [...],
  metadata: {
    RecordingId: 'UUID',
    RecordingStartedAt: 'UTC ISO timestamp',
    RecordingStoppedAt: 'UTC ISO timestamp',
    // Browser/V8 versions, categories, collector metadata,
    // TraceDataLossOccurred, DroppedConsoleEvents, …
  },
  perfetto: {
    file: 'game.pftrace.br', // sibling filename
    compression: 'brotli',
    sha256: '...', // SHA-256 of the DECOMPRESSED protobuf
    uncompressedBytes: 123456,
  },
}
```

The UUID lives in the sidecar; Surf leaves the protobuf untouched. The hash links the sidecar to its exact native trace and detects accidental mismatches. Keep both files together. The sidecar's final descriptor waits for Perfetto compression to finish, while console encoding/compression runs concurrently.

Recording timestamps are wall-clock bounds sampled before requesting capture start/stop, not substitutes for Perfetto's native clock snapshots. CDP console parameters retain their original timestamps. Console capture remains capped at 100,000 events. Windows/Linux command lines are discovered automatically; `surf trace --user-data-dir` can select the profile whose experimental flags are recorded.

An output stem (`game`) or either filename (`game.msgpack.br`, `game.pftrace.br`) selects the same pair. Without `--output`, attachment chooses `trace.*`, `trace2.*`, etc., skipping pairs with either existing member or a reservation. Bare launch-time `--trace` still uses tempy.

Both files finish writing before publication. Each file is published atomically without overwriting; the pair cannot be atomic. Perfetto is published first, then the **sidecar last as the completion marker**. If the second publication fails, Surf rolls back its newly published Perfetto file. Normal failures remove locks/partials. A hard crash can leave an orphaned Perfetto file or stale `.lock`/`.partial` files; remove them only after confirming the recorder is no longer running.

Library `stop()`/`finished` and `recordBrowserTrace()` still return the **sidecar path**, after both files are published. Exported `traceOutputPaths(pathOrStem)` returns `{path, perfettoPath}`; `path` is the sidecar. `--dump` reports both as `trace` and `tracePerfetto`.

Decompress `.pftrace.br` to `.pftrace` before opening it in Perfetto UI. Surf's sidecar is not automatically loaded into that UI. Temporary disk space is needed for the raw protobuf and compressed outputs, but not converted JSON.

The attachment CLI's `--cache-folder` and recording library's `cacheFolder` option were removed with traceconv. Launch-time `--cache-folder` remains for icons and background-session logs. Surf no longer counts decoded browser events; empty native streams fail, and nonempty protobuf is preserved without conversion.

### Categories and presets

Without `--trace-preset`, Surf requests these standard categories (four Chromium categories plus two Surf collectors):

```text
blink.user_timing
devtools.timeline
loading
toplevel
surf.console
surf.browser_metadata
```

They provide user timing marks/measures, the basic DevTools timeline, loading, and top-level task activity, without opting into detailed CPU profiling or GPU diagnostics.

| Preset | Purpose |
| --- | --- |
| `webgpu_game` | The original 25 Chromium categories, plus Surf collectors: WebGPU/Dawn, graphics and frame presentation, input latency, V8 CPU profiling, and scheduling. |
| `network` | Network-stack and resource-loading diagnostics, service workers/cache storage, and JavaScript timeline/stack context for API handling. |

```powershell
surf localhost:5173 --trace ./game.msgpack.br --trace-preset webgpu_game
surf trace --port 9222 --trace-preset network
surf trace --port 9222 --trace-preset webgpu_game --trace-preset network
```

Supplying any presets **replaces** the standard list. Repeating the flag merges only the selected presets and removes duplicate categories, preserving first-occurrence order. Unknown names are rejected before launching or connecting. On the launch command, `--trace-preset` requires `--trace`. Use `--dump --trace ./trace.msgpack.br` with optional presets to inspect the resolved `traceCategories`.

The `network` preset requests:

```text
blink.resource
blink.user_timing
CacheStorage
devtools.timeline
disabled-by-default-devtools.timeline
disabled-by-default-devtools.timeline.stack
loading
net
net.stream
netlog
network.scheduler
ServiceWorker
v8.execute
surf.console
surf.browser_metadata
```

Chromium describes `netlog` as network-stack events covering HTTP, TLS, DNS, connections, and sockets in its [category registry](https://chromium.googlesource.com/chromium/src/+/main/base/trace_event/builtin_categories.h). This is a browser trace, **not** a HAR export, packet capture, or complete request/response-body archive. Available events depend on the browser version and workload. The preset does not enable `disabled-by-default-netlog.sensitive`, but traces can still contain URLs and application data; review them before sharing.

Saved metadata records the deduplicated `TracePresets` (empty for the standard list) and the requested `TraceCategories`. The browser-only subset is recorded as `ChromiumTraceCategories`.

### Surf collector categories

These are Surf categories, not Chromium instrumentation categories. Surf uses them to enable its own collectors and removes them from the `Tracing.start` category filter. Both are explicitly included in the standard list and every preset, and deduplicated when presets are merged.

| Category | Collector |
| --- | --- |
| `surf.console` | Selected-page `Runtime.consoleAPICalled` (all console methods, not just `console.log`), `Runtime.exceptionThrown`, and `Log.entryAdded`. |
| `surf.browser_metadata` | Browser command line and persisted experimental flags/custom values, when discoverable. |

Console records stay in the existing `consoleEvents` array, now tagged with `cat: 'surf.console'`. The 100,000-event cap and dropped-event counter are unchanged. Browser metadata stays in `metadata.CommandLine` and `metadata.BraveFlags`. Core recording metadata (browser/V8 versions, category selection, trace format, data-loss status) is always recorded; it is not a separate optional collector.

### Category overrides and recording lifecycle

`--trace-category <category>` and `--trace-exclude <category>` are repeatable. Surf first selects the standard list or merged presets, then adds categories, then removes exclusions. Exclusions always win, regardless of flag order. Names are exact and case-sensitive; wildcards, comma-separated lists, and unknown `surf.*` categories are rejected. At least one Chromium category must remain: an empty CDP inclusion list would enable browser defaults rather than disable them.

```powershell
surf localhost:5173 --trace --trace-preset webgpu_game --trace-category netlog --trace-exclude surf.console
surf localhost:5173 --trace --trace-start manual --duration 15000 --exit-after-trace
surf trace --port 9222 --trace-delay 5000 --duration 10000
```

- `--trace-start immediate|manual` defaults to immediate. Manual mode requires an interactive terminal: Enter starts recording, then a subsequent Enter saves it.
- `--trace-delay <milliseconds>` postpones recording after browser launch/attachment. Combined with manual mode, the delay starts after Enter.
- Ctrl+C while waiting cancels without creating an output file. A coupled browser is closed; an attached browser stays open.
- `--duration` measures recording time, excluding the start gate and recorder setup. Optional `--reload` happens after recording starts.
- `--exit-after-trace` closes the owned browser after saving, including Enter, duration, or buffer exhaustion. It is launch-only; `surf trace` never owns or closes the attached browser.

On the launch command, all these options require `--trace`. Category overrides and start/delay controls also work with `surf trace`. Excluding `surf.console` disables console collection; excluding `surf.browser_metadata` disables command-line/experimental-flag collection without removing core recording metadata.

## live logs

Print live browser events to stdout without needing a trace:

```powershell
surf slop.gallery --app --print-log console --print-log network
surf trace --port 9222 --print-log console --print-log network
```

The repeatable array accepts `console` and `network`; duplicates are removed and unknown categories rejected. It is empty by default.

- **console**: console API messages (including warnings/errors) and uncaught exceptions. Primitive arguments are printed as text; objects use Chromium's shallow previews/descriptions without evaluating getters or fetching entire object graphs.
- **network**: request methods/URLs, response statuses, redirects, failed requests, and WebSocket connection URLs. It does not dump headers, bodies, or WebSocket frames.

```text
[console] log: ready 42
[network] GET https://example.com/api
[network] 200 GET https://example.com/api
```

All selected events go to **stdout**, including console errors. Surf's own status/errors stay on stderr; the existing launch-info JSON is also on stdout, so opting into logging makes stdout a mixed human-readable stream. Terminal control characters in page messages are escaped.

Logging follows the first page and its CDP-reported frame traffic across navigation; `surf trace --target-id` selects another page. It does not separately attach to other tabs, workers, or out-of-process iframe targets. When launching, Surf starts at `about:blank` (`data:,` with `--app`, since Chromium only opens app windows for web URLs), enables logging, then navigates to your URL so initial navigation and startup messages are captured (`--grant` uses the same deferred navigation). `--dump` shows this initial argument and the final `navigateTo` URL. Attachment only observes requests from that point onward; Chromium may replay buffered console messages when enabled.

Printing is independent of trace categories: excluding `surf.console` does not disable console printing, and printing does not enable trace collectors. Logging continues while traces finalize/save and between repeated recordings.

`--background` and `--detached` are incompatible because Surf would no longer be attached to your stdout. Use a coupled browser, or attach with `surf trace --port …`. Library launch/attachment options accept `printLog: ['console', 'network']`.

## better taskbar icons

`--app --better-icon` supports Windows with PowerShell 7 and an HTTP(S) launch URL.

- Discovers page and web-app-manifest icons, preferring SVG and high-resolution sources.
- Selects media-qualified icons and renders SVG color-scheme rules using the Windows **system/taskbar** theme.
- Produces a multi-resolution ICO, including exact 32 px and DPI-scaled sizes.
- Uses an isolated, headless browser for SVG rendering; external SVG resources are blocked.
- Caches icons for 24 hours by URL and theme.
- Applies icons only to the owned browser PID's unambiguous app window; never guesses by focus or title.
- Reapplies native icons if Chromium replaces them, and releases the handles on shutdown.

Icon failures do not prevent launching. The launch site's icon stays fixed across navigation and theme changes; relaunch to refresh it. Discovery uses unauthenticated HTTP rather than browser cookies or page JavaScript. Existing pinned shortcuts and taskbar grouping can still affect the displayed icon. Multiple matching windows are deliberately rejected.

## cache

Override with `--cache-folder`. Defaults:

- Windows: `%LOCALAPPDATA%/surf`
- macOS: `~/Library/Caches/surf`
- Linux: `${XDG_CACHE_HOME:-~/.cache}/surf`

Icons, the converter, and background session logs live here; disposable browser profiles do not.

## library

```ts
import {launchBackground, launchBrowser, TraceRecorder} from 'surf'

await using session = await launchBrowser({
  url: 'http://localhost:5173',
  app: true,
  performance: true,
})
console.log(session.info)
await session.exited
// Async disposal closes the owned browser and removes its throwaway profile.
```

`session.close()` performs the same idempotent cleanup. Direct library sessions should be closed or scoped with `await using`; CLI signal handling is not installed by `launchBrowser`.

`launchBackground(options)` resolves to the same launch information plus a log path and leaves the background worker responsible for cleanup. `TraceRecorder` offers `start()`, `stop()`, `finished`, and async disposal for recording an existing Puppeteer browser connection. `recordBrowserTrace(options)` exposes the interactive/timed attach workflow.

`launchDetached({url, app: true})` is the worker-free alternative for startup apps. It submits the browser launch request and returns `DetachedInfo`; it has no session handle or disposal requirement. Without `userDataDir`, the browser chooses its normal data directory. The returned `spawnedPid` may be a short-lived handoff process, not the process hosting the window.

Both `TraceRecorder` and `recordBrowserTrace` accept `tracePreset: ['webgpu_game', 'network']`. Omit it or pass an empty array for standard categories. `TracePreset`, `tracePresets`, `standardTraceCategories`, and `resolveTraceCategories()` are exported for inspecting the hardcoded configuration.

Both recording APIs accept repeatable category overrides as arrays: `traceCategory` and `traceExclude`. `resolveTraceCategories(presets, additions, exclusions)` exposes the same resolution rules. `recordBrowserTrace` additionally accepts `traceStart: 'manual'` and `traceDelay` in milliseconds (type `TraceStartOptions`). It returns the saved path, or `undefined` when cancelled before recording; interruption sets `process.exitCode`.

Recordings now produce a native `.pftrace.br` and a versioned `.msgpack.br` sidecar. The saved/finished return value remains the sidecar path. `traceOutputPaths(output)` resolves `{path, perfettoPath}` from a stem or either filename. `TraceSidecar` and `BrowserConsoleEvent` are exported for consumers. The obsolete recording `cacheFolder` option was removed.

## development

Maintain README content in `docs/tldw` and package metadata in `package.json`. Do not edit `readme.md` directly. Run `bun run readme` (or `bun tldw`) to regenerate it. CI checks that the generated file is up to date.

The CLI follows `src/main.ts → makeCli.ts → command/mainCommand.ts → command/main.ts`, using Clerc's core and selected plugin packages. Browser ownership, profile cleanup, background and detached launching, icons, and tracing are separate modules.

```powershell
# Real headless-browser tests, including trace conversion and detachment
$env:SURF_TEST_BROWSER = 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe'
bun test

# Additionally open a brief app window and verify its native icon
$env:SURF_TEST_NATIVE = '1'
bun test
```

Default tests do not launch a browser or download Perfetto. The native helper compilation test runs on Windows when PowerShell is available. Browser-backed integration tests are opt-in.

### setting up

```sh
git clone git@github.com:Jaid/surf.git
cd surf
bun install
```

### linting

```sh
bun run lint
```

### type checking

```sh
bun run typecheck
```

### testing

```sh
bun run test
```

## license

[MIT License](https://github.com/Jaid/surf/raw/HEAD/license.txt)<br>
Copyright © 2026, Jaid \<jaid.jsx@gmail.com> (https://github.com/jaid)

<!--
readme generated with tldw v9.9.0 from ./docs and ./docs/tldw
github.com/Jaid/tldw
-->
