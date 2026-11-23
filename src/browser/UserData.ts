import {tmpdir} from 'node:os'
import {normalize} from 'node:path'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'

/** download preferences that save to the folder without asking */
const downloadPreferences = (downloadFolder: string) => {
  // Chromium on Windows cancels every download into a folder written with forward slashes.
  const folder = normalize(downloadFolder)
  return {
    download: {
      default_directory: folder,
      prompt_for_download: false,
    },
    savefile: {default_directory: folder},
  }
}

export class UserData {
  static async create(path?: string, profile = 'Default', downloadFolder?: string) {
    if (path !== undefined && downloadFolder !== undefined) {
      throw new Error('A download folder can only be seeded into a temporary profile.')
    }
    const temporary = path === undefined
    const rawFolder = path ?? await fs.mkdtemp(join(tmpdir(), 'surf-'))
    const folder = rawFolder.replaceAll('\\', '/')
    await fs.mkdir(folder, {recursive: true})
    const data = new UserData(folder, temporary)
    try {
      // Never change existing profiles, even if they have no Local State yet.
      const entries = await fs.readdir(folder)
      if (!entries.length) {
        await fs.writeFile(join(folder, 'Local State'), JSON.stringify({
          brave: {p3a: {
            enabled: false,
            notice_acknowledged: true,
          }},
        }), {flag: 'wx'}).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') {
            throw error
          }
        })
      }
      if (temporary) {
        // Passwords saved into a throwaway profile would be deleted with it, so the save prompt is just noise.
        await fs.mkdir(join(folder, profile))
        await fs.writeFile(join(folder, profile, 'Preferences'), JSON.stringify({
          credentials_enable_service: false,
          ...downloadFolder === undefined ? {} : downloadPreferences(downloadFolder),
        }), {flag: 'wx'})
      }
      return data
    } catch (error) {
      await data.dispose()
      throw error
    }
  }

  private constructor(readonly path: string, readonly temporary: boolean) {}

  async dispose() {
    if (this.temporary) {
      await fs.rm(this.path, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      })
    }
  }
}
