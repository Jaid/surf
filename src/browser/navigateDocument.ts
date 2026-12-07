import type {ResolvedLaunchOptions} from './options.ts'
import type {CDPSession, Protocol, Target} from 'puppeteer-core'

import {logText, remoteText} from '../log/format.ts'
import {observeMainFrame} from './observeMainFrame.ts'

/** Run in the document selected by Page.navigate, not a late commit of the startup placeholder. */
const navigateWithEval = async (session: CDPSession, params: Protocol.Page.NavigateRequest, expression: string, always = false) => {
  const detach = () => session.detach().catch(() => {})
  try {
    await Promise.all([session.send('Page.enable'), session.send('Page.setLifecycleEventsEnabled', {enabled: true}), session.send('Runtime.enable')])
    let mainFrameId: string | undefined
    let pendingLoader: string | undefined
    let replay = false
    let contextId: string | undefined
    observeMainFrame(session, mainFrameId, always, (frame, reloaded) => {
      pendingLoader = frame.loaderId
      replay = reloaded
      mainFrameId = frame.id
      contextId = undefined
    })
    session.on('Runtime.executionContextCreated', ({context}) => {
      const world = context.auxData as {
        frameId: string
        isDefault: boolean
      } | undefined
      if (world?.isDefault && world.frameId === mainFrameId) {
        contextId = context.uniqueId
      }
    })
    const evaluate = async (uniqueContextId: string) => {
      try {
        // Pin the main world of this document. A navigation racing the command must not run the script on the next page.
        const {exceptionDetails} = await session.send('Runtime.evaluate', {
          expression,
          uniqueContextId,
          awaitPromise: true,
          objectGroup: uniqueContextId,
        })
        if (always) {
          await session.send('Runtime.releaseObjectGroup', {objectGroup: uniqueContextId})
        }
        if (exceptionDetails) {
          console.error(logText(`--eval failed: ${exceptionDetails.exception ? remoteText(exceptionDetails.exception) : exceptionDetails.text}`))
        }
      } catch (error) {
        if (!session.detached) {
          console.error(logText(`--eval failed: ${String(error)}`))
        }
      } finally {
        if (!always) {
          await detach()
        }
      }
    }
    const navigation = session.send('Page.navigate', params)
    session.on('Page.lifecycleEvent', ({frameId, loaderId, name}) => {
      if (name !== 'DOMContentLoaded' || frameId !== mainFrameId || loaderId !== pendingLoader || !contextId) {
        return
      }
      pendingLoader = undefined
      const uniqueContextId = contextId
      const reloaded = replay
      void navigation.then(initial => {
        if (contextId === uniqueContextId && (initial.loaderId === loaderId || reloaded)) {
          return evaluate(uniqueContextId)
        }
      }, () => {}) // The launch itself reports navigation failures.
    })
    return await navigation
  } catch (error) {
    await detach()
    throw error
  }
}

export const navigateDocument = async (target: Target, options: ResolvedLaunchOptions, toolSession?: CDPSession) => {
  const params = {url: options.url}
  if (toolSession && options.eval === undefined) {
    return toolSession.send('Page.navigate', params)
  }
  const session = await target.createCDPSession()
  if (options.eval !== undefined) {
    // Reload evaluation can outlive a one-shot tool chain, so it owns its session.
    return navigateWithEval(session, params, options.eval, options.evalAlways)
  }
  try {
    return await session.send('Page.navigate', params)
  } finally {
    await session.detach().catch(() => {})
  }
}
