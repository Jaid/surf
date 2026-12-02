import type {SessionExtensions} from '../extensions/SessionExtensions.ts'
import type {IconOverride} from '../icon/IconOverride.ts'
import type {PageToolCalls} from '../webmcp/PageToolCalls.ts'
import type {LaunchOptions, ResolvedLaunchOptions} from './options.ts'
import type {Browser} from 'puppeteer-core'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'
import puppeteer from 'puppeteer-core'

import {BrowserLog} from '../log/BrowserLog.ts'
import {navigateInitialPage} from './navigateInitialPage.ts'
import {browserArguments, defersNavigation, resolveOptions} from './options.ts'
import {resolveExecutable} from './resolveExecutable.ts'
import {UserData} from './UserData.ts'

/** how long closed pages get to send their last requests before the browser shuts down */
const pageExitGraceMs = 1000

export class BrowserSession {
  static async launch(input: LaunchOptions = {}) {
    const session = await BrowserSession.launchSupervised(input)
    if (session.options.toolObjective) {
      void session.outcome.then(() => session.close()).catch(error => console.error('Could not close the tool objective session:', error))
    }
    return session
  }

  /** The owner awaits outcome and disposes the session itself, e.g. after saving an active trace. */
  static async launchSupervised(input: LaunchOptions = {}) {
    const options = resolveOptions(input)
    const executable = await resolveExecutable(options.executableFile)
    if (options.downloadFolder !== undefined) {
      await fs.mkdir(options.downloadFolder, {recursive: true})
    }
    const resources = new AsyncDisposableStack
    let browser: Browser | undefined
    let log: BrowserLog | undefined
    try {
      let extensions: SessionExtensions | undefined
      if (options.extensions.length) {
        const {SessionExtensions} = await import('../extensions/SessionExtensions.ts')
        extensions = resources.use(new SessionExtensions)
        await extensions.prepare(options.extensions)
      }
      const userData = await UserData.create(options.userDataDir, options.profile, options.downloadFolder)
      resources.defer(() => userData.dispose())
      const args = browserArguments(options, userData.path)
      browser = await puppeteer.launch({
        executablePath: executable,
        args,
        ignoreDefaultArgs: true,
        headless: false,
        defaultViewport: null,
        timeout: options.timeout,
        protocolTimeout: options.timeout,
        waitForInitialPage: true,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      }).catch((error: unknown) => {
        throw new Error(`Browser launch failed. The user data directory must not already be in use; Chrome also requires a non-default data directory for remote debugging.\n${String(error)}`, {cause: error})
      })
      const session = new BrowserSession(browser, userData, options, executable, args, resources, extensions)
      if (options.grant.length) {
        const {origin} = new URL(options.url)
        await browser.setPermission(origin, ...options.grant.map(name => ({
          permission: {name},
          state: 'granted' as const,
        })))
      }
      if (options.printLog.length) {
        log = await BrowserLog.attach(browser, options.printLog)
        session.log = log
      }
      if (defersNavigation(options)) {
        session.toolCalls = await navigateInitialPage(browser, options, session.toolOutcome.resolve, extensions && (() => extensions.install(session.browser)))
      }
      if (options.betterIcon) {
        try {
          const {IconOverride} = await import('../icon/IconOverride.ts')
          session.icon = await IconOverride.start(session)
        } catch (error) {
          console.error('Custom icon support unavailable; keeping the browser icon:', error)
        }
      }
      return session
    } catch (error) {
      await using rollback = resources
      if (browser) {
        rollback.use(browser)
      }
      if (log) {
        rollback.use(log)
      }
      throw error
    }
  }
  readonly exited: Promise<number>
  /** The browser’s exit code, or the tool chain’s exit code when it ends the session. */
  readonly outcome: Promise<number>
  readonly pid: number

  private closing?: Promise<void>
  private icon?: IconOverride
  private log?: BrowserLog
  private toolCalls?: PageToolCalls
  private readonly toolOutcome = Promise.withResolvers<number>()

  private constructor(
    readonly browser: Browser,
    readonly userData: UserData,
    readonly options: ResolvedLaunchOptions,
    readonly executable: string,
    readonly args: Array<string>,
    private readonly resources: AsyncDisposableStack,
    private readonly extensions?: SessionExtensions,
  ) {
    const child = browser.process()!
    this.pid = child.pid!
    this.exited = new Promise<number>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(child.exitCode ?? 1)
      } else {
        child.once('exit', code => resolve(code ?? 1))
      }
    })
    this.outcome = Promise.race([this.exited, this.toolOutcome.promise])
  }

  get info() {
    return {
      pid: this.pid,
      executable: this.executable,
      userDataDir: this.userData.path,
      temporary: this.userData.temporary,
      url: this.options.url,
      webSocketDebuggerUrl: this.browser.wsEndpoint(),
      ...this.extensions ? {extensions: this.extensions.installed} : {},
    }
  }

  /** Results of the latest chain when read. Failure rejects even for optional calls; closure or replacement returns the completed prefix. */
  get toolCallResults(): Promise<Array<unknown>> {
    return this.toolCalls?.results ?? Promise.resolve([])
  }

  close() {
    this.closing ??= this.dispose()
    return this.closing
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }

  /** Closes every tab the way a user would. Browser.close alone ends the renderers without pagehide, so pages could not send their last keepalive requests. */
  private async closePages() {
    if (!this.browser.connected) {
      return
    }
    const pages = await this.browser.pages().catch(() => [])
    if (!pages.length) {
      return
    }
    await Promise.allSettled(pages.map(page => page.close()))
    // Keepalive requests outlive their tab in the network service, where CDP cannot watch them, and Browser.close would cut them off, even while they wait for a CORS preflight.
    await Bun.sleep(pageExitGraceMs)
  }

  private async dispose() {
    try {
      this.toolCalls?.[Symbol.dispose]()
      // Before the log goes away, so it still prints what the pages send while closing.
      await this.closePages()
      await this.log?.[Symbol.asyncDispose]()
      await this.icon?.[Symbol.asyncDispose]()
    } finally {
      const timer = setTimeout(() => {
        void this.forceClose().catch(error => console.error('Could not terminate browser:', error))
      }, 10_000)
      try {
        await this.browser.close()
      } finally {
        try {
          await this.exited
          await this.resources.disposeAsync()
        } finally {
          clearTimeout(timer)
        }
      }
    }
  }

  private async forceClose() {
    const child = this.browser.process()!
    if (child.exitCode !== null || child.signalCode !== null) {
      return
    }
    if (process.platform === 'win32') {
      const killer = Bun.spawn([join(Bun.env.SystemRoot || 'C:/Windows', 'System32/taskkill.exe'), '/PID', String(this.pid), '/T', '/F'], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        windowsHide: true,
      })
      if (await killer.exited !== 0) {
        child.kill('SIGKILL')
      }
    } else {
      // Puppeteer starts POSIX browsers in their own process group.
      try {
        process.kill(-this.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  }
}
