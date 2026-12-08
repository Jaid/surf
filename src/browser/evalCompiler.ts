import type {LaunchOptions} from './options.ts'
import type {Browser} from 'puppeteer-core'

export type EvalCompiler = 'babel' | false
export const defaultEvalCompiler: EvalCompiler = 'babel'

export const parseEvalCompiler = (value: false | string): EvalCompiler => {
  if (value === 'false' || value === false) {
    return false
  }
  if (value === 'babel') {
    return value
  }
  throw new Error('--eval-compiler must be babel or false.')
}

export const prepareEval = async ({eval: inline, evalFile, evalCompiler = defaultEvalCompiler}: Pick<LaunchOptions, 'eval' | 'evalCompiler' | 'evalFile'>, browser: Pick<Browser, 'userAgent' | 'version'>) => {
  try {
    const source = evalFile === undefined ? inline : await Bun.file(evalFile).text()
    if (source === undefined || evalCompiler === false) {
      return source
    }
    const {compileEval} = await import('./compileEval.ts')
    return await compileEval(source, evalFile ?? 'inline.ts', browser)
  } catch (error) {
    const option = evalFile === undefined ? '--eval' : `--eval-file ${JSON.stringify(evalFile)}`
    throw new Error(`Could not prepare ${option}: ${String(error)}`, {cause: error})
  }
}
