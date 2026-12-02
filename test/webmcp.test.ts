import type {LaunchOptions} from '../src/browser/options.ts'
import type {ToolCallPage} from '../src/webmcp/ToolCallQueue.ts'
import type {ToolCall} from '../src/webmcp/toolCalls.ts'
import type {CDPSession, Page, Target} from 'puppeteer-core'

import {expect, mock, test, vi} from 'bun:test'
import {EventEmitter} from 'node:events'

import {defersNavigation, resolveOptions} from '../src/browser/options.ts'
import {invokePageTool} from '../src/webmcp/invokePageTool.ts'
import {PageToolCalls} from '../src/webmcp/PageToolCalls.ts'
import {ToolCallQueue} from '../src/webmcp/ToolCallQueue.ts'
import {resolveToolCalls} from '../src/webmcp/toolCalls.ts'

test('tool calls require named entries with JSON-compatible object arguments', () => {
  for (const value of [null, '', '   ', '[null]', '["a"]', '[[]]', '[{}]', '[{name:1}]', "[{name:' '}]", "[{name:'a', arguments:{}}]", ...['1', 'null', 'true', "'text'", '[]', '{nested:[NaN]}', '{number:-Infinity}'].map(arg => `[{name:'a', args:${arg}}]`)]) {
    expect(() => resolveToolCalls(value)).toThrow('--tool')
  }
  const args = {nested: [1, 2]}
  const {toolCalls} = resolveOptions({toolCalls: {
    name: 'a',
    args,
  }})
  args.nested.push(3)
  expect(toolCalls).toEqual([{
    name: 'a',
    args: {nested: [1, 2]},
  }])
})
test('only a leading bracket or brace selects JSON5 instead of a bare tool name', () => {
  for (const name of ['null', 'true', '42', 'a,b', 'read[0]']) {
    expect(resolveToolCalls(name)).toEqual([{name}])
  }
  expect(resolveToolCalls("  {name:'read', args:{index:0}}  ")).toEqual([{
    name: 'read',
    args: {index: 0},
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
const stubTarget = (page: ReturnType<typeof stubPage>, navigate = () => Promise.resolve({frameId: 'main'})) => {
  let invocation = 0
  const cdp = Object.assign(new EventEmitter, {
    send: mock((method: string, _params?: object) => {
      if (method === 'Page.navigate') {
        return navigate()
      }
      return Promise.resolve(method === 'WebMCP.invokeTool' ? {invocationId: String(++invocation)} : {})
    }),
    detach: mock(() => Promise.resolve()),
  })
  const target = {
    page: () => Promise.resolve(page),
    createCDPSession: () => Promise.resolve(cdp),
  } as unknown as Target
  return {
    target,
    cdp,
  }
}
const stubContext = (page: ReturnType<typeof stubPage>): ToolCallPage => ({
  page: page as unknown as Page,
  execute: (tool, args, signal) => tool.execute(args, {signal}),
})
const startQueue = async (page: ReturnType<typeof stubPage>, toolCalls: Array<ToolCall>, timeouts: Pick<LaunchOptions, 'toolCallTimeout' | 'toolChainTimeout'> = {}) => {
  const options = resolveOptions({
    toolCalls,
    ...timeouts,
  })
  const queue = new ToolCallQueue(stubContext(page), options)
  await queue.ready
  return queue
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
  using queue = await PageToolCalls.start(stubTarget(page).target, resolveOptions({toolCalls: [{name: 'missing'}]}), () => {
    throw new Error('Closing the page must not fail the run.')
  })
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
  const prepared = Promise.withResolvers<ToolCallPage>()
  const options = resolveOptions({
    toolCalls: [{name: 'missing'}],
    toolCallTimeout: 1,
    toolChainTimeout: 500,
  })
  using queue = new ToolCallQueue(prepared.promise, options)
  vi.advanceTimersByTime(400)
  const tools = mock(() => [])
  prepared.resolve(stubContext(stubPage({}, tools)))
  await queue.ready
  vi.advanceTimersByTime(100)
  await expect(queue.results).rejects.toThrow('WebMCP tool chain timed out after 500 ms')
  expect(tools).toHaveBeenCalledTimes(1) // Didn't wait for the one-second poll to wake up.
  expect(vi.getTimerCount()).toBe(0)
})
test('a stalled navigation can exhaust the chain deadline without starting the queue', async () => {
  using _clock = fakeClock()
  const prepared = Promise.withResolvers<ToolCallPage>()
  const options = resolveOptions({
    toolCalls: [{name: 'late'}],
    toolChainTimeout: 50,
  })
  using queue = new ToolCallQueue(prepared.promise, options)
  vi.advanceTimersByTime(50)
  await expect(queue.results).rejects.toThrow('--tool-chain-timeout')
  await expect(queue.ready).rejects.toThrow('--tool-chain-timeout')
  const tools = mock(() => [])
  prepared.resolve(stubContext(stubPage({}, tools)))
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
test.each([false, true])('only a committed main-frame reload replaces an active queue and starts a fresh chain deadline (objective: %s)', async toolObjective => {
  using _clock = fakeClock()
  const frame = {}
  const page = stubPage(frame, () => ['slow', 'last'].map(name => ({
    name,
    frame,
  })))
  const {target, cdp} = stubTarget(page)
  const nextInvocation = () => new Promise<void>(resolve => {
    const added = (name: string) => {
      if (name === 'WebMCP.toolResponded') {
        cdp.off('newListener', added)
        resolve()
      }
    }
    cdp.on('newListener', added)
  })
  const first = nextInvocation()
  const end = mock((_code: number) => {})
  using calls = await PageToolCalls.start(target, resolveOptions({
    toolCalls: [{name: 'slow'}, {name: 'last'}],
    toolCallsAlways: true,
    toolObjective,
    toolChainTimeout: 1000,
  }), end)
  const started = (frameId: string, loaderId: string, navigationType: string) => cdp.emit('Page.frameStartedNavigating', {
    frameId,
    loaderId,
    navigationType,
  })
  const commit = (id: string, loaderId: string, parentId?: string) => cdp.emit('Page.frameNavigated', {frame: {
    id,
    loaderId,
    parentId,
  }})
  const initial = calls.results
  await first
  vi.advanceTimersByTime(800)
  started('iframe', 'child', 'reload')
  commit('iframe', 'child', 'main')
  started('main', 'canceled', 'reload')
  started('main', 'other', 'differentDocument')
  commit('main', 'other')
  started('main', 'new', 'reloadBypassingCache')
  expect(calls.results).toBe(initial)
  expect(cdp.send).not.toHaveBeenCalledWith('WebMCP.cancelInvocation', {invocationId: '1'})
  const second = nextInvocation()
  commit('main', 'new')
  const replay = calls.results
  expect(replay).not.toBe(initial)
  expect(await initial).toEqual([])
  await second
  expect(end).not.toHaveBeenCalled()
  expect(cdp.send).toHaveBeenCalledWith('WebMCP.cancelInvocation', {invocationId: '1'})
  expect(cdp.listenerCount('WebMCP.toolResponded')).toBe(1)
  commit('main', 'new') // A second notification for the same document is not a second reload.
  expect(calls.results).toBe(replay)
  cdp.emit('WebMCP.toolResponded', {
    invocationId: '1',
    status: 'Error',
  }) // A late response for the old document.
  vi.advanceTimersByTime(999)
  const last = nextInvocation()
  cdp.emit('WebMCP.toolResponded', {
    invocationId: '2',
    status: 'Completed',
  })
  await last
  expect(end).not.toHaveBeenCalled()
  cdp.emit('WebMCP.toolResponded', {
    invocationId: '3',
    status: 'Completed',
    output: 'last',
  })
  expect(await replay).toEqual([undefined, 'last'])
  expect(cdp.listenerCount('WebMCP.toolResponded')).toBe(0)
  expect(end.mock.calls).toEqual(toolObjective ? [[0]] : [])
  page.emit('close')
  expect(vi.getTimerCount()).toBe(0)
  expect(cdp.listenerCount('Page.frameStartedNavigating')).toBe(0)
  expect(cdp.listenerCount('Page.frameNavigated')).toBe(0)
  expect(cdp.detach).toHaveBeenCalledTimes(1)
  expect(page.browser().listenerCount('disconnected')).toBe(0)
})
test('optional chain deadlines do not cancel initial navigation or execute late calls', async () => {
  using _clock = fakeClock()
  const navigating = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{frameId: string}>()
  const tools = mock(() => [])
  const {target} = stubTarget(stubPage({}, tools), () => {
    navigating.resolve()
    return response.promise
  })
  const fail = mock(() => {})
  const ready = PageToolCalls.start(target, resolveOptions({
    toolCalls: [{name: 'late'}],
    toolCallsRequired: false,
    toolChainTimeout: 50,
  }), fail)
  await navigating.promise
  vi.advanceTimersByTime(50)
  response.resolve({frameId: 'main'})
  using calls = await ready
  await expect(calls.results).rejects.toThrow('--tool-chain-timeout')
  expect(tools).not.toHaveBeenCalled()
  expect(fail).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
test('a superseded invocation is canceled even if the browser only assigns its ID after the reload', async () => {
  const invoked = Promise.withResolvers<{invocationId: string}>()
  const cdp = Object.assign(new EventEmitter, {send: mock((method: string) => (method === 'WebMCP.invokeTool' ? invoked.promise : Promise.resolve({})))})
  const stop = new AbortController
  const result = invokePageTool(cdp as unknown as CDPSession, 'main', 'slow', {}, stop.signal)
  stop.abort(new Error('superseded'))
  invoked.resolve({invocationId: 'late-id'})
  await expect(result).rejects.toThrow('superseded')
  expect(cdp.send).toHaveBeenCalledWith('WebMCP.cancelInvocation', {invocationId: 'late-id'})
  expect(cdp.listenerCount('WebMCP.toolResponded')).toBe(0)
})
test('an optional objective timeout ends the run without waiting for stalled navigation', async () => {
  using _clock = fakeClock()
  const navigating = Promise.withResolvers<void>()
  const {target, cdp} = stubTarget(stubPage({}, () => []), () => {
    navigating.resolve()
    return new Promise(() => {})
  })
  const end = mock((_code: number) => {})
  const ready = PageToolCalls.start(target, resolveOptions({
    toolCalls: 'late',
    toolObjective: true,
    toolCallsRequired: false,
    toolChainTimeout: 50,
  }), end)
  await navigating.promise
  vi.advanceTimersByTime(50)
  using calls = await ready
  await expect(calls.results).rejects.toThrow('--tool-chain-timeout')
  expect(end.mock.calls).toEqual([[0]])
  expect(cdp.detach).toHaveBeenCalledTimes(1)
})
test('an optional objective does not suppress browser setup errors', async () => {
  const {target} = stubTarget(stubPage({}, () => []))
  const ready = PageToolCalls.start(target, resolveOptions({
    toolCalls: 'test',
    toolCallsRequired: false,
    toolObjective: true,
  }), () => {}, () => Promise.reject(new Error('Failed to install extension.')))
  await expect(ready).rejects.toThrow('Failed to install extension.')
})
