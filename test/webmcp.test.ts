import type {LaunchOptions} from '../src/browser/options.ts'
import type {ToolCall} from '../src/webmcp/toolCalls.ts'
import type {Page} from 'puppeteer-core'

import {expect, mock, test, vi} from 'bun:test'
import {EventEmitter} from 'node:events'

import {defersNavigation, resolveOptions} from '../src/browser/options.ts'
import {ToolCallQueue} from '../src/webmcp/ToolCallQueue.ts'
import {resolveToolCalls} from '../src/webmcp/toolCalls.ts'

test('tool calls require named entries with JSON-compatible object arguments', () => {
  for (const value of ['null', '[null]', '[[]]', '[{}]', '[{name:1}]', "[{name:' '}]", "[{name:'a', arguments:{}}]", ...['1', 'null', 'true', "'text'", '[]', '{nested:[NaN]}', '{number:-Infinity}'].map(arg => `[{name:'a', args:${arg}}]`)]) {
    expect(() => resolveToolCalls(value)).toThrow('--tool-calls')
  }
  const args = {nested: [1, 2]}
  const calls = resolveToolCalls([{
    name: 'a',
    args,
  }])
  args.nested.push(3)
  expect(calls).toEqual([{
    name: 'a',
    args: {nested: [1, 2]},
  }])
})
test('only a nonempty queue enables WebMCP and defers navigation', () => {
  for (const toolCalls of [undefined, '[]', []]) {
    const options = resolveOptions({toolCalls})
    expect(options.toolCalls).toEqual([])
    expect(options.args).toEqual([])
    expect(defersNavigation(options)).toBe(false)
  }
  const toolCalls = [{name: 'test'}]
  const options = resolveOptions({toolCalls})
  expect(defersNavigation(options)).toBe(true)
  expect(resolveOptions(options).args).toEqual(['--enable-features=WebMCP'])
  const args = ['--headless=new', '--enable-features=Foo,WebMCP<Trial']
  expect(resolveOptions({
    toolCalls,
    args,
  }).args).toEqual(args)
  expect(() => resolveOptions({
    toolCalls,
    args: ['--disable-features=Foo,WebMCP'],
  })).toThrow('--disable-features')
})
const stubPage = (frame: object, tools: () => Array<unknown>) => {
  const browser = Object.assign(new EventEmitter, {connected: true})
  return Object.assign(new EventEmitter, {
    browser: () => browser,
    isClosed: () => false,
    mainFrame: () => frame,
    webmcp: {tools},
  })
}
const startQueue = (page: ReturnType<typeof stubPage>, toolCalls: Array<ToolCall>, timeouts: Pick<LaunchOptions, 'toolCallTimeout' | 'toolChainTimeout'> = {}) => {
  const options = resolveOptions({
    toolCalls,
    ...timeouts,
  })
  return ToolCallQueue.start(() => Promise.resolve(page as unknown as Page), options)
}
const fakeClock = () => {
  vi.useFakeTimers()
  return {[Symbol.dispose]: () => vi.useRealTimers()}
}
const controlledTool = (frame: object, name: string) => {
  const started = Promise.withResolvers<AbortSignal>()
  const response = Promise.withResolvers<{status: string}>()
  return {
    started: started.promise,
    complete: () => response.resolve({status: 'Completed'}),
    tool: {
      frame,
      name,
      execute: (_args: object, {signal}: {signal: AbortSignal}) => {
        started.resolve(signal)
        return response.promise
      },
    },
  }
}
test('does not even look up the next tool until the previous call returns', async () => {
  const frame = {}
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{
    output: number
    status: string
  }>()
  const execute = mock((args: object) => {
    started.resolve()
    return response.promise
  })
  const tools = mock(() => [{
    name: 'test',
    frame,
    execute,
  }])
  const page = stubPage(frame, tools)
  using queue = await startQueue(page, [{
    name: 'test',
    args: {first: true},
  }, {name: 'test'}])
  await started.promise
  expect(tools).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledTimes(1)
  response.resolve({
    status: 'Completed',
    output: 42,
  })
  expect(await queue.results).toEqual([42, 42])
  expect(tools).toHaveBeenCalledTimes(2)
  expect(execute.mock.calls.map(([args]) => args)).toEqual([{first: true}, {}])
})
test('polls immediately, backs off after 60 checks and cancels a minute wait on page close', async () => {
  using _clock = fakeClock()
  const mainFrame = {}
    // An identically named iframe tool must not receive the arguments intended for the page.
  const tools = mock(() => [{
    name: 'missing',
    frame: {},
  }])
  const page = stubPage(mainFrame, tools)
  using queue = await startQueue(page, [{name: 'missing'}])
  expect(tools).toHaveBeenCalledTimes(1)
  for (let check = 2; check <= 60; check++) {
    vi.advanceTimersByTime(1000)
    await Promise.resolve()
    expect(tools).toHaveBeenCalledTimes(check)
  }
  for (let minute = 0; minute < 3; minute++) {
    vi.advanceTimersByTime(59_999)
    await Promise.resolve()
    expect(tools).toHaveBeenCalledTimes(60 + minute)
    vi.advanceTimersByTime(1)
    await Promise.resolve()
    expect(tools).toHaveBeenCalledTimes(61 + minute)
  }
  page.emit('close')
  expect(await queue.results).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
  expect(page.listenerCount('close')).toBe(0)
  expect(page.browser().listenerCount('disconnected')).toBe(0)
})
test('tool deadlines validate the timer range and can be disabled independently', () => {
  expect(resolveOptions({toolCallTimeout: 0})).toMatchObject({
    toolCallTimeout: 0,
    toolChainTimeout: 900_000,
  })
  expect(resolveOptions({toolChainTimeout: 0})).toMatchObject({
    toolCallTimeout: 300_000,
    toolChainTimeout: 0,
  })
  for (const value of [-1, 0.5, Number.NaN, Infinity, 2_147_483_648]) {
    expect(() => resolveOptions({toolCallTimeout: value})).toThrow('tool-call-timeout')
    expect(() => resolveOptions({toolChainTimeout: value})).toThrow('tool-chain-timeout')
  }
})
test('each invocation gets a fresh deadline after discovery, and a timed-out call cannot advance the queue', async () => {
  using _clock = fakeClock()
  const frame = {}
  let registered = false
  const first = controlledTool(frame, 'first')
  const second = controlledTool(frame, 'second')
  const never = mock(() => {})
  const page = stubPage(frame, () => (registered ? [first.tool, second.tool, {
    frame,
    name: 'never',
    execute: never,
  }] : []))
  using queue = await startQueue(page, [{name: 'first'}, {name: 'second'}, {name: 'never'}], {
    toolCallTimeout: 100,
    toolChainTimeout: 0,
  })
  registered = true
  vi.advanceTimersByTime(1000) // Discovery outlasts the per-call limit.
  await first.started
  vi.advanceTimersByTime(99)
  first.complete()
  const signal = await second.started
  vi.advanceTimersByTime(99)
  expect(signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(signal.aborted).toBe(true)
  await expect(queue.results).rejects.toThrow('WebMCP tool "second" timed out after 100 ms')
  second.complete() // The browser need not honor cancellation promptly.
  await Promise.resolve()
  expect(never).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
test('the chain deadline includes page preparation and interrupts polling before the first tool appears', async () => {
  using _clock = fakeClock()
  const prepared = Promise.withResolvers<Page>()
  const options = resolveOptions({
    toolCalls: [{name: 'missing'}],
    toolCallTimeout: 1,
    toolChainTimeout: 500,
  })
  const ready = ToolCallQueue.start(() => prepared.promise, options)
  vi.advanceTimersByTime(400)
  const tools = mock(() => [])
  prepared.resolve(stubPage({}, tools) as unknown as Page)
  using queue = await ready
  vi.advanceTimersByTime(100)
  await expect(queue.results).rejects.toThrow('WebMCP tool chain timed out after 500 ms')
  expect(tools).toHaveBeenCalledTimes(1) // Didn't wait for the one-second poll to wake up.
  expect(vi.getTimerCount()).toBe(0)
})
test('a stalled navigation can exhaust the chain deadline without starting the queue', async () => {
  using _clock = fakeClock()
  const prepared = Promise.withResolvers<Page>()
  const options = resolveOptions({
    toolCalls: [{name: 'late'}],
    toolChainTimeout: 50,
  })
  const ready = ToolCallQueue.start(() => prepared.promise, options)
  vi.advanceTimersByTime(50)
  await expect(ready).rejects.toThrow('--tool-chain-timeout')
  const tools = mock(() => [])
  prepared.resolve(stubPage({}, tools) as unknown as Page)
  await Promise.resolve()
  expect(tools).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
test('the chain budget is not renewed after a successful call and can cancel a running invocation', async () => {
  using _clock = fakeClock()
  const frame = {}
  const first = controlledTool(frame, 'first')
  const second = controlledTool(frame, 'second')
  const page = stubPage(frame, () => [first.tool, second.tool])
  using queue = await startQueue(page, [{name: 'first'}, {name: 'second'}], {
    toolCallTimeout: 900,
    toolChainTimeout: 1000,
  })
  await first.started
  vi.advanceTimersByTime(800)
  first.complete()
  const signal = await second.started
  vi.advanceTimersByTime(199)
  expect(signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(signal.aborted).toBe(true)
  await expect(queue.results).rejects.toThrow('--tool-chain-timeout')
  expect(vi.getTimerCount()).toBe(0)
})
test('disabling both deadlines leaves a long-running invocation alone', async () => {
  using _clock = fakeClock()
  const frame = {}
  const slow = controlledTool(frame, 'slow')
  using queue = await startQueue(stubPage(frame, () => [slow.tool]), [{name: 'slow'}], {
    toolCallTimeout: 0,
    toolChainTimeout: 0,
  })
  const signal = await slow.started
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(1_800_000)
  expect(signal.aborted).toBe(false)
  slow.complete()
  expect(await queue.results).toHaveLength(1)
})
