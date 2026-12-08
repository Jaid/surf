import type {ToolCallOptions} from '../webmcp/toolCalls.ts'
import type {LaunchOptions, ResolvedLaunchOptions} from './options.ts'

import fs from 'fs-extra'

import {spawnDetached} from '../process/spawnDetached.ts'
import {hasToolCallOverrides} from '../webmcp/toolCalls.ts'
import {hasPageEval, performanceArguments, resolveOptions} from './options.ts'
import {resolveExecutable} from './resolveExecutable.ts'

export type DetachedLaunchOptions = Omit<LaunchOptions, keyof ToolCallOptions | 'betterIcon' | 'cacheFolder' | 'eval' | 'evalAlways' | 'evalCompiler' | 'evalFile' | 'evalTiming' | 'extensions' | 'timeout'>

export const resolveDetachedOptions = (input: DetachedLaunchOptions = {}) => {
  // Also reject incompatible options from JavaScript callers rather than ignoring them.
  const options = input as LaunchOptions
  if (hasPageEval(options) || options.evalAlways !== undefined || options.evalTiming !== undefined || options.evalCompiler !== undefined) {
    throw new Error('--eval and --eval-file require a managed session with a connection to the page. Use --background instead of --detached.')
  }
  if (options.extensions?.length) {
    throw new Error('--extension requires a managed session to install extensions and clean up their files. Use --background instead of --detached.')
  }
  if (options.printLog?.length) {
    throw new Error('--print-log requires a coupled browser.')
  }
  if (options.grant?.length) {
    throw new Error('--grant requires a managed session, since permissions are granted over CDP.')
  }
  if (options.downloadFolder !== undefined) {
    throw new Error('--download-folder requires a managed session, since it is seeded into the temporary profile.')
  }
  if (options.betterIcon) {
    throw new Error('Detached launches do not support --better-icon. Use a managed session instead.')
  }
  const resolved = resolveOptions(input)
  if (resolved.toolCalls.length || hasToolCallOverrides(options)) {
    throw new Error('--tool and its options require a managed session, since detached launches have no connection to the page.')
  }
  return resolved
}

export const detachedArguments = (options: ResolvedLaunchOptions, enableDebugging = false) => [
  '--new-window',
  ...options.userDataDir ? [`--user-data-dir=${options.userDataDir}`] : [],
  `--profile-directory=${options.profile}`,
  ...enableDebugging ? [`--remote-debugging-port=${options.port}`, '--remote-debugging-address=127.0.0.1'] : [],
  ...performanceArguments(options),
  ...options.args,
  ...options.kiosk ? ['--kiosk'] : [],
  options.app ? `--app=${options.url}` : options.url,
]

export type DetachedInfo = {
  executable: string
  mode: 'detached'
  spawnedPid: number
  temporary: false
  url: string
  userDataDir?: string
}

/** Submit a launch request; Chromium may hand it off to an existing browser. */
export const launchDetached = async (input: DetachedLaunchOptions = {}): Promise<DetachedInfo> => {
  const options = resolveDetachedOptions(input)
  const executable = await resolveExecutable(options.executableFile)
  if (options.userDataDir) {
    await fs.mkdir(options.userDataDir, {recursive: true})
  }
  const spawnedPid = await spawnDetached([executable, ...detachedArguments(options, input.port !== undefined)])
  return {
    mode: 'detached',
    executable,
    spawnedPid,
    temporary: false,
    url: options.url,
    userDataDir: options.userDataDir,
  }
}
