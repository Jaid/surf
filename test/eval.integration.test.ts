import {expect, test} from 'bun:test'

import {BrowserSession} from '../src/browser/BrowserSession.ts'

const executableFile = Bun.env.SURF_TEST_BROWSER
const integration = test.skipIf(!executableFile)
integration('eval styles the launch document once, optionally reapplying only on full reloads', async () => {
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => new Response(request.url.endsWith('/child') ? '<body>child' : '<body><iframe src="/child"></iframe>', {headers: {'content-type': 'text/html'}}),
  })
  for (const evalAlways of [false, true]) {
    await using session = await BrowserSession.launch({
      executableFile,
      url: server.url.href,
      app: true,
      args: ['--headless=new'],
      eval: "document.body.style.width = '100vh'; document.body.style.justifySelf = 'center'; sessionStorage.passes = Number(sessionStorage.passes ?? 0) + 1",
      evalAlways,
    })
    const target = await session.browser.waitForTarget(candidate => candidate.url() === server.url.href)
    const page = (await target.page())!
    await page.waitForFunction('document.body?.style.justifySelf === "center"')
    expect(await page.evaluate('document.body.style.width')).toBe('100vh')
    await page.goto(`${server.url.href}other`)
    expect(await page.evaluate('document.body.style.width')).toBe('')
    await page.evaluate(`new Promise(resolve => {
      const child = document.querySelector('iframe')
      child.onload = () => resolve()
      child.contentWindow.location.reload()
    })`)
    const tab = await session.browser.newPage()
    await tab.goto(server.url.href)
    await tab.reload()
    expect(await tab.evaluate('document.body.style.width')).toBe('')
    const cdp = await page.createCDPSession()
    try {
      await Promise.all([page.waitForNavigation(), cdp.send('Page.reload', {ignoreCache: true})])
      if (evalAlways) {
        await page.waitForFunction('document.body?.style.width === "100vh"')
      }
      await page.evaluate('history.pushState({}, "", "?state"); location.hash = "section"')
      expect(await page.evaluate('sessionStorage.passes')).toBe(evalAlways ? '2' : '1')
      expect(await page.evaluate('document.body.style.width')).toBe(evalAlways ? '100vh' : '')
    } finally {
      await cdp.detach()
    }
  }
}, 30_000)
