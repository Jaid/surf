import type {ResolvedLaunchOptions} from '../browser/options.ts'
import type {Page, WebMCPTool} from 'puppeteer-core'

import {addAbortListener} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'

import {logText, remoteText} from '../log/format.ts'

type QueueOptions = Pick<ResolvedLaunchOptions, 'toolCalls' | 'toolCallTimeout' | 'toolChainTimeout'>

const sessionEnded = Symbol('WebMCP session ended')
const abortAfter = (stop: AbortController, ms: number, message: string) => (ms ? setTimeout(() => stop.abort(new DOMException(message, 'TimeoutError')), ms) : undefined)
// CDP setup and tool execution need not settle on cancellation. Stop waiting locally as well as signaling the browser.
const untilAborted = async <T>(work: Promise<T>, signal: AbortSignal) => {
  const aborted = Promise.withResolvers<never>()
  using _listener = addAbortListener(signal, () => aborted.reject(signal.reason))
  return await Promise.race([work, aborted.promise])
}

export class ToolCallQueue {
  /** Called once the launch target has been found. Navigation and all subsequent discovery/invocations share this one timer. */
  static async start(preparePage: (signal: AbortSignal) => Promise<Page>, options: QueueOptions) {
    const stop = new AbortController
    const chainTimer = abortAfter(stop, options.toolChainTimeout, `WebMCP tool chain timed out after ${options.toolChainTimeout} ms (--tool-chain-timeout).`)
    try {
      const page = await untilAborted(preparePage(stop.signal), stop.signal)
      stop.signal.throwIfAborted()
      return new ToolCallQueue(page, options, stop, chainTimer)
    } catch (error) {
      clearTimeout(chainTimer)
      throw error
    }
  }

  readonly results: Promise<Array<unknown>>

  private constructor(page: Page, options: QueueOptions, private readonly stop: AbortController, chainTimer: ReturnType<typeof abortAfter>) {
    this.results = this.run(page, options).finally(() => clearTimeout(chainTimer))
    // A library caller can await the results later. CLI/worker diagnostics go to stderr or the session log, not launch-info stdout.
    void this.results.catch(error => console.error(logText(String(error))))
  }

  [Symbol.dispose]() {
    this.stop.abort(sessionEnded)
  }

  private async invoke(tool: WebMCPTool, args: object, timeout: number) {
    const {signal} = this.stop
    signal.throwIfAborted()
    const name = JSON.stringify(tool.name)
    const timer = abortAfter(this.stop, timeout, `WebMCP tool ${name} timed out after ${timeout} ms (--tool-call-timeout).`)
    try {
      return await untilAborted(tool.execute(args, {signal}), signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(`Could not invoke WebMCP tool ${name}: ${String(error)}`, {cause: error})
    } finally {
      clearTimeout(timer)
    }
  }

  private async run(page: Page, options: QueueOptions) {
    const {signal} = this.stop
    const browser = page.browser()
    const cancel = () => this[Symbol.dispose]()
    page.on('close', cancel)
    browser.on('disconnected', cancel)
    const outputs: Array<unknown> = []
    try {
      if (page.isClosed() || !browser.connected) {
        return outputs
      }
      for (const {name, args = {}} of options.toolCalls) {
        const tool = await this.waitForTool(page, name)
        const result = await this.invoke(tool, args, options.toolCallTimeout)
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
      if (signal.reason !== sessionEnded) {
        // An interrupted poll rejects with a generic AbortError rather than the deadline that expired.
        signal.throwIfAborted()
        throw error
      }
    } finally {
      page.off('close', cancel)
      browser.off('disconnected', cancel)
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
