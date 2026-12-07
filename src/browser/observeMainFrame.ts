import type {CDPSession, Protocol} from 'puppeteer-core'

/** A reload request can be canceled or replaced. Only a commit of its exact loader counts. */
export const observeMainFrame = (session: CDPSession, mainFrameId: string | undefined, watchReloads: boolean, onCommit: (frame: Protocol.Page.Frame, reloaded: boolean) => void) => {
  let reloadLoader: string | undefined
  const started = ({frameId, loaderId, navigationType}: Protocol.Page.FrameStartedNavigatingEvent) => {
    if (frameId === mainFrameId) {
      reloadLoader = navigationType === 'reload' || navigationType === 'reloadBypassingCache' ? loaderId : undefined
    }
  }
  const committed = ({frame}: Protocol.Page.FrameNavigatedEvent) => {
    if (!frame.parentId) {
      mainFrameId = frame.id
      const reloaded = frame.loaderId === reloadLoader
      reloadLoader = undefined
      onCommit(frame, reloaded)
    }
  }
  if (watchReloads) {
    session.on('Page.frameStartedNavigating', started)
  }
  session.on('Page.frameNavigated', committed)
  return () => {
    session.off('Page.frameStartedNavigating', started)
    session.off('Page.frameNavigated', committed)
  }
}
