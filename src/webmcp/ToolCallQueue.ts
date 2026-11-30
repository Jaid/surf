import type {ToolCall} from './toolCalls.ts'
import type {Page} from 'puppeteer-core'

import {addAbortListener} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'

import {logText, remoteText} from '../log/format.ts'

export class ToolCallQueue {
  readonly results: Promise<Array<unknown>>
  private readonly stop = new AbortController

  constructor(page: Page, calls: ReadonlyArray<ToolCall>) {
    this.results = this.run(page, calls)
    // A library caller can await the results later. CLI/worker diagnostics go to stderr or the session log, not launch-info stdout.
    void this.results.catch(error => console.error(logText(String(error))))
  }

  [Symbol.dispose]() {
    this.stop.abort()
  }

  private async run(page: Page, calls: ReadonlyArray<ToolCall>) {
    const {signal} = this.stop
    const browser = page.browser()
    const cancel = () => this.stop.abort()
    const stopped = Promise.withResolvers<void>()
    using _listener = addAbortListener(signal, () => stopped.resolve())
    page.on('close', cancel)
    browser.on('disconnected', cancel)
    const outputs: Array<unknown> = []
    try {
      if (page.isClosed() || !browser.connected) {
        return outputs
      }
      for (const {name, args = {}} of calls) {
        const tool = await this.waitForTool(page, name)
        signal.throwIfAborted()
        // A destroyed target can no longer send the tool response that Puppeteer is waiting for.
        const invocation = tool.execute(args, {signal}).catch((error: unknown) => {
          throw new Error(`Could not invoke WebMCP tool ${JSON.stringify(name)}: ${String(error)}`, {cause: error})
        })
        const result = await Promise.race([invocation, stopped.promise])
        if (!result || signal.aborted) {
          break
        }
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
      if (!signal.aborted) {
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
