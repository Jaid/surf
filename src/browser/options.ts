import type {PrintLogCategory} from '../log/categories.ts'
import type {ToolCallOptions} from '../webmcp/toolCalls.ts'
import type {EvalCompiler} from './evalCompiler.ts'
import type {EvalTiming} from './evalTiming.ts'

import {defaultCacheFolder, resolvePath} from '../lib/paths.ts'
import {resolvePrintLog} from '../log/categories.ts'
import {enableWebMcp, resolveToolCalls, toolCallDefaults} from '../webmcp/toolCalls.ts'
import {defaultEvalCompiler, parseEvalCompiler} from './evalCompiler.ts'
import {defaultEvalTiming, parseEvalTiming} from './evalTiming.ts'

export type LaunchOptions = ToolCallOptions & {
  app?: boolean
  args?: Array<string>
  betterIcon?: boolean
  cacheFolder?: string
  downloadFolder?: string
  eval?: string
  evalAlways?: boolean
  evalCompiler?: EvalCompiler
  evalFile?: string
  evalTiming?: EvalTiming
  executableFile?: string
  extensions?: ReadonlyArray<string>
  grant?: Array<string>
  kiosk?: boolean
  performance?: boolean
  port?: number
  printLog?: ReadonlyArray<PrintLogCategory>
  profile?: string
  timeout?: number
  url?: string
  userDataDir?: string
}

export const hasPageEval = (options: LaunchOptions) => options.eval !== undefined || options.evalFile !== undefined

