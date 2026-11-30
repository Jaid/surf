import {expect, test} from 'bun:test'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'

import {BrowserSession} from '../src/browser/BrowserSession.ts'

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
const failedQueue = async (url: string, name: string, ...flags: Array<string>) => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/main.ts'), url, '--executable-file', executableFile!, '--tool-calls', JSON.stringify([{name}, {name: 'never'}]), ...flags, '--', '--headless=new'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 25_000,
  })
  const output = new Response(child.stdout)
  const errors = new Response(child.stderr)
  const [code, stdout, stderr] = await Promise.all([child.exited, output.text(), errors.text()])
  expect(code).toBe(1)
  expect(stderr).not.toContain('"never"')
  const {userDataDir} = JSON.parse(stdout) as {userDataDir: string}
  expect(await fs.pathExists(userDataDir)).toBe(false)
  return stderr
}
integration('a thrown tool error stops the CLI queue, reports the failure and cleans up the browser', async () => {
  using server = toolPage('register("fail", () => { throw new Error("deliberate tool error") })')
  const stderr = await failedQueue(server.url.href, 'fail')
  expect(stderr).toContain('WebMCP tool "fail": Error')
  expect(stderr).toContain('deliberate tool error')
}, 30_000)
integration('the CLI times out a hung WebMCP invocation, skips the next call and cleans up the browser', async () => {
  using server = toolPage('register("hang", () => new Promise(() => {}))')
  const stderr = await failedQueue(server.url.href, 'hang', '--tool-call-timeout', '200')
  expect(stderr).toContain('WebMCP tool "hang" timed out after 200 ms')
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
