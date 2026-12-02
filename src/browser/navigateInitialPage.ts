import type {ResolvedLaunchOptions} from './options.ts'
import type {Browser} from 'puppeteer-core'

import {TargetType} from 'puppeteer-core'

import {PageToolCalls} from '../webmcp/PageToolCalls.ts'

export const navigateInitialPage = async (browser: Browser, options: ResolvedLaunchOptions, onToolOutcome: (code: number) => void, beforeNavigate?: () => Promise<void>) => {
  // Pin the launch tab before an extension can open an onboarding tab.
  const target = await browser.waitForTarget(candidate => candidate.type() === TargetType.PAGE, {timeout: 10_000})
  if (options.toolCalls.length) {
    return PageToolCalls.start(target, options, onToolOutcome, beforeNavigate)
  }
  await beforeNavigate?.()
  const session = await target.createCDPSession()
  try {
    await session.send('Page.navigate', {url: options.url})
  } finally {
    await session.detach().catch(() => {})
  }
}
