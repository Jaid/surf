import {BrowserSession} from './browser/BrowserSession.ts'

export {BrowserSession} from './browser/BrowserSession.ts'
export type {EvalCompiler} from './browser/evalCompiler.ts'
export {evalTimings} from './browser/evalTiming.ts'
export type {EvalTiming} from './browser/evalTiming.ts'
export {launchBackground} from './browser/launchBackground.ts'
export type {BackgroundInfo} from './browser/launchBackground.ts'
export {launchDetached} from './browser/launchDetached.ts'
export type {DetachedInfo, DetachedLaunchOptions} from './browser/launchDetached.ts'
export {normalizeUrl} from './browser/options.ts'
export type {LaunchOptions} from './browser/options.ts'
export {resolveExecutable} from './browser/resolveExecutable.ts'

export const launchBrowser = (options?: import('./browser/options.ts').LaunchOptions) => BrowserSession.launch(options)
export default launchBrowser

export type {InstalledExtension} from './extensions/SessionExtensions.ts'
export type {PrintLogCategory} from './log/categories.ts'
export {printLogCategories} from './log/categories.ts'
export {resolveTraceCategories, splitTraceCategories, standardTraceCategories, surfTraceCategories, tracePresets} from './trace/categories.ts'
export type {TracePreset} from './trace/categories.ts'

export {recordBrowserTrace} from './trace/recordBrowserTrace.ts'

export {traceOutputPaths} from './trace/TraceOutput.ts'
export {TraceRecorder} from './trace/TraceRecorder.ts'

export type {TraceOptions} from './trace/TraceRecorder.ts'
export type {TraceStartOptions} from './trace/waitForTraceStart.ts'
export type {BrowserConsoleEvent, TraceSidecar} from './trace/writeTracePair.ts'
export type {ToolCall} from './webmcp/toolCalls.ts'
