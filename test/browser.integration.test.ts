import {expect, test} from 'bun:test'
import {tmpdir} from 'node:os'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'
import puppeteer from 'puppeteer-core'

import {BrowserSession} from '../src/browser/BrowserSession.ts'
import {launchBackground} from '../src/browser/launchBackground.ts'

const executableFile = Bun.env.SURF_TEST_BROWSER
const integration = test.skipIf(!executableFile)
integration('real browser lifecycle removes only throwaway data', async () => {
  let path = ''
  {
    await using session = await BrowserSession.launch({
      executableFile,
      url: 'about:blank',
      args: ['--headless=new'],
    })
    path = session.userData.path
    expect(session.info.webSocketDebuggerUrl).toStartWith('ws://127.0.0.1:')
    const page = await session.browser.newPage()
    await page.goto('data:text/html,<title>Surf</title>')
    expect(await page.title()).toBe('Surf')
  }
  expect(await fs.stat(path).catch(() => null)).toBeNull()
}, 30_000)
integration('granted permissions are in place before the page’s first script runs', async () => {
  using server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response('<script>document.title = Notification.permission</script>', {headers: {'content-type': 'text/html'}}),
  })
  await using session = await BrowserSession.launch({
    executableFile,
    url: server.url.href,
    grant: ['notifications'],
    args: ['--headless=new'],
  })
  const target = await session.browser.waitForTarget(candidate => candidate.url().startsWith(server.url.origin))
  const page = await target.page()
  await page!.waitForFunction('document.title !== ""')
  expect(await page!.title()).toBe('granted')
}, 30_000)
integration('downloads land in the download folder without asking, keeping files of the same name', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'surf-download-test-'))
  const downloadFolder = join(root, 'not yet existing')
  try {
    using server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      // Like an app saving its export: an anchor with a download attribute and a blob URL.
      fetch: () => new Response('<button>Save</button><script>document.querySelector("button").onclick = () => Object.assign(document.createElement("a"), {href: URL.createObjectURL(new Blob(["surf"])), download: "artboard.png"}).click()</script>', {headers: {'content-type': 'text/html'}}),
    })
    await using session = await BrowserSession.launch({
      executableFile,
      url: server.url.href,
      downloadFolder,
      args: ['--headless=new'],
    })
    const target = await session.browser.waitForTarget(candidate => candidate.url().startsWith(server.url.origin))
    const page = (await target.page())!
    // The target already reports the URL while its document is still being replaced.
    await page.waitForSelector('button')
    /** finished downloads, since unfinished ones are .crdownload files */
    const waitForDownloads = async (count: number) => {
      const deadline = Date.now() + 10_000
      let names: Array<string> = []
      while (Date.now() < deadline && names.length < count) {
        await Bun.sleep(100)
        const entries = await fs.readdir(downloadFolder)
        names = entries.filter(name => name.endsWith('.png')).toSorted()
      }
      return names
    }
    await page.click('button')
    await waitForDownloads(1)
    await page.click('button')
    expect(await waitForDownloads(2)).toEqual(['artboard (1).png', 'artboard.png'])
    expect(await Bun.file(join(downloadFolder, 'artboard (1).png')).text()).toBe('surf')
  } finally {
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  }
}, 30_000)
/** Closes a session whose page sends a keepalive request on pagehide and returns what the collector received. */
async function closeWithExitRequest() {
  const exits: Array<string> = []
  // Like telemetry to a collector: cross-origin JSON, so the request waits for a CORS preflight first.
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
  }
  using collector = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async request => {
      if (request.method === 'POST') {
        exits.push(await request.text())
      } else {
        await Bun.sleep(150)
      }
      return new Response(null, {
        status: 204,
        headers: cors,
      })
    },
  })
  using server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response(`<script>addEventListener("pagehide", () => fetch(${JSON.stringify(collector.url.href)}, {method: "POST", body: "pagehide", headers: {"content-type": "application/json"}, keepalive: true}))</script>`, {headers: {'content-type': 'text/html'}}),
  })
  const session = await BrowserSession.launch({
    executableFile,
    url: server.url.href,
    args: ['--headless=new'],
  })
  const target = await session.browser.waitForTarget(candidate => candidate.url().startsWith(server.url.origin))
  await (await target.page())!.waitForNetworkIdle()
  await session.close()
  await Bun.sleep(500)
  return exits
}
integration('closing the session gives pages their pagehide, so its keepalive requests still arrive', async () => {
  expect(await closeWithExitRequest()).toEqual(['pagehide'])
}, 30_000)
integration('persistent profile survives and duplicate launch does not own the original browser', async () => {
  const userDataDir = await fs.mkdtemp(join(tmpdir(), 'surf-persistent-test-'))
  try {
    await using session = await BrowserSession.launch({
      executableFile,
      userDataDir,
      url: 'about:blank',
      args: ['--headless=new'],
    })
    await expect(BrowserSession.launch({
      executableFile,
      userDataDir,
      url: 'about:blank',
      args: ['--headless=new'],
      timeout: 3000,
    })).rejects.toThrow('Browser launch failed')
    expect(session.browser.connected).toBe(true)
  } finally {
    const info = await fs.stat(userDataDir)
    expect(info.isDirectory()).toBe(true)
    await fs.rm(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  }
}, 30_000)
integration('background worker reports readiness and cleans its profile after browser close', async () => {
  const cacheFolder = await fs.mkdtemp(join(tmpdir(), 'surf-background-test-'))
  try {
    const info = await launchBackground({
      executableFile,
      cacheFolder,
      url: 'about:blank',
      args: ['--headless=new'],
    })
    {
      const browser = await puppeteer.connect({browserWSEndpoint: info.webSocketDebuggerUrl})
      // Connected Browser async disposal only disconnects; this test must close it.
      await using closing = {[Symbol.asyncDispose]: () => browser.close()}
      expect(await browser.version()).toContain('/')
    }
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && await fs.stat(info.userDataDir).catch(() => null)) {
      await Bun.sleep(100)
    }
    expect(await fs.stat(info.userDataDir).catch(() => null)).toBeNull()
  } finally {
    await Bun.sleep(500)
    await fs.rm(cacheFolder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  }
}, 45_000)
integration('an invalid eval file fails startup before navigating to the requested URL', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-invalid-eval-'))
  const file = join(tmp.path, 'invalid.ts')
  await Bun.write(file, 'const width: = 42')
  let requests = 0
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      requests++
      return new Response('unexpected navigation')
    },
  })
  await expect(BrowserSession.launch({
    executableFile,
    url: server.url.href,
    args: ['--headless=new'],
    evalFile: file,
  }).then(session => session.close())).rejects.toThrow(`--eval-file ${JSON.stringify(file)}`)
  expect(requests).toBe(0)
}, 30_000)
integration('background CLI compiles a relative TypeScript eval file once and reapplies it on reload', async () => {
  const cacheFolder = await fs.mkdtemp(join(tmpdir(), 'surf-background-cli-test-'))
  try {
    const file = 'square showcase.ts'
    await Bun.write(join(cacheFolder, file), 'const body: HTMLElement = document.body; body.style.width = "100vh"')
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/main.ts'), 'about:blank#showcase', '--eval-file', file, '--eval-timing', 'page-load', '--eval-always', '--background', '--cache-folder', cacheFolder, '--executable-file', executableFile!, '--', '--headless=new'], {
      cwd: cacheFolder,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const stdout = new Response(child.stdout)
    const stderr = new Response(child.stderr)
    const [code, output, errors] = await Promise.all([child.exited, stdout.text(), stderr.text()])
    expect(errors).toBe('')
    expect(code).toBe(0)
    const info = JSON.parse(output) as {
      userDataDir: string
      webSocketDebuggerUrl: string
    }
    {
      const browser = await puppeteer.connect({browserWSEndpoint: info.webSocketDebuggerUrl})
      await using closing = {[Symbol.asyncDispose]: () => browser.close()}
      const target = await browser.waitForTarget(candidate => candidate.url() === 'about:blank#showcase')
      const page = (await target.page())!
      await page.waitForFunction('document.body?.style.width === "100vh"', {timeout: 5000})
      await fs.unlink(join(cacheFolder, file))
      await page.reload()
      await page.waitForFunction('document.body?.style.width === "100vh"', {timeout: 5000})
    }
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && await fs.pathExists(info.userDataDir)) {
      await Bun.sleep(50)
    }
    expect(await fs.pathExists(info.userDataDir)).toBe(false)
  } finally {
    await Bun.sleep(500)
    await fs.rm(cacheFolder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  }
}, 45_000)
integration('coupled CLI handles interruption, closes its browser, and removes its profile', async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures/coupled.ts'), 'launch', JSON.stringify(['about:blank', '--executable-file', executableFile!, '--', '--headless=new'])], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = new Response(child.stdout)
  const stderr = new Response(child.stderr)
  const [code, output, errors] = await Promise.all([child.exited, stdout.text(), stderr.text()])
  expect(errors).toBe('')
  expect(code).toBe(130)
  const info = JSON.parse(output) as {userDataDir: string}
  expect(await fs.pathExists(info.userDataDir)).toBe(false)
}, 30_000)
