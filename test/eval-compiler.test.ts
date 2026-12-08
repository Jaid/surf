import {expect, test} from 'bun:test'
import {tmpdir} from 'node:os'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'

import {prepareEval} from '../src/browser/evalCompiler.ts'

const browser = (product: string, agent = '') => ({
  version: async () => product,
  userAgent: async () => agent,
})
const chromium = browser('HeadlessChrome/155.0.8059.39')
test('Babel strips TypeScript, ignores local configuration and targets the actual Chromium major', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-eval-ts-'))
  const file = join(tmp.path, 'test.ts')
  await Bun.write(join(tmp.path, '.babelrc'), '{bad config')
  await Bun.write(file, 'import type {Options} from "./types.ts"; const options: Options = window.options; document.title = options?.title')
  const source = {evalFile: file}
  const modern = await prepareEval(source, chromium)
  expect(modern).toContain('options?.title')
  expect(modern).not.toContain('Options')
  expect(modern).not.toContain('export {}')
  const older = await prepareEval(source, browser('Vendor/1.2.3', 'Mozilla/5.0 Chrome/70.0.3538.110 Safari/537.36'))
  expect(older).not.toContain('?.')
  // The actual engine product takes precedence over a user-agent override.
  expect(await prepareEval(source, browser('Chromium/155.1', 'Chrome/70.0'))).toBe(modern)
  await expect(prepareEval(source, browser('Unknown/1.0'))).rejects.toThrow('Chromium engine version')
})
test('eval-file handles plain JavaScript and reports file and compiler errors with the path', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-eval-js-'))
  const file = join(tmp.path, 'page.js')
  const source = {evalFile: file}
  await expect(prepareEval(source, chromium)).rejects.toThrow(`--eval-file ${JSON.stringify(file)}`)
  // In JS these are comparisons; in TS this parses as a call with a type argument.
  await Bun.write(file, 'window.compared = x < y > (z)')
  expect(await prepareEval(source, chromium)).toContain('x < y > z')
  await Bun.write(file, 'const = ;')
  await expect(prepareEval(source, chromium)).rejects.toThrow(`--eval-file ${JSON.stringify(file)}`)
  await Bun.write(file, 'import "./dependency.js"')
  await expect(prepareEval(source, chromium)).rejects.toThrow('Static runtime imports and exports are not supported')
})
test('inline eval compiles as TypeScript by default and identifies the source on failure', async () => {
  const code = await prepareEval({eval: 'const width: string = "100vh"; document.body.style.width = width'}, chromium)
  expect(code).toContain('document.body.style.width = width')
  expect(code).not.toContain(': string')
  await expect(prepareEval({eval: 'const width: = 42'}, chromium)).rejects.toThrow('Could not prepare --eval:')
})
test('false passes inline and file contents through unchanged without querying the browser', async () => {
  const unreachable = {
    version: () => {
      throw new Error('unexpected version query')
    },
    userAgent: () => {
      throw new Error('unexpected user agent query')
    },
  }
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-eval-raw-'))
  const file = join(tmp.path, 'page.ts')
  const raw = '  // unchanged\r\nconst width: string = "100vh";\r\n'
  await Bun.write(file, raw)
  expect(await prepareEval({
    eval: raw,
    evalCompiler: false,
  }, unreachable)).toBe(raw)
  expect(await prepareEval({
    evalFile: file,
    evalCompiler: false,
  }, unreachable)).toBe(raw)
})
