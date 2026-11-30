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
  using queue = new ToolCallQueue(page as unknown as Page, [{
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
  vi.useFakeTimers()
  try {
    const mainFrame = {}
    // An identically named iframe tool must not receive the arguments intended for the page.
    const tools = mock(() => [{
      name: 'missing',
      frame: {},
    }])
    const page = stubPage(mainFrame, tools)
    using queue = new ToolCallQueue(page as unknown as Page, [{name: 'missing'}])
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
  } finally {
    vi.useRealTimers()
  }
})
