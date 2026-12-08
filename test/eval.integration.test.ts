import {expect, test} from 'bun:test'

import {BrowserSession} from '../src/browser/BrowserSession.ts'
import {evalTimings} from '../src/browser/evalTiming.ts'

const executableFile = Bun.env.SURF_TEST_BROWSER
const integration = test.skipIf(!executableFile)
integration('disabling the eval compiler preserves JavaScript parsing in the page', async () => {
  await using session = await BrowserSession.launch({
    executableFile,
    args: ['--headless=new'],
    url: 'about:blank#raw',
    evalCompiler: false,
    // In TypeScript, x<y>(z) is a call with a type argument; in JavaScript it is two comparisons.
    eval: 'const x = 1, y = 2, z = 0; document.title = String(x < y > (z))',
  })
  const target = await session.browser.waitForTarget(candidate => candidate.url() === 'about:blank#raw')
  const page = (await target.page())!
  await page.waitForFunction('document.title === "true"', {timeout: 5000})
}, 30_000)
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
      eval: "const body: HTMLElement = document.body; body.style.width = '100vh'; body.style.justifySelf = 'center'; sessionStorage.passes = Number(sessionStorage.passes ?? 0) + 1",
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
const requestGates = () => ({
  parser: Promise.withResolvers<void>(),
  image: Promise.withResolvers<void>(),
  api: Promise.withResolvers<void>(),
})
for (const evalTiming of evalTimings) {
  integration(`eval at ${evalTiming} honors the same milestone on launch and reload`, async () => {
    let pass = 1
    let gates = requestGates()
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async request => {
        const {pathname} = new URL(request.url)
        if (pathname === '/parser.js') {
          await gates.parser.promise
          return new Response('', {headers: {
            'content-type': 'text/javascript',
            'cache-control': 'no-store',
          }})
        }
        if (pathname === '/image' || pathname === '/api') {
          await gates[pathname === '/image' ? 'image' : 'api'].promise
          return new Response(null, {
            status: 204,
            headers: {'cache-control': 'no-store'},
          })
        }
        return new Response(`<script>
          window.pass = ${pass}
          document.addEventListener('DOMContentLoaded', () => window.phase = 'parsed')
          addEventListener('load', () => window.phase = 'loaded')
          fetch('/api').then(() => window.phase = 'fetched')
        </script><script src="/parser.js"></script><img src="/image">`, {headers: {
          'content-type': 'text/html',
          'cache-control': 'no-store',
        }})
      },
    })
    await using session = await BrowserSession.launch({
      executableFile,
      url: server.url.href,
      args: ['--headless=new'],
      eval: '(window.samples ??= []).push(window.phase ?? "parsing")',
      evalAlways: true,
      evalTiming,
    })
    const target = await session.browser.waitForTarget(candidate => candidate.url() === server.url.href)
    const page = (await target.page())!
    const cdp = await page.createCDPSession()
    const wait = (predicate: string) => page.waitForFunction(predicate, {timeout: 5000})
    try {
      for (; pass <= 2; pass++) {
        if (pass > 1) {
          gates = requestGates()
          await cdp.send('Page.reload', {ignoreCache: true})
        }
        await wait(`window.pass === ${pass}`)
        // Hold each later milestone back until the selected one has actually run.
        if (evalTiming === 'context-ready') {
          await wait('window.samples?.length')
        }
        gates.parser.resolve()
        await wait('window.phase === "parsed"')
        if (evalTiming === 'dom-ready') {
          await wait('window.samples?.length')
        }
        gates.image.resolve()
        await wait('window.phase === "loaded"')
        if (evalTiming === 'page-load') {
          await wait('window.samples?.length')
        }
        gates.api.resolve()
        await wait('window.phase === "fetched" && window.samples?.length')
        const expected = {
          'context-ready': 'parsing',
          'dom-ready': 'parsed',
          'page-load': 'loaded',
          'network-idle': 'fetched',
        }
        expect(await page.evaluate('window.samples')).toEqual([expected[evalTiming]])
      }
    } finally {
      for (const gate of Object.values(gates)) {
        gate.resolve()
      }
      await cdp.detach()
    }
  }, 30_000)
}
integration('an iframe load or replacement document cannot satisfy a pending page-load eval', async () => {
  const image = Promise.withResolvers<void>()
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const {pathname} = new URL(request.url)
      if (pathname === '/pending.png') {
        await image.promise
        return new Response(null, {status: 204})
      }
      return new Response(pathname === '/' ? '<img src="/pending.png"><iframe srcdoc="child" onload="window.childLoaded = true"></iframe>' : '<body>other', {headers: {'content-type': 'text/html'}})
    },
  })
  try {
    await using session = await BrowserSession.launch({
      executableFile,
      url: server.url.href,
      args: ['--headless=new'],
      eval: 'sessionStorage.paths = (sessionStorage.paths ?? "") + location.pathname',
      evalTiming: 'page-load',
      evalAlways: true,
    })
    const target = await session.browser.waitForTarget(candidate => candidate.url() === server.url.href)
    const page = (await target.page())!
    await page.waitForFunction('window.childLoaded')
    await page.goto(`${server.url.href}other`)
    image.resolve()
    expect(await page.evaluate('sessionStorage.getItem("paths")')).toBeNull()
    await page.reload()
    await page.waitForFunction('sessionStorage.paths')
    expect(await page.evaluate('sessionStorage.paths')).toBe('/other')
  } finally {
    image.resolve()
  }
}, 30_000)
