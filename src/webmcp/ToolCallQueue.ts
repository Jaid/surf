import type {ResolvedLaunchOptions} from '../browser/options.ts'
import type {Page, WebMCPTool, WebMCPToolCallResult} from 'puppeteer-core'

import {addAbortListener} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'

import {logText, remoteText} from '../log/format.ts'

export type ToolCallPage = {
  execute: (tool: WebMCPTool, args: object, signal: AbortSignal) => Promise<Pick<WebMCPToolCallResult, 'errorText' | 'exception' | 'output' | 'status'>>
  page: Page
}
type QueueOptions = Pick<ResolvedLaunchOptions, 'toolCalls' | 'toolCallTimeout' | 'toolChainTimeout'>

const queueEnded = Symbol('WebMCP queue closed or superseded')
const abortAfter = (stop: AbortController, ms: number, message: string) => (ms ? setTimeout(() => stop.abort(new DOMException(message, 'TimeoutError')), ms) : undefined)
// CDP setup and tool execution need not settle on cancellation. Stop waiting locally as well as signaling the browser.
const untilAborted = async <T>(work: Promise<T>, signal: AbortSignal) => {
  const aborted = Promise.withResolvers<never>()
  using _listener = addAbortListener(signal, () => aborted.reject(signal.reason))
  return await Promise.race([work, aborted.promise])
}

export class ToolCallQueue {
  readonly ready: Promise<ToolCallPage>
  readonly results: Promise<Array<unknown>>
  private readonly stop = new AbortController

  /** One pass, with one deadline shared by page preparation, discovery and invocation. */
  constructor(page: Promise<ToolCallPage> | ToolCallPage, options: QueueOptions) {
    const chainTimer = abortAfter(this.stop, options.toolChainTimeout, `WebMCP tool chain timed out after ${options.toolChainTimeout} ms (--tool-chain-timeout).`)
    this.ready = untilAborted(Promise.resolve(page), this.stop.signal)
    this.results = this.run(options).finally(() => clearTimeout(chainTimer))
  }

  [Symbol.dispose]() {
    this.stop.abort(queueEnded)
  }

  private async invoke(execute: ToolCallPage['execute'], tool: WebMCPTool, args: object, timeout: number) {
    const {signal} = this.stop
    signal.throwIfAborted()
    const name = JSON.stringify(tool.name)
    const timer = abortAfter(this.stop, timeout, `WebMCP tool ${name} timed out after ${timeout} ms (--tool-call-timeout).`)
    try {
      return await untilAborted(execute(tool, args, signal), signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(`Could not invoke WebMCP tool ${name}: ${String(error)}`, {cause: error})
    } finally {
      clearTimeout(timer)
    }
  }

  private async run(options: QueueOptions) {
    const {signal} = this.stop
    const outputs: Array<unknown> = []
    try {
      const {page, execute} = await this.ready
      signal.throwIfAborted()
      if (page.isClosed() || !page.browser().connected) {
        return outputs
      }
      for (const {name, args = {}} of options.toolCalls) {
        const tool = await this.waitForTool(page, name)
        const result = await this.invoke(execute, tool, args, options.toolCallTimeout)
        signal.throwIfAborted()
        if (result.status !== 'Completed') {
          const reason = result.exception ? remoteText(result.exception) : result.errorText
          throw new Error(`WebMCP tool ${JSON.stringify(name)}: ${result.status}${reason ? ` – ${reason}` : ''}`)
        }
        const output: unknown = result.output
        outputs.push(output)
        console.error(logText(`[webmcp] ${JSON.stringify({
          name,
          output,
        })}`))
      }
    } catch (error) {
      if (signal.reason !== queueEnded) {
        // An interrupted poll rejects with a generic AbortError rather than the deadline that expired.
        signal.throwIfAborted()
        throw error
      }
    }
    return outputs
  }

  private async waitForTool(page: Page, name: string) {
    const {signal} = this.stop
    for (let check = 1; ; check++) {
      signal.throwIfAborted()
      const tool = page.webmcp.tools().find(candidate => candidate.name === name && candidate.frame === page.mainFrame())
      if (tool) {
        return tool
      }
      if (check === 1) {
        console.error(logText(`Waiting for WebMCP tool ${JSON.stringify(name)}.`))
      }
      await delay(check < 60 ? 1000 : 60_000, undefined, {signal})
    }
  }
}
