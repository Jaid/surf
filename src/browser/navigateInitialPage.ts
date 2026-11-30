import type {ResolvedLaunchOptions} from './options.ts'
import type {Browser, CDPSession, Target} from 'puppeteer-core'

import {TargetType} from 'puppeteer-core'

import {ToolCallQueue} from '../webmcp/ToolCallQueue.ts'

const withSession = async <T>(target: Target, use: (session: CDPSession) => Promise<T>) => {
  const session = await target.createCDPSession()
  try {
    return await use(session)
  } finally {
    await session.detach().catch(() => {})
  }
}

export const navigateInitialPage = async (browser: Browser, options: ResolvedLaunchOptions) => {
  const target = await browser.waitForTarget(candidate => candidate.type() === TargetType.PAGE, {timeout: 10_000})
  const navigate = (session: CDPSession) => session.send('Page.navigate', {url: options.url})
  if (!options.toolCalls.length) {
    await withSession(target, navigate)
    return
  }
  // The chain clock starts here, before CDP setup or navigation can consume any of its budget.
  return ToolCallQueue.start(signal => withSession(target, async session => {
    // Puppeteer silently exposes an empty tool list when the browser lacks this CDP domain.
    await session.send('WebMCP.enable').catch((error: unknown) => {
      throw new Error('--tool-calls requires a Chromium browser with WebMCP support (Chrome 151+).', {cause: error})
    })
    // Initialize the registry on this exact target before the first page script can register tools.
    const page = await target.page()
    if (!page) {
      throw new Error('No launch page found for --tool-calls.')
    }
    signal.throwIfAborted()
    await navigate(session)
    return page
  }), options)
}
