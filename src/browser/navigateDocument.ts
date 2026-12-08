import type {ResolvedLaunchOptions} from './options.ts'
import type {CDPSession, Protocol, Target} from 'puppeteer-core'

import {logText, remoteText} from '../log/format.ts'
import {defaultEvalTiming} from './evalTiming.ts'
import {observeMainFrame} from './observeMainFrame.ts'

const lifecycleEvents = {
  'dom-ready': 'DOMContentLoaded',
  'page-load': 'load',
  'network-idle': 'networkIdle',
} as const
/** Run in the document selected by Page.navigate, not a late commit of the startup placeholder. */
const navigateWithEval = async (session: CDPSession, expression: string, {url, evalTiming = defaultEvalTiming, evalAlways = false}: ResolvedLaunchOptions) => {
  const detach = () => session.detach().catch(() => {})
  try {
    await Promise.all([session.send('Page.enable'), session.send('Page.setLifecycleEventsEnabled', {enabled: true}), session.send('Runtime.enable')])
    let mainFrameId: string | undefined
    const navigation: {
      initial?: Protocol.Page.NavigateResponse
      pendingLoader?: string
    } = {}
    let milestoneReached = false
    let replay = false
    let contextId: string | undefined
    const evaluate = async (uniqueContextId: string) => {
      // Pin the main world of this document. A navigation racing the command must not run the script on the next page.
      const {exceptionDetails} = await session.send('Runtime.evaluate', {
        expression,
        uniqueContextId,
        awaitPromise: true,
        objectGroup: uniqueContextId,
      })
      if (evalAlways) {
        await session.send('Runtime.releaseObjectGroup', {objectGroup: uniqueContextId})
      }
      if (exceptionDetails) {
        console.error(logText(`--eval failed: ${exceptionDetails.exception ? remoteText(exceptionDetails.exception) : exceptionDetails.text}`))
      }
    }
    const runIfReady = () => {
      if (!navigation.initial || !milestoneReached || !navigation.pendingLoader || !contextId) {
        return
      }
      const eligible = navigation.initial.loaderId === navigation.pendingLoader || replay
      navigation.pendingLoader = undefined
      if (eligible) {
        void evaluate(contextId).catch(error => {
          if (!session.detached) {
            console.error(logText(`--eval failed: ${String(error)}`))
          }
        }).finally(() => (evalAlways ? undefined : detach()))
      }
    }
    observeMainFrame(session, mainFrameId, evalAlways, (frame, reloaded) => {
      navigation.pendingLoader = frame.loaderId
      replay = reloaded
      mainFrameId = frame.id
      contextId = undefined
      milestoneReached = evalTiming === 'context-ready'
    })
    session.on('Runtime.executionContextCreated', ({context}) => {
      const world = context.auxData as {
        frameId: string
        isDefault: boolean
      } | undefined
      if (world?.isDefault && world.frameId === mainFrameId) {
        contextId = context.uniqueId
        runIfReady()
      }
    })
    if (evalTiming !== 'context-ready') {
      session.on('Page.lifecycleEvent', ({frameId, loaderId, name}) => {
        if (frameId === mainFrameId && loaderId === navigation.pendingLoader && name === lifecycleEvents[evalTiming]) {
          milestoneReached = true
          runIfReady()
        }
      })
    }
    navigation.initial = await session.send('Page.navigate', {url})
    runIfReady() // The context and milestone may already have arrived before the navigation response.
    return navigation.initial
  } catch (error) {
    await detach()
    throw error
  }
}

export const navigateDocument = async (target: Target, options: ResolvedLaunchOptions, toolSession?: CDPSession) => {
  let expression = options.eval
  if (options.evalFile !== undefined) {
    const {compileEvalFile} = await import('./compileEvalFile.ts')
    expression = await compileEvalFile(options.evalFile, target.browser())
  }
  const params = {url: options.url}
  if (toolSession && expression === undefined) {
    return toolSession.send('Page.navigate', params)
  }
  const session = await target.createCDPSession()
  if (expression !== undefined) {
    // Reload evaluation can outlive a one-shot tool chain, so it owns its session.
    return navigateWithEval(session, expression, options)
  }
  try {
    return await session.send('Page.navigate', params)
  } finally {
    await session.detach().catch(() => {})
  }
}
