import type {CDPSession, Protocol} from 'puppeteer-core'

import {addAbortListener} from 'node:events'

/** A destroyed document need not send toolResponded. Unlike WebMCPTool.execute(), release our response listener even in that case. */
export const invokePageTool = async (session: CDPSession, frameId: string, toolName: string, input: object, signal: AbortSignal) => {
  const {invocationId} = await session.send('WebMCP.invokeTool', {
    frameId,
    toolName,
    input,
  })
  const response = Promise.withResolvers<Protocol.WebMCP.ToolRespondedEvent>()
  const receive = (event: Protocol.WebMCP.ToolRespondedEvent) => {
    if (event.invocationId === invocationId) {
      response.resolve(event)
    }
  }
  session.on('WebMCP.toolResponded', receive)
  try {
    // addAbortListener also runs if the deadline expired before Chromium returned the invocation ID.
    using _listener = addAbortListener(signal, () => {
      void session.send('WebMCP.cancelInvocation', {invocationId}).catch(() => {})
      response.reject(signal.reason)
    })
    return await response.promise
  } finally {
    session.off('WebMCP.toolResponded', receive)
  }
}