export const normalizeUrl = (input = 'https://google.com') => {
  const value = input.trim()
  if (!value || /[\u{0}-\u{1F}]/u.test(value)) {
    throw new Error('URL must be nonempty and contain no control characters.')
  }
  const hasScheme = /^[a-z][\d+\-.a-z]*:/i.test(value)
  const hostWithPort = /^(?:localhost|[^/:]+\.[^/:]+):\d+(?:[#/?]|$)/i.test(value)
  const localHost = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?(?:[#/?]|$)/i.test(value)
  const url = new URL(hasScheme && !hostWithPort ? value : `${localHost ? 'http' : 'https'}://${value}`)
  if (!['about:', 'brave:', 'chrome:', 'data:', 'edge:', 'file:', 'http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Unsupported browser URL protocol: ${url.protocol}`)
  }
  return url.href
}

export const integer = (value: number, name: string, min: number, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`)
  }
  return value
}

export const resolveGrant = (permissions: ReadonlyArray<string> = [], url: string) => {
  for (const permission of permissions) {
    if (!/^[a-z]+(?:-[a-z]+)*$/.test(permission)) {
      throw new Error(`Invalid permission name ${JSON.stringify(permission)}. Use web permission names like local-network or loopback-network.`)
    }
  }
  if (permissions.length && !/^https?:/.test(url)) {
    throw new Error('--grant requires an HTTP(S) URL, since permissions are granted to its origin.')
  }
  return [...new Set(permissions)]
}

// These switches would invalidate ownership, window mode, or endpoint discovery.
const reservedArguments = /^(?:--?|\/)(?:user-data-dir|profile-directory|remote-debugging[^=]*|app|app-id|enable-background-mode|kiosk|new-window|no-startup-window|restore-last-session)(?:=|$)/i
export const validateExtensionArgs = (args: ReadonlyArray<string>) => {
  if (args.some(arg => /^--disable-extensions(?:-except)?(?:=|$)/.test(arg))) {
    throw new Error('--extension cannot be combined with --disable-extensions or --disable-extensions-except.')
  }
}
const resolveExtensions = (paths: unknown = []) => {
  if (!Array.isArray(paths)) {
    throw new TypeError('--extension targets must be supplied as an array of local paths.')
  }
  return [...new Set(Array.from(paths, (path: unknown) => {
    if (typeof path !== 'string' || !path.trim() || path.includes('\0')) {
      throw new Error('--extension expects one nonempty local path per occurrence.')
    }
    return resolvePath(path)
  }))]
}
export const resolveOptions = (options: LaunchOptions = {}) => {
  const url = normalizeUrl(options.url)
  const profile = options.profile ?? 'Default'
  if (!profile.trim() || profile !== profile.trim() || /[\u{0}-\u{1F}"*/:<>?\\|]/u.test(profile) || profile.endsWith('.')) {
    throw new Error('profile must be a directory name within the user data directory.')
  }
  if (options.app && options.kiosk) {
    throw new Error('Choose --app (chromeless window) or --kiosk (fullscreen), not both.')
  }
  if (options.eval !== undefined && (typeof options.eval !== 'string' || !options.eval.trim())) {
    throw new Error('--eval expects a nonempty script string.')
  }
  if (options.evalFile !== undefined) {
    if (options.eval !== undefined) {
      throw new Error('Choose --eval or --eval-file, not both.')
    }
    if (typeof options.evalFile !== 'string' || !options.evalFile.trim() || options.evalFile.includes('\0')) {
      throw new Error('--eval-file expects a nonempty local file path without NUL characters.')
    }
  }
  const evaluate = hasPageEval(options)
  if (options.evalAlways !== undefined && !evaluate) {
    throw new Error('--eval-always requires --eval or --eval-file.')
  }
  if (options.evalTiming !== undefined && !evaluate) {
    throw new Error('--eval-timing requires --eval or --eval-file.')
  }
  if (options.evalCompiler !== undefined && !evaluate) {
    throw new Error('--eval-compiler requires --eval or --eval-file.')
  }
  const evalCompiler = options.evalCompiler === undefined ? defaultEvalCompiler : parseEvalCompiler(options.evalCompiler)
  const evalTiming = options.evalTiming === undefined ? defaultEvalTiming : parseEvalTiming(options.evalTiming)
  if (options.betterIcon && (!options.app || process.platform !== 'win32' || !/^https?:/.test(url))) {
    throw new Error('--better-icon requires Windows, --app, and an HTTP(S) URL.')
  }
  if (options.downloadFolder !== undefined && options.userDataDir !== undefined) {
    throw new Error('--download-folder requires a temporary profile, since Surf never rewrites the preferences of a --user-data-dir. Persistent profiles keep the download location chosen in the browser’s settings.')
  }
  const args = options.args ?? []
  for (const arg of args) {
    if (!arg.startsWith('--') || /[\u{0}-\u{1F}]/u.test(arg) || reservedArguments.test(arg)) {
      throw new Error(`Unsupported browser argument ${JSON.stringify(arg)}. Use Surf options for lifecycle, profile, and window settings.`)
    }
  }
  const toolCalls = resolveToolCalls(options.toolCalls)
  if (options.toolObjective && !toolCalls.length) {
    throw new Error('--tool-objective requires at least one call from --tool.')
  }
  const extensions = resolveExtensions(options.extensions)
  if (extensions.length) {
    validateExtensionArgs(args)
  }
  return {
    ...options,
    evalAlways: evaluate ? options.evalAlways ?? false : undefined,
    evalCompiler: evaluate ? evalCompiler : undefined,
    evalFile: options.evalFile === undefined ? undefined : resolvePath(options.evalFile),
    evalTiming: evaluate ? evalTiming : undefined,
    extensions,
    printLog: resolvePrintLog(options.printLog),
    toolCalls,
    toolCallsAlways: options.toolCallsAlways ?? toolCallDefaults.toolCallsAlways,
    toolCallsRequired: options.toolCallsRequired ?? toolCallDefaults.toolCallsRequired,
    toolObjective: options.toolObjective ?? toolCallDefaults.toolObjective,
    toolCallTimeout: integer(options.toolCallTimeout ?? toolCallDefaults.toolCallTimeout, 'tool-call-timeout', 0, 2_147_483_647),
    toolChainTimeout: integer(options.toolChainTimeout ?? toolCallDefaults.toolChainTimeout, 'tool-chain-timeout', 0, 2_147_483_647),
    grant: resolveGrant(options.grant, url),
    url,
    profile,
    app: options.app ?? false,
    kiosk: options.kiosk ?? false,
    performance: options.performance ?? false,
    betterIcon: options.betterIcon ?? false,
    port: integer(options.port ?? 0, 'port', 0, 65_535),
    timeout: integer(options.timeout ?? 30_000, 'timeout', 1, 2_147_483_647),
    args: toolCalls.length ? enableWebMcp(args) : args,
    userDataDir: options.userDataDir === undefined ? undefined : resolvePath(options.userDataDir),
    downloadFolder: options.downloadFolder === undefined ? undefined : resolvePath(options.downloadFolder),
    cacheFolder: resolvePath(options.cacheFolder ?? defaultCacheFolder()),
  }
}

export type ResolvedLaunchOptions = ReturnType<typeof resolveOptions>

export const performanceArguments = (options: ResolvedLaunchOptions) => (options.performance ? [
  '--force-high-performance-gpu',
  '--force-gpu-rasterization',
  '--enable-zero-copy',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
] : [])

// Install observers and permissions before the page makes its first request or registers tools.
export const defersNavigation = (options: ResolvedLaunchOptions) => hasPageEval(options) || options.printLog.length > 0 || options.grant.length > 0 || options.toolCalls.length > 0 || options.extensions.length > 0

// Chromium ignores --app for non-web-safe schemes like about: and opens a regular tabbed window instead.
const appPlaceholderUrl = 'data:,'
const initialUrl = (options: ResolvedLaunchOptions) => {
  if (!defersNavigation(options)) {
    return options.url
  }
  // Even a fragment of the placeholder needs a new document for --eval.
  const placeholder = options.app ? appPlaceholderUrl : 'about:blank'
  return hasPageEval(options) && options.url.startsWith(`${placeholder}#`) ? 'data:,surf' : placeholder
}

export const browserArguments = (options: ResolvedLaunchOptions, userDataDir: string) => [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-mode',
  '--new-window',
  `--user-data-dir=${userDataDir}`,
  `--profile-directory=${options.profile}`,
  `--remote-debugging-port=${options.port}`,
  '--remote-debugging-address=127.0.0.1',
  ...performanceArguments(options),
  ...options.args,
  ...options.kiosk ? ['--kiosk'] : [],
  options.app ? `--app=${initialUrl(options)}` : initialUrl(options),
]
