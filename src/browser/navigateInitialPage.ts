import type {Browser} from 'puppeteer-core'

import {TargetType} from 'puppeteer-core'

export const navigateInitialPage = async (browser: Browser, url: string, withToolCalls: boolean) => {
  const target = await browser.waitForTarget(candidate => candidate.type() === TargetType.PAGE, {timeout: 10_000})
  const session = await target.createCDPSession()
  try {
    if (withToolCalls) {
      // Puppeteer silently exposes an empty tool list when the browser lacks this CDP domain. Don't poll an unsupported browser forever.
      await session.send('WebMCP.enable').catch((error: unknown) => {
        throw new Error('--tool-calls requires a Chromium browser with WebMCP support (Chrome 151+).', {cause: error})
      })
    }
    // Initialize Puppeteer's tool registry on this exact target before navigating, including for tools registered by the first page script.
    const page = withToolCalls ? await target.page() : undefined
    if (withToolCalls && !page) {
      throw new Error('No launch page found for --tool-calls.')
    }
    await session.send('Page.navigate', {url})
    return page
  } finally {
    await session.detach().catch(() => {})
  }
}
