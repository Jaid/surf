export type ToolCall = {
  args?: Record<string, unknown>
  name: string
}

export const toolCallDefaults = {
  toolCallsAlways: false,
  toolCallsRequired: true,
  toolCallTimeout: 300_000,
  toolChainTimeout: 900_000,
}
export type ToolCallOptions = Partial<typeof toolCallDefaults> & {
  toolCalls?: ReadonlyArray<ToolCall> | string
}
export const hasToolCallOverrides = (options: ToolCallOptions) => options.toolCallsAlways !== undefined || options.toolCallsRequired !== undefined || options.toolCallTimeout !== undefined || options.toolChainTimeout !== undefined

const hasWebMcp = (features: string) => features.split(',').some(feature => /^\*?WebMCP(?:[:<]|$)/.test(feature.trim()))
const switchIndex = (args: Array<string>, name: string) => args.findLastIndex(arg => arg === name || arg.startsWith(`${name}=`))

/** Chromium uses the last --enable-features switch, so extend it rather than masking passthrough features. */
export const enableWebMcp = (args: Array<string>) => {
  const disabled = args[switchIndex(args, '--disable-features')]
  if (disabled && hasWebMcp(disabled.slice('--disable-features='.length))) {
    throw new Error('--tool-calls cannot be combined with --disable-features=WebMCP.')
  }
  const prefix = '--enable-features='
  const index = switchIndex(args, '--enable-features')
  if (index === -1) {
    return [...args, `${prefix}WebMCP`]
  }
  const features = args[index].slice(prefix.length)
  return hasWebMcp(features) ? args : args.with(index, `${prefix}${features ? `${features},` : ''}WebMCP`)
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const resolveToolCalls = (input: unknown = []): Array<ToolCall> => {
  if (typeof input === 'string') {
    try {
      input = Bun.JSON5.parse(input)
    } catch (error) {
      throw new Error(`--tool-calls expects a JSON5 array: ${String(error)}`, {cause: error})
    }
  }
  if (!Array.isArray(input)) {
    throw new TypeError('--tool-calls expects an array of {name, args?} objects.')
  }
  return Array.from(input, (call: unknown, index) => {
    const label = `--tool-calls[${index}]`
    if (!isRecord(call) || typeof call.name !== 'string' || !call.name.trim() || Object.keys(call).some(key => key !== 'name' && key !== 'args')) {
      throw new Error(`${label} must be a {name, args?} object with a nonempty tool name.`)
    }
    if (call.args === undefined) {
      return {name: call.name}
    }
    // Snapshot the arguments the browser will actually receive. In particular, don't silently turn JSON5 Infinity or NaN into JSON null.
    const json = JSON.stringify(call.args, (_key, value: unknown) => {
      if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) || Array.isArray(value) || isRecord(value)) {
        return value
      }
      throw new Error(`${label}.args must contain only JSON values with finite numbers.`)
    })
    const args: unknown = JSON.parse(json)
    if (!isRecord(args)) {
      throw new Error(`${label}.args must be a JSON object.`)
    }
    return {
      name: call.name,
      args,
    }
  })
}
