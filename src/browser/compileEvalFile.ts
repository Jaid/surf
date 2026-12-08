import type {PluginObject, PresetItem} from '@babel/core'
import type {Browser} from 'puppeteer-core'

import {transformAsync} from '@babel/core'
import presetEnv from '@babel/preset-env'
import presetTypeScript from '@babel/preset-typescript'
import {basename} from 'forward-slash-path'

type BrowserVersion = Pick<Browser, 'userAgent' | 'version'>

const chromiumMajor = async (browser: BrowserVersion) => {
  const product = await browser.version()
  const version = /^(?:Chrome|Chromium|HeadlessChrome)\/(\d+)\b/.exec(product)?.[1]
    ?? /\b(?:Chrome|Chromium|HeadlessChrome)\/(\d+)\b/.exec(await browser.userAgent())?.[1]
  if (!version) {
    throw new Error(`Could not determine the Chromium engine version for ${JSON.stringify(product)}.`)
  }
  return version
}
// Runtime.evaluate runs a script, not a module. Babel can emit `export {}` even if all imports were type-only.
const pageScript = (): PluginObject => ({
  post(file) {
    for (const statement of file.path.get('body')) {
      if (statement.isExportNamedDeclaration() && !statement.node.source && !statement.node.declaration && !statement.node.specifiers.length) {
        statement.remove()
      } else if (statement.isImportOrExportDeclaration()) {
        throw statement.buildCodeFrameError('Use a self-contained page script. Static runtime imports and exports are not supported.')
      }
    }
  },
})

export const compileEvalFile = async (filename: string, browser: BrowserVersion) => {
  try {
    const [code, chrome] = await Promise.all([Bun.file(filename).text(), chromiumMajor(browser)])
    const presets: Array<PresetItem> = [[presetEnv, {modules: false}]]
    if (/\.[cm]?ts$/i.test(filename)) {
      // Parse TS as a page script regardless of its module suffix; .cts must not emit CommonJS.
      presets.push([presetTypeScript, {ignoreExtensions: true}])
    }
    const result = await transformAsync(code, {
      filename,
      configFile: false,
      babelrc: false,
      inputSourceMap: false,
      sourceType: 'unambiguous',
      targets: {chrome},
      presets,
      plugins: [pageScript],
    })
    if (typeof result?.code !== 'string') {
      throw new TypeError('Babel returned no script.')
    }
    return `${result.code}\n//# sourceURL=surf-eval/${encodeURIComponent(basename(filename))}`
  } catch (error) {
    throw new Error(`Could not prepare --eval-file ${JSON.stringify(filename)}: ${String(error)}`, {cause: error})
  }
}
