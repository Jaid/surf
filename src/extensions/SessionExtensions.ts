import type {Browser} from 'puppeteer-core'

import {tmpdir} from 'node:os'

import {extname, join} from 'forward-slash-path'
import fs from 'fs-extra'

import {extractZip} from './extractZip.ts'
import {readCrx} from './readCrx.ts'

export type InstalledExtension = {
  id: string
  source: string
}

const hasManifest = async (folder: string) => {
  const info = await fs.promises.stat(join(folder, 'manifest.json'), {throwIfNoEntry: false})
  return info?.isFile() === true
}
const archiveRoot = async (folder: string) => {
  if (await hasManifest(folder)) {
    return folder
  }
  const roots: Array<string> = []
  for (const entry of await fs.readdir(folder, {withFileTypes: true})) {
    const child = join(folder, entry.name)
    if (entry.isDirectory() && await hasManifest(child)) {
      roots.push(child)
    }
  }
  if (roots.length !== 1) {
    throw new Error('Expected manifest.json at the archive root or in exactly one top-level folder.')
  }
  return roots[0]
}

export class SessionExtensions {
  readonly installed: Array<InstalledExtension> = []
  private readonly folders = new Map<string, string>
  private staging?: string

  async install(browser: Pick<Browser, 'installExtension'>) {
    for (const [source, folder] of this.folders) {
      try {
        const id = await browser.installExtension(folder)
        if (this.installed.some(extension => extension.id === id)) {
          throw new Error(`Another requested extension has the same ID (${id}).`)
        }
        this.installed.push({
          source,
          id,
        })
      } catch (error) {
        const detail = String(error)
        const hint = /(?:method not available|method not found|wasn't found)/i.test(detail) ? ' Use a current Chromium browser that supports Extensions.loadUnpacked over the loopback debugging connection.' : ''
        throw new Error(`Cannot install --extension ${JSON.stringify(source)}: ${detail}${hint}`, {cause: error})
      }
    }
  }

  async prepare(sources: ReadonlyArray<string>) {
    for (const source of sources) {
      try {
        this.folders.set(source, await this.prepareSource(source))
      } catch (error) {
        throw new Error(`Cannot prepare --extension ${JSON.stringify(source)}: ${String(error)}`, {cause: error})
      }
    }
  }

  async [Symbol.asyncDispose]() {
    if (this.staging) {
      await fs.rm(this.staging, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      })
    }
  }

  private async prepareSource(source: string) {
    const info = await fs.stat(source)
    if (info.isDirectory()) {
      if (!await hasManifest(source)) {
        throw new Error('Unpacked extension folders must contain manifest.json.')
      }
      return source
    }
    const suffix = extname(source).toLowerCase()
    if (!info.isFile() || suffix !== '.crx' && suffix !== '.zip') {
      throw new Error('Expected a .crx file, .zip file or unpacked extension folder.')
    }
    if (info.size > 512_000_000) {
      throw new Error('Extension archives must not exceed 512 MB.')
    }
    const bytes = Buffer.from(await Bun.file(source).arrayBuffer())
    const {zip, key} = suffix === '.crx' ? readCrx(bytes) : {
      zip: bytes,
      key: undefined,
    }
    this.staging ??= await fs.mkdtemp(join(tmpdir(), 'surf-extensions-'))
    const folder = join(this.staging, String(this.folders.size))
    await extractZip(zip, folder)
    const root = await archiveRoot(folder)
    if (key) {
      // Without its signed public key, Chromium derives a different ID from the temporary folder on every launch.
      const file = Bun.file(join(root, 'manifest.json'))
      const manifest: unknown = Bun.JSONC.parse(await file.text())
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw new Error('Expected an extension manifest object.')
      }
      await Bun.write(file, JSON.stringify({
        ...manifest,
        key,
      }))
    }
    return root
  }
}
