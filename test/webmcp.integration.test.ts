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
integration('a thrown tool error stops the CLI queue, reports the failure and cleans up the browser', async () => {
  using server = toolPage('register("fail", () => { throw new Error("deliberate tool error") })')
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/main.ts'), server.url.href, '--executable-file', executableFile!, '--tool-calls', "[{name:'fail'}, {name:'never'}]", '--', '--headless=new'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 25_000,
  })
  const output = new Response(child.stdout)
  const errors = new Response(child.stderr)
  const [code, stdout, stderr] = await Promise.all([child.exited, output.text(), errors.text()])
  expect(code).toBe(1)
  expect(stderr).toContain('WebMCP tool "fail": Error')
  expect(stderr).toContain('deliberate tool error')
  expect(stderr).not.toContain('"never"')
  const {userDataDir} = JSON.parse(stdout) as {userDataDir: string}
  expect(await fs.pathExists(userDataDir)).toBe(false)
}, 30_000)
