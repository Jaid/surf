import {expect, test} from 'bun:test'
import {tmpdir} from 'node:os'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'

import {compileEvalFile} from '../src/browser/compileEvalFile.ts'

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
  const modern = await compileEvalFile(file, chromium)
  expect(modern).toContain('options?.title')
  expect(modern).not.toContain('Options')
  expect(modern).not.toContain('export {}')
  const older = await compileEvalFile(file, browser('Vendor/1.2.3', 'Mozilla/5.0 Chrome/70.0.3538.110 Safari/537.36'))
  expect(older).not.toContain('?.')
  // The actual engine product takes precedence over a user-agent override.
  expect(await compileEvalFile(file, browser('Chromium/155.1', 'Chrome/70.0'))).toBe(modern)
  await expect(compileEvalFile(file, browser('Unknown/1.0'))).rejects.toThrow('Chromium engine version')
})
test('eval-file handles plain JavaScript and reports file and compiler errors with the path', async () => {
  await using tmp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'surf-eval-js-'))
  const file = join(tmp.path, 'page.js')
  await expect(compileEvalFile(file, chromium)).rejects.toThrow(`--eval-file ${JSON.stringify(file)}`)
  // In JS these are comparisons; in TS this parses as a call with a type argument.
  await Bun.write(file, 'window.compared = x < y > (z)')
  expect(await compileEvalFile(file, chromium)).toContain('x < y > z')
  await Bun.write(file, 'const = ;')
  await expect(compileEvalFile(file, chromium)).rejects.toThrow(`--eval-file ${JSON.stringify(file)}`)
  await Bun.write(file, 'import "./dependency.js"')
  await expect(compileEvalFile(file, chromium)).rejects.toThrow('Static runtime imports and exports are not supported')
})
