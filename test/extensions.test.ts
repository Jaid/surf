import {expect, test} from 'bun:test'
import {generateKeyPairSync} from 'node:crypto'
import {tmpdir} from 'node:os'

import {strToU8, zipSync} from 'fflate'
import {join} from 'forward-slash-path'
import fs from 'fs-extra'

import {resolveOptions} from '../src/browser/options.ts'
import {extractZip} from '../src/extensions/extractZip.ts'
import {readCrx} from '../src/extensions/readCrx.ts'
import {SessionExtensions} from '../src/extensions/SessionExtensions.ts'
import {crx2For, crx3For, keyBytes, manifestFor, scriptFor, zipFor} from './fixtures/extensionPackages.ts'

const temporary = () => fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-extension-test-'))
test('extension paths accept one source per entry and resolve before worker handoff', () => {
  const sources = ['./folder, with spaces', './one.ZIP', './folder, with spaces']
  const options = resolveOptions({extensions: sources})
  expect(options.extensions).toEqual([join(process.cwd(), 'folder, with spaces'), join(process.cwd(), 'one.ZIP')])
  expect(resolveOptions(options).extensions).toEqual(options.extensions)
  for (const extensions of ['', 'one.crx', [1], [' '], ['a\0b']]) {
    expect(() => resolveOptions({extensions: extensions as Array<string>})).toThrow('--extension')
  }
})
test('CRX2 and CRX3 verify the payload against the developer key, not a Web Store co-signer', () => {
  const zip = zipFor('test')
  const rsa = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey
  const ec = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).privateKey
  for (const [packageBytes, key] of [[crx2For(zip, rsa), rsa], [crx3For(zip, rsa, ec), rsa], [crx3For(zip, ec, rsa), ec]] as const) {
    const parsed = readCrx(packageBytes)
    expect(parsed.zip).toEqual(zip)
    expect(parsed.key).toBe(keyBytes(key).toBase64())
    const damaged = Buffer.from(packageBytes)
    damaged[damaged.length - 1] ^= 1
    expect(() => readCrx(damaged)).toThrow('developer signature')
    expect(() => readCrx(packageBytes.subarray(0, 17))).toThrow()
  }
  expect(() => readCrx(zip)).toThrow('CRX header')
})
test('staged archives survive installation and only their temporary copies are removed', async () => {
  await using tmp = await temporary()
  const folder = join(tmp.path, 'unpacked')
  await fs.mkdir(folder)
  const manifest = JSON.stringify(manifestFor('unpacked'))
  await Bun.write(join(folder, 'manifest.json'), manifest)
  const archive = join(tmp.path, 'package.ZIP')
  const packageBytes = zipFor('archived', 'release/')
  await Bun.write(archive, packageBytes)
  const loaded: Array<string> = []
  {
    await using extensions = new SessionExtensions
    await extensions.prepare([folder, archive])
    await extensions.install({installExtension: path => Promise.resolve(String(loaded.push(path)))})
    expect(loaded[0]).toBe(folder)
    expect(await Bun.file(join(loaded[1], 'content.js')).text()).toBe(scriptFor('archived'))
    expect(extensions.installed.map(item => item.source)).toEqual([folder, archive])
  }
  expect(await fs.pathExists(loaded[1])).toBe(false)
  expect(await Bun.file(join(folder, 'manifest.json')).text()).toBe(manifest)
  expect(await Bun.file(archive).bytes()).toEqual(new Uint8Array(packageBytes))
})
test('rejects ambiguous archive roots, unsupported files and folders without a manifest', async () => {
  await using tmp = await temporary()
  const ambiguous = join(tmp.path, 'ambiguous.zip')
  await Bun.write(ambiguous, zipSync({
    'a/manifest.json': strToU8('{}'),
    'b/manifest.json': strToU8('{}'),
  }))
  const plain = join(tmp.path, 'plain.txt')
  await Bun.write(plain, 'hello')
  for (const source of [ambiguous, plain, join(tmp.path, 'absent.crx'), tmp.path]) {
    await using extensions = new SessionExtensions
    await expect(extensions.prepare([source])).rejects.toThrow(JSON.stringify(source))
  }
})
test('ZIP extraction rejects nonportable names, links and damaged entry contents', async () => {
  await using tmp = await temporary()
  const invalid = [zipSync({'bad:name': strToU8('text')}), zipSync({link: [strToU8('target'), {
    os: 3,
    attrs: 0o12_0777 << 16,
  }]})]
  const damaged = Buffer.from(zipSync({'data.txt': strToU8('check the bytes')}, {level: 0}))
  damaged[damaged.indexOf('check the bytes')] ^= 1
  for (const [index, archive] of [...invalid, damaged].entries()) {
    await expect(extractZip(Buffer.from(archive), join(tmp.path, String(index)))).rejects.toThrow()
  }
})
