import type {ResolvedLaunchOptions} from '../browser/options.ts'
import type {ToolCallPage} from './ToolCallQueue.ts'
import type {CDPSession, Page, Target} from 'puppeteer-core'

import {navigateDocument} from '../browser/navigateDocument.ts'
import {observeMainFrame} from '../browser/observeMainFrame.ts'
import {logText} from '../log/format.ts'
import {invokePageTool} from './invokePageTool.ts'
import {ToolCallQueue} from './ToolCallQueue.ts'

/** Owns the launch tab’s tool chains. Only the current pass may advance or fail the run. */
export class PageToolCalls {
  static async start(target: Target, options: ResolvedLaunchOptions, onToolOutcome: (code: number) => void, beforeNavigate?: () => Promise<void>) {
    const calls = new PageToolCalls(options, onToolOutcome)
    try {
      const navigation = calls.navigate(target, beforeNavigate)
      const initial = calls.begin(navigation)
      if (options.toolCallsRequired) {
        await initial.ready
      } else if (options.toolObjective) {
        // An optional objective can end the run even during a stalled navigation. Setup errors from navigation itself still reject.
        await Promise.race([navigation, initial.results.catch(() => {})])
      } else {
        await navigation
      }
      if (!options.toolCallsAlways) {
        const close = () => calls[Symbol.dispose]()
        void initial.results.then(close, close)
      }
      return calls
    } catch (error) {
      calls[Symbol.dispose]()
      throw error
    }
  }

  private current?: ToolCallQueue
  private readonly resources = new DisposableStack

  private constructor(private readonly options: ResolvedLaunchOptions, private readonly onToolOutcome: (code: number) => void) {}

  get results() {
    return this.current!.results
  }

  [Symbol.dispose]() {
    this.current?.[Symbol.dispose]()
    this.resources.dispose()
  }

  private begin(page: Promise<ToolCallPage> | ToolCallPage) {
    this.current?.[Symbol.dispose]()
    const queue = new ToolCallQueue(page, this.options)
    this.current = queue
    void queue.results.then(outputs => {
      // Reload and close can resolve a canceled queue with only its completed prefix.
      if (this.options.toolObjective && this.current === queue && !this.resources.disposed && outputs.length === this.options.toolCalls.length) {
        this.endRun(0)
      }
    }, error => {
      if (this.resources.disposed || this.current !== queue) {
        return
      }
      console.error(logText(String(error)))
      if (this.options.toolCallsRequired || this.options.toolObjective) {
        this.endRun(this.options.toolCallsRequired ? 1 : 0)
      }
    })
    return queue
  }

  private endRun(code: number) {
    this[Symbol.dispose]()
    this.onToolOutcome(code)
  }

  private async navigate(target: Target, beforeNavigate?: () => Promise<void>) {
    const session = await target.createCDPSession()
    const detach = () => {
      void session.detach().catch(() => {})
    }
    if (this.resources.disposed) {
      detach()
      throw new Error('WebMCP setup was canceled.')
    }
    // Own the connection during setup as well: a required deadline can expire while Page.navigate is still pending.
    this.resources.defer(detach)
    // Puppeteer silently exposes an empty registry if the browser lacks this domain.
    await session.send('WebMCP.enable').catch((error: unknown) => {
      throw new Error('--tool requires a Chromium browser with WebMCP support (Chrome 151+).', {cause: error})
    })
    // Initialize Puppeteer’s registry on this target before the first page script can register tools.
    const page = await target.page()
    if (!page) {
      throw new Error('No launch page found for --tool.')
    }
    await session.send('Page.enable')
    await beforeNavigate?.()
    const {frameId} = await navigateDocument(target, this.options, session)
    return this.observe(page, session, frameId)
  }

  private observe(page: Page, session: CDPSession, mainFrameId: string) {
    const context: ToolCallPage = {
      page,
      execute: (tool, args, signal) => invokePageTool(session, mainFrameId, tool.name, args, signal),
    }
    const browser = page.browser()
    if (this.resources.disposed || page.isClosed() || !browser.connected) {
      this.resources.dispose()
      return context
    }
    this.resources.defer(observeMainFrame(session, mainFrameId, this.options.toolCallsAlways, (frame, reloaded) => {
      mainFrameId = frame.id
      if (reloaded) {
        this.begin(context)
      }
    }))
    const close = () => this[Symbol.dispose]()
    page.on('close', close)
    browser.on('disconnected', close)
    this.resources.defer(() => {
      page.off('close', close)
      browser.off('disconnected', close)
    })
    return context
  }
}
