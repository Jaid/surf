import {expect, test} from 'bun:test'
import {tmpdir} from 'node:os'

import {dirname, join} from 'forward-slash-path'
import fs from 'fs-extra'
import puppeteer from 'puppeteer-core'

import {BrowserSession} from '../src/browser/BrowserSession.ts'
import {launchBackground} from '../src/browser/launchBackground.ts'

const executableFile = Bun.env.SURF_TEST_BROWSER
const integration = test.skipIf(!executableFile)
const toolPage = (script: string) => Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => new Response(`<script>
    const register = (name, execute) => document.modelContext.registerTool({name, description: name, inputSchema: {type: 'object', properties: {value: {type: 'string'}}}, execute})
    ${script}
  </script>`, {headers: {'content-type': 'text/html'}}),
})
integration('waits for a late tool and awaits its result before the next invocation, including repeated names', async () => {
  using server = toolPage(`
    let value = 'not ready'
    let reads = 0
    setTimeout(() => register('write', async args => {
      register('read', () => ({value, reads: ++reads}))
      await new Promise(resolve => setTimeout(resolve, 200))
      value = args.value
      return {written: value}
    }), 1200)
  `)
  await using session = await BrowserSession.launch({
    app: true,
    executableFile,
    url: server.url.href,
    args: ['--headless=new'],
    toolCalls: [{
      name: 'write',
      args: {value: 'ready'},
    }, {name: 'read'}, {name: 'read'}],
  })
  expect(await session.toolCallResults).toEqual([{written: 'ready'}, {
    value: 'ready',
    reads: 1,
  }, {
    value: 'ready',
    reads: 2,
  }])
  expect(session.browser.connected).toBe(true)
}, 30_000)
integration('eval runs in the page’s main world and its reload policy outlives a one-shot tool chain', async () => {
  using server = toolPage('')
  await using session = await BrowserSession.launch({
    executableFile,
    url: server.url.href,
    args: ['--headless=new'],
    eval: 'document.body.style.width = \'100vh\'; register(\'width\', () => ({width: document.body.style.width}))',
    evalAlways: true,
    toolCalls: 'width',
  })
  const chain = session.toolCallResults
  expect(await chain).toEqual([{width: '100vh'}])
  const [page] = await session.browser.pages()
  await page.reload()
  await page.waitForFunction('document.body?.style.width === "100vh"', {timeout: 5000})
  expect(session.toolCallResults).toBe(chain)
}, 30_000)
integration('closing the session cancels an outstanding invocation without waiting for it to return', async () => {
  using server = toolPage('register("hang", () => { document.title = "invoked"; return new Promise(() => {}) })')
  await using session = await BrowserSession.launch({
    executableFile,
    url: server.url.href,
    args: ['--headless=new'],
    toolCalls: [{name: 'hang'}, {name: 'never'}],
  })
  const [page] = await session.browser.pages()
  await page.waitForFunction('document.title === "invoked"')
  await session.close()
  expect(await session.toolCallResults).toEqual([])
}, 30_000)
const expectQueueExit = async (expectedCode: number, url: string, names: Array<string>, ...flags: Array<string>) => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/main.ts'), url, '--executable-file', executableFile!, ...names.flatMap(name => ['--tool', name]), ...flags, '--', '--headless=new'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 25_000,
  })
  const output = new Response(child.stdout)
  const errors = new Response(child.stderr)
  const [code, stdout, stderr] = await Promise.all([child.exited, output.text(), errors.text()])
  expect(code).toBe(expectedCode)
  expect(stderr).not.toContain('"never"')
  const {userDataDir} = JSON.parse(stdout) as {userDataDir: string}
  expect(await fs.pathExists(userDataDir)).toBe(false)
  return stderr
}
integration('a thrown tool error stops the CLI queue, reports the failure and cleans up the browser', async () => {
  using server = toolPage('register("fail", () => { throw new Error("deliberate tool error") })')
  const stderr = await expectQueueExit(1, server.url.href, ['fail', 'never'])
  expect(stderr).toContain('WebMCP tool "fail": Error')
  expect(stderr).toContain('deliberate tool error')
}, 30_000)
integration('the CLI times out a hung WebMCP invocation, skips the next call and cleans up the browser', async () => {
  using server = toolPage('register("hang", () => new Promise(() => {}))')
  const stderr = await expectQueueExit(1, server.url.href, ['hang', 'never'], '--tool-objective', '--tool-call-timeout', '200')
  expect(stderr).toContain('WebMCP tool "hang" timed out after 200 ms')
}, 30_000)
integration('a required failure on a replay still fails the foreground CLI after a successful initial chain', async () => {
  using server = toolPage(`register('check', () => {
    if (sessionStorage.checked) throw new Error('failed on reload')
    sessionStorage.checked = 'yes'
    setTimeout(() => location.reload(), 100)
    return {first: true}
  })`)
  const stderr = await expectQueueExit(1, server.url.href, ['check'], '--tool-calls-always', '--tool-calls-required')
  expect(stderr).toContain('"output":{"first":true}')
  expect(stderr).toContain('failed on reload')
}, 30_000)
integration('a reload interrupts a hung invocation and later passes settle independently of the destroyed document', async () => {
  using server = toolPage(`
    register('start', () => ({pass: sessionStorage.pass = Number(sessionStorage.pass ?? 0) + 1}))
    register('work', () => {
      if (sessionStorage.pass === '3') return {done: true}
      document.title = 'working'
      return new Promise(() => {})
    })
  `)
  await using session = await BrowserSession.launch({
    url: server.url.href,
    executableFile,
    args: ['--headless=new'],
    toolCalls: [{name: 'start'}, {name: 'work'}],
    toolCallsAlways: true,
    toolObjective: true,
  })
  const [page] = await session.browser.pages()
  for (const pass of [1, 2]) {
    await page.waitForFunction('document.title === "working"')
    const superseded = session.toolCallResults
    await page.reload()
    expect(await superseded).toEqual([{pass}])
  }
  expect(await session.toolCallResults).toEqual([{pass: 3}, {done: true}])
  expect(await session.outcome).toBe(0)
  expect(await session.exited).toBe(0)
}, 30_000)
integration('reload replay distinguishes a hard reload from ordinary navigation, iframe reloads and same-document history', async () => {
  using server = toolPage('register("count", () => ({count: sessionStorage.count = Number(sessionStorage.count ?? 0) + 1}))')
  for (const toolCallsAlways of [false, true]) {
    await using session = await BrowserSession.launch({
      executableFile,
      url: server.url.href,
      args: ['--headless=new'],
      toolCalls: [{name: 'count'}],
      toolCallsAlways,
    })
    const [page] = await session.browser.pages()
    const initial = session.toolCallResults
    expect(await initial).toEqual([{count: 1}])
    await page.goto(`${server.url.href}other`)
    await page.evaluate(`new Promise(resolve => {
      const child = document.createElement('iframe')
      child.onload = () => { child.onload = () => resolve(); child.contentWindow.location.reload() }
      child.src = '/iframe'
      document.body.append(child)
    })`)
    await page.evaluate('history.pushState({}, "", "?state"); location.hash = "section"')
    expect(session.toolCallResults).toBe(initial)
    const cdp = await page.createCDPSession()
    try {
      await Promise.all([page.waitForNavigation(), cdp.send('Page.reload', {ignoreCache: true})])
      expect(await session.toolCallResults).toEqual([{count: toolCallsAlways ? 2 : 1}])
      // PerformanceNavigationTiming.type is still "reload" during this fragment change; it is not a new document.
      const afterReload = session.toolCallResults
      await page.evaluate('location.hash = "after-reload"')
      expect(session.toolCallResults).toBe(afterReload)
      expect(await page.evaluate('sessionStorage.count')).toBe(toolCallsAlways ? '2' : '1')
    } finally {
      await cdp.detach()
    }
  }
}, 30_000)
integration('a chain deadline can expire during initial navigation, before any page script runs', async () => {
  const release = Promise.withResolvers<void>()
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async () => {
      await release.promise
      return new Response('<title>too late</title>')
    },
  })
  try {
    const launch = BrowserSession.launch({
      executableFile,
      url: server.url.href,
      args: ['--headless=new'],
      timeout: 8000,
      toolCalls: [{name: 'missing'}],
      toolChainTimeout: 1000,
    })
    await expect(launch.then(session => session.close())).rejects.toMatchObject({
      name: 'TimeoutError',
      message: 'WebMCP tool chain timed out after 1000 ms (--tool-chain-timeout).',
    })
  } finally {
    release.resolve()
  }
}, 30_000)
const waitForLog = async (file: string, text: string) => {
  const deadline = Date.now() + 10_000
  let content = ''
  while (Date.now() < deadline) {
    const log = Bun.file(file) // A BunFile caches the observed size, but the worker keeps appending.
    if (await log.exists()) {
      content = await log.text()
      if (content.includes(text)) {
        return content
      }
    }
    await Bun.sleep(50)
  }
  throw new Error(`Missing ${JSON.stringify(text)} in ${file}:\n${content}`)
}
integration('an optional failure is logged without stopping the background worker, and a reload retries the chain from the beginning', async () => {
  using server = toolPage(`
    register('setup', () => {
      if (!sessionStorage.tried) {
        sessionStorage.tried = 'once'
        throw new Error('optional setup failed')
      }
      return {retried: true}
    })
    register('finish', () => ({done: true}))
  `)
  const cacheFolder = await fs.mkdtemp(join(tmpdir(), 'surf-optional-tools-'))
  try {
    const info = await launchBackground({
      url: server.url.href,
      executableFile,
      cacheFolder,
      args: ['--headless=new'],
      toolCalls: [{name: 'setup'}, {name: 'finish'}],
      toolCallsRequired: false,
      toolCallsAlways: true,
    })
    try {
      await using browser = await puppeteer.connect({browserWSEndpoint: info.webSocketDebuggerUrl})
      expect(await waitForLog(info.logFile, 'optional setup failed')).not.toContain('"finish"')
      const [page] = await browser.pages()
      await page.reload()
      const log = await waitForLog(info.logFile, '"done":true')
      expect(log).toContain('"retried":true')
      expect(log).not.toContain('Session finished.')
    } finally {
      await Bun.write(join(dirname(info.logFile), 'stop'), '')
      await waitForLog(info.logFile, 'Session finished.')
    }
    expect(await fs.pathExists(info.userDataDir)).toBe(false)
  } finally {
    await fs.remove(cacheFolder)
  }
}, 45_000)
integration('the CLI closes on an optional objective failure without failing the run', async () => {
  using server = toolPage('register("fail", () => { throw new Error("optional objective failed") })')
  const stderr = await expectQueueExit(0, server.url.href, ['fail', 'never'], '--tool-objective', '--tool-calls-required=false')
  expect(stderr).toContain('optional objective failed')
}, 30_000)
integration('the background worker shuts down and removes its profile when the objective completes', async () => {
  using server = toolPage('register("finish", () => ({done: true}))')
  const cacheFolder = await fs.mkdtemp(join(tmpdir(), 'surf-background-objective-'))
  try {
    const info = await launchBackground({
      url: server.url.href,
      executableFile,
      cacheFolder,
      args: ['--headless=new'],
      toolCalls: 'finish',
      toolObjective: true,
    })
    try {
      expect(await waitForLog(info.logFile, 'Session finished.')).toContain('"done":true')
    } catch (error) {
      await Bun.write(join(dirname(info.logFile), 'stop'), '')
      await waitForLog(info.logFile, 'Session finished.')
      throw error
    }
    expect(await fs.pathExists(info.userDataDir)).toBe(false)
  } finally {
    await fs.remove(cacheFolder)
  }
}, 45_000)
integration('a completed objective saves an active trace before closing the session', async () => {
  // The recorder reloads the launch tab only after Tracing.start. The objective cannot finish before then.
  using server = toolPage(`if (performance.getEntriesByType('navigation')[0].type === 'reload') {
    register('first', () => ({first: true}))
    register('last', () => ({last: true}))
  }`)
  const folder = await fs.mkdtemp(join(tmpdir(), 'surf-objective-trace-'))
  try {
    const stderr = await expectQueueExit(0, server.url.href, ['first', 'last'], '--tool-objective', '--tool-calls-always', '--trace', join(folder, 'objective'), '--buffer', '16000000', '--reload')
    expect(stderr).toContain('"output":{"last":true}')
    const outputs = await fs.readdir(folder)
    expect(outputs.toSorted()).toEqual(['objective.msgpack.br', 'objective.pftrace.br'])
  } finally {
    await fs.remove(folder)
  }
}, 30_000)
