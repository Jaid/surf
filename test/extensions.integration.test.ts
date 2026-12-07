import {expect, test} from 'bun:test'
import {generateKeyPairSync} from 'node:crypto'
import {tmpdir} from 'node:os'

import {strToU8, zipSync} from 'fflate'
import {dirname, join} from 'forward-slash-path'
import fs from 'fs-extra'
import puppeteer from 'puppeteer-core'

import {BrowserSession} from '../src/browser/BrowserSession.ts'
import {launchBackground} from '../src/browser/launchBackground.ts'
import {SurfControls} from '../src/controls/SurfControls.ts'
import {crx3For, extensionId, manifestFor, scriptFor, zipFor} from './fixtures/extensionPackages.ts'

const executableFile = Bun.env.SURF_TEST_BROWSER
const integration = test.skipIf(!executableFile)
integration('a background session installs folders, ZIPs and signed CRXs before the destination’s first script', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-extension-inputs-'))
  const folder = join(tmp.path, 'dev folder, unpacked')
  await fs.mkdir(folder)
  await Bun.write(join(folder, 'manifest.json'), JSON.stringify(manifestFor('unpacked')))
  await Bun.write(join(folder, 'content.js'), scriptFor('unpacked'))
  const zip = join(tmp.path, 'release.zip')
  await Bun.write(zip, zipFor('archived', 'dist/'))
  const crx = join(tmp.path, 'signed.crx')
  const key = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey
  await Bun.write(crx, crx3For(zipFor('signed'), key))
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('<script>document.title = JSON.stringify(document.documentElement.dataset)</script>', {headers: {'content-type': 'text/html'}}),
  })
  const sources = [folder, zip, crx]
  const info = await launchBackground({
    url: server.url.href,
    executableFile,
    extensions: sources,
    cacheFolder: tmp.path,
    args: ['--headless=new'],
  })
  let staged: Array<string> = []
  try {
    await using browser = await puppeteer.connect({browserWSEndpoint: info.webSocketDebuggerUrl})
    const target = await browser.waitForTarget(candidate => candidate.url() === server.url.href)
    const page = (await target.page())!
    await page.waitForFunction('document.title.startsWith("{")')
    const installed = info.extensions ?? []
    expect(installed.map(extension => extension.source)).toEqual(sources)
    expect(JSON.parse(await page.title())).toEqual({
      unpacked: installed[0].id,
      archived: installed[1].id,
      signed: extensionId(key),
    })
    expect(installed[2].id).toBe(extensionId(key))
    const cdp = await browser.target().createCDPSession()
    const {extensions} = await cdp.send('Extensions.getExtensions')
    await cdp.detach()
    staged = extensions.filter(item => installed.slice(1).some(extension => extension.id === item.id)).map(item => item.path)
    expect(staged).toHaveLength(2)
    for (const path of staged) {
      expect(await Bun.file(join(path, 'manifest.json')).exists()).toBe(true)
    }
  } finally {
    await Bun.write(join(dirname(info.logFile), 'stop'), '')
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      const log = await Bun.file(info.logFile).text()
      if (log.includes('Session finished.')) {
        break
      }
      await Bun.sleep(50)
    }
  }
  for (const path of [info.userDataDir, ...staged]) {
    expect(await fs.pathExists(path)).toBe(false)
  }
  for (const path of sources) {
    expect(await fs.pathExists(path)).toBe(true)
  }
}, 45_000)
integration('Surf controls and user extensions coexist with a tool chain and do not remain installed on profile relaunch', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-extension-profile-'))
  await using controls = await SurfControls.create()
  const zip = join(tmp.path, 'addon.zip')
  await Bun.write(zip, zipFor('addon'))
  using server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: () => new Response(`<script>
    document.modelContext.registerTool({name:'getAddon', description:'Read the content-script marker', inputSchema:{type:'object', properties:{}}, execute:() => ({id:document.documentElement.dataset.addon})})
  </script>`, {headers: {'content-type': 'text/html'}})})
  const options = {
    executableFile,
    args: ['--headless=new'],
    userDataDir: join(tmp.path, 'profile'),
    profile: 'Custom',
  }
  let ids: Array<string>
  {
    await using session = await BrowserSession.launch({
      ...options,
      url: server.url.href,
      extensions: [zip, controls.folder],
      toolCalls: [{name: 'getAddon'}],
    })
    ids = session.info.extensions!.map(extension => extension.id)
    expect(ids).toHaveLength(2)
    expect(await session.toolCallResults).toEqual([{id: ids[0]}])
  }
  await using next = await BrowserSession.launch({
    ...options,
    url: 'about:blank',
  })
  const cdp = await next.browser.target().createCDPSession()
  const {extensions} = await cdp.send('Extensions.getExtensions')
  await cdp.detach()
  expect(extensions.some(extension => ids.includes(extension.id))).toBe(false)
  expect(await fs.pathExists(controls.folder)).toBe(true)
}, 30_000)
integration('an install error identifies the bad package and rolls back staging and the temporary profile', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-extension-failure-'))
  const archive = join(tmp.path, 'bad manifest.zip')
  await Bun.write(archive, zipSync({'manifest.json': strToU8('{"manifest_version":3}')}))
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/main.ts'), 'about:blank', '--executable-file', executableFile!, '--extension', archive, '--', '--headless=new'], {
    env: {
      ...Bun.env,
      TEMP: tmp.path,
      TMP: tmp.path,
      TMPDIR: tmp.path,
    },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 25_000,
  })
  const output = new Response(child.stdout)
  const errors = new Response(child.stderr)
  const [code, stdout, stderr] = await Promise.all([child.exited, output.text(), errors.text()])
  expect(code).toBe(1)
  expect(stdout).toBe('')
  expect(stderr).toContain('Cannot install --extension')
  expect(stderr).toContain('bad manifest.zip')
  const entries = await fs.readdir(tmp.path)
  expect(entries.filter(name => name.startsWith('surf-'))).toEqual([])
  expect(await Bun.file(archive).exists()).toBe(true)
}, 30_000)
