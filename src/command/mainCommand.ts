import {defineCommand} from '@clerc/core'

import {parseEvalCompiler} from '../browser/evalCompiler.ts'
import {defaultEvalTiming, evalTimings, parseEvalTiming} from '../browser/evalTiming.ts'
import {toolCallDefaults} from '../webmcp/toolCalls.ts'
import {printLogFlag} from './printLogFlag.ts'
import {traceControlFlags} from './traceControlFlags.ts'
import {tracePresetFlag} from './tracePresetFlag.ts'

// Clerc passes an empty string for a missing value. Only an explicit zero should disable a deadline.
const milliseconds = (value: string) => (value.trim() ? Number(value) : Number.NaN)
// Defer these defaults to resolveOptions so an explicitly supplied switch can be validated even when false.
const switchDefault = (effective: boolean) => Object.assign((): undefined => {}, {display: String(effective)})
const mainCommand = defineCommand({
  name: '',
  description: 'Launch Chromium windows or managed browser sessions',
  parameters: ['[url]', '--', '[browser arguments...]'],
  flags: {
    url: {
      type: String,
      description: 'URL (alternative to the positional URL)',
    },
    executableFile: {
      type: String,
      short: 'e',
      description: 'Browser executable; otherwise BROWSER or auto-detection',
    },
    background: {
      type: Boolean,
      short: 'b',
      default: false,
      description: 'Return after startup; a background worker owns the browser and cleanup',
    },
    detached: {
      type: Boolean,
      short: 'd',
      default: false,
      description: 'Spawn and exit without a worker; uses the browser’s normal data directory unless specified',
    },
    app: {
      type: Boolean,
      default: false,
      description: 'Chromeless app window (--app), not fullscreen',
    },
    kiosk: {
      type: Boolean,
      default: false,
      description: 'Fullscreen kiosk window',
    },
    userDataDir: {
      type: String,
      short: 'u',
      description: 'Persistent data directory; omitted means temporary, or browser default with --detached',
    },
    downloadFolder: {
      type: String,
      description: 'Save downloads to this folder without asking; requires a temporary profile',
    },
    extension: {
      type: [String],
      description: 'Install a local .crx, .zip or unpacked extension folder before opening the URL; repeat for multiple extensions',
    },
    profile: {
      type: String,
      default: 'Default',
      description: 'Profile directory name within the user data directory',
    },
    performance: {
      type: Boolean,
      default: false,
      description: 'High-performance GPU/rasterization and foreground scheduling flags',
    },
    port: {
      type: Number,
      description: 'Loopback CDP port; managed default 0, detached disabled unless supplied',
    },
    grant: {
      type: [String],
      description: 'Grant a permission like local-network to the URL’s origin before loading; repeat to combine',
    },
    eval: {
      type: String,
      description: 'Run inline JavaScript or TypeScript in the launch tab at the selected --eval-timing',
    },
    evalAlways: {
      type: Boolean,
      default: switchDefault(false),
      description: 'Repeat the page script on each full reload of the launch tab',
    },
    evalCompiler: {
      type: parseEvalCompiler,
      description: 'Compiler for --eval and --eval-file: babel (default) or false to run unmodified JavaScript',
    },
    evalFile: {
      type: String,
      description: 'Run a local JavaScript or TypeScript file in the launch tab instead of --eval',
    },
    evalTiming: {
      type: parseEvalTiming,
      description: `When to run --eval or --eval-file: ${evalTimings.join(', ')} (default: ${defaultEvalTiming})`,
    },
    tool: {
      type: [String],
      description: 'Run a WebMCP tool by name, JSON5 {name, args?} object or array of those objects; repeat to append calls in order',
    },
    toolCallsRequired: {
      type: Boolean,
      default: switchDefault(toolCallDefaults.toolCallsRequired),
      description: 'Fail the run if a WebMCP chain fails; set false to log the failure without a nonzero exit code',
    },
    toolObjective: {
      type: Boolean,
      default: switchDefault(toolCallDefaults.toolObjective),
      description: 'Close the session after the WebMCP chain finishes, fails or times out',
    },
    toolCallsAlways: {
      type: Boolean,
      default: switchDefault(toolCallDefaults.toolCallsAlways),
      description: 'Repeat the WebMCP chain on each full reload of the launch tab',
    },
    toolCallTimeout: {
      type: milliseconds,
      description: `Execution timeout per WebMCP invocation in milliseconds (default ${toolCallDefaults.toolCallTimeout}; 0 disables)`,
    },
    toolChainTimeout: {
      type: milliseconds,
      description: `Timeout for each WebMCP chain from page discovery or reload in milliseconds (default ${toolCallDefaults.toolChainTimeout}; 0 disables)`,
    },
    betterIcon: {
      type: Boolean,
      default: false,
      description: 'Theme-aware, high-resolution app icon (Windows, HTTP(S), --app)',
    },
    cacheFolder: {
      type: String,
      description: 'Cache for icons and background session logs',
    },
    timeout: {
      type: Number,
      default: 30_000,
      description: 'Managed browser startup timeout in milliseconds',
    },
    trace: {
      type: String,
      description: 'Record a .pftrace.br + .msgpack.br pair; optional path/stem, otherwise tempy',
    },
    printLog: printLogFlag,
    tracePreset: tracePresetFlag,
    ...traceControlFlags,
    surfControls: {
      type: Boolean,
      default: false,
      description: 'Add Stop trace (and Start trace) to the browser’s context menu, acting like Enter',
    },
    exitAfterTrace: {
      type: Boolean,
      default: false,
      description: 'After saving the trace, close the owned browser and exit',
    },
    buffer: {
      type: Number,
      default: 4_000_000_000,
      description: 'Trace buffer size in bytes',
    },
    reload: {
      type: Boolean,
      default: false,
      description: 'Reload the page after tracing begins',
    },
    duration: {
      type: Number,
      description: 'Stop tracing after this many milliseconds',
    },
    dump: {
      type: Boolean,
      default: false,
      description: 'Print launch plan as JSON without launching or creating profiles',
    },
  },
// eslint-disable-next-line typescript/no-misused-promises
}, async context => {
  const {run} = await import('./main.ts')
  await run(context)
})

export default mainCommand
