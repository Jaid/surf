import type mainCommand from './mainCommand.ts'
import type {CommandHandler} from '@clerc/core'

import {temporaryFile} from 'tempy'

import {BrowserSession} from '../browser/BrowserSession.ts'
import {launchBackground} from '../browser/launchBackground.ts'
import {detachedArguments, launchDetached, resolveDetachedOptions} from '../browser/launchDetached.ts'
import {browserArguments, defersNavigation, integer, resolveOptions, validateExtensionArgs} from '../browser/options.ts'
import {resolveExecutable} from '../browser/resolveExecutable.ts'
import {SurfControls} from '../controls/SurfControls.ts'
import {StopRequest} from '../lib/StopRequest.ts'
import {resolveTraceCategories} from '../trace/categories.ts'
import {resolveTraceStopTimeout} from '../trace/finishTracing.ts'
import {recordTraceSeries} from '../trace/recordTraceSeries.ts'
import {traceOutputPaths} from '../trace/TraceOutput.ts'
import {requireTraceInput, validateTraceStart} from '../trace/waitForTraceStart.ts'
import {hasToolCallOverrides, resolveToolCalls} from '../webmcp/toolCalls.ts'

// eslint-disable-next-line typescript/no-misused-promises
export const run: CommandHandler<typeof mainCommand> = async context => {
  const {flags: {tool, ...flags}, parameters} = context
  if (context.rawParsed.parameters.length > 1 || flags.url !== undefined && parameters.url !== undefined) {
    throw new Error('Supply one URL, either positionally or with --url.')
  }
  if (flags.background && flags.detached) {
    throw new Error('Choose --background (supervised by a Surf worker) or --detached (no worker), not both.')
  }
  if (flags.printLog.length && (flags.background || flags.detached)) {
    throw new Error('--print-log requires a coupled browser, not --background or --detached.')
  }
  const traceOutput = flags.trace === undefined ? undefined : traceOutputPaths(flags.trace || temporaryFile({extension: 'msgpack.br'})).path
  if (flags.detached && traceOutput) {
    throw new Error('--trace cannot be combined with --detached.')
  }
  if (flags.background && traceOutput) {
    throw new Error('--trace cannot be combined with --background. Use surf trace --port <port> to record a background browser.')
  }
  if (!traceOutput && flags.tracePreset.length) {
    throw new Error('--trace-preset requires --trace.')
  }
  if (!traceOutput && (flags.traceCategory.length || flags.traceExclude.length || flags.traceStart !== undefined || flags.traceDelay !== undefined || flags.traceStopTimeout !== undefined || flags.exitAfterTrace || flags.surfControls)) {
    throw new Error('Trace category, start, delay, stop timeout, exit, and Surf controls options require --trace.')
  }
  const traceStopTimeout = resolveTraceStopTimeout(flags.traceStopTimeout)
  validateTraceStart(flags)
  const traceCategories = traceOutput ? resolveTraceCategories(flags.tracePreset, flags.traceCategory, flags.traceExclude) : undefined
  if (!traceOutput && (flags.reload || flags.duration !== undefined)) {
    throw new Error('--reload and --duration require --trace.')
  }
  if (flags.duration !== undefined) {
    integer(flags.duration, 'duration', 1, 2_147_483_647)
  }
  integer(flags.buffer, 'buffer', 1, 2_147_483_647 * 1024)
  const input = {
    ...flags,
    url: flags.url ?? parameters.url,
    args: parameters.browserArguments,
    extensions: flags.extension,
    toolCalls: tool.flatMap(resolveToolCalls),
  }
  const options = flags.detached ? resolveDetachedOptions(input) : resolveOptions(input)
  if (flags.surfControls) {
    validateExtensionArgs(options.args)
  }
  if (!options.toolCalls.length && hasToolCallOverrides(flags)) {
    throw new Error('--tool-calls-required, --tool-calls-always, --tool-objective, --tool-call-timeout and --tool-chain-timeout require at least one call from --tool.')
  }
  if (flags.dump) {
    const executable = await resolveExecutable(options.executableFile)
    const plan = flags.surfControls ? {
      ...options,
      extensions: [...options.extensions, '<surf-controls-extension>'],
    } : options
    console.log(JSON.stringify({
      executable,
      args: flags.detached ? detachedArguments(options, input.port !== undefined) : browserArguments(plan, options.userDataDir ?? '<temporary-user-data-dir>'),
      temporary: !flags.detached && !options.userDataDir,
      background: flags.background,
      detached: flags.detached,
      betterIcon: options.betterIcon,
      printLog: options.printLog,
      grant: options.grant,
      eval: options.eval,
      evalAlways: options.evalAlways,
      evalCompiler: options.evalCompiler,
      evalFile: options.evalFile,
      evalTiming: options.evalTiming,
      extensions: plan.extensions,
      toolCalls: options.toolCalls,
      toolCallsRequired: options.toolCalls.length ? options.toolCallsRequired : undefined,
      toolCallsAlways: options.toolCalls.length ? options.toolCallsAlways : undefined,
      toolObjective: options.toolCalls.length ? options.toolObjective : undefined,
      toolCallTimeout: options.toolCalls.length ? options.toolCallTimeout : undefined,
      toolChainTimeout: options.toolCalls.length ? options.toolChainTimeout : undefined,
      downloadFolder: options.downloadFolder,
      navigateTo: defersNavigation(plan) ? options.url : undefined,
      trace: traceOutput,
      tracePerfetto: traceOutput ? traceOutputPaths(traceOutput).perfettoPath : undefined,
      traceCategories,
      titleUpdates: flags.titleUpdates,
      traceStopTimeout: traceOutput ? traceStopTimeout : undefined,
      traceStart: traceOutput ? flags.traceStart ?? 'immediate' : undefined,
      traceDelay: traceOutput ? flags.traceDelay ?? 0 : undefined,
      exitAfterTrace: flags.exitAfterTrace,
      surfControls: flags.surfControls,
    }, null, 2))
    return
  }
  if (flags.detached) {
    console.log(JSON.stringify(await launchDetached(input)))
    return
  }
  if (flags.background) {
    console.log(JSON.stringify(await launchBackground(options)))
    return
  }
  requireTraceInput(flags)
  using stop = new StopRequest
  await using controls = flags.surfControls ? await SurfControls.create() : undefined
  await using session = await BrowserSession.launchSupervised(controls ? {
    ...options,
    extensions: [...options.extensions, controls.folder],
  } : options)
  using _endListener = controls?.on('end', () => stop.stop(130))
  controls?.showEnd(true)
  console.log(JSON.stringify(session.info))
  if (stop.code !== undefined) {
    process.exitCode = stop.code
    return
  }
  if (traceOutput) {
    const result = await recordTraceSeries(session.browser, {
      ...flags,
      controls,
      owned: true,
      repeat: true,
      traceOptions: index => ({
        output: index > 0 && !flags.trace ? temporaryFile({extension: 'msgpack.br'}) : traceOutput,
        numberOutput: index > 0 && Boolean(flags.trace),
        tracePreset: flags.tracePreset,
        traceCategory: flags.traceCategory,
        traceExclude: flags.traceExclude,
        buffer: flags.buffer,
        titleUpdates: flags.titleUpdates,
        traceStopTimeout,
        reload: flags.reload,
        userDataDir: session.userData.path,
        metadata: {SurfArguments: [session.executable, ...session.args]},
      }),
    }, Promise.race([session.outcome, stop.promise]))
    if (result.code !== undefined || flags.exitAfterTrace) {
      process.exitCode = result.code ?? 0
      return
    }
  }
  process.exitCode = await Promise.race([session.outcome, stop.promise])
}
