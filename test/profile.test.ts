import {afterAll, expect, test} from 'bun:test'
import {tmpdir} from 'node:os'

import {join} from 'forward-slash-path'
import fs from 'fs-extra'

import {UserData} from '../src/browser/UserData.ts'

const root = await fs.mkdtemp(join(tmpdir(), 'surf-profile-test-'))
afterAll(() => fs.rm(root, {
  recursive: true,
  force: true,
}))
test('throwaway profiles are seeded and removed', async () => {
  const data = await UserData.create()
  expect(data.temporary).toBe(true)
  expect(await Bun.file(join(data.path, 'Local State')).json()).toEqual({brave: {p3a: {
    enabled: false,
    notice_acknowledged: true,
  }}})
  expect(await Bun.file(join(data.path, 'Default/Preferences')).json()).toEqual({credentials_enable_service: false})
  await data.dispose()
  expect(await fs.stat(data.path).catch(() => null)).toBeNull()
  await data.dispose()
})
test('throwaway profiles disable password saving in the selected profile directory', async () => {
  const data = await UserData.create(undefined, 'Profile 2')
  expect(await Bun.file(join(data.path, 'Profile 2/Preferences')).json()).toEqual({credentials_enable_service: false})
  expect(await Bun.file(join(data.path, 'Default/Preferences')).exists()).toBe(false)
  await data.dispose()
})
test('throwaway profiles can save downloads to a folder without asking', async () => {
  const downloadFolder = join(root, 'downloads')
  const data = await UserData.create(undefined, 'Default', downloadFolder)
  const nativeFolder = process.platform === 'win32' ? downloadFolder.replaceAll('/', '\\') : downloadFolder
  expect(await Bun.file(join(data.path, 'Default/Preferences')).json()).toEqual({
    credentials_enable_service: false,
    download: {
      default_directory: nativeFolder,
      prompt_for_download: false,
    },
    savefile: {default_directory: nativeFolder},
  })
  await data.dispose()
  await expect(UserData.create(join(root, 'persistent with downloads'), 'Default', downloadFolder)).rejects.toThrow('temporary profile')
  expect(await fs.pathExists(join(root, 'persistent with downloads'))).toBe(false)
})
test('explicit new directories are kept', async () => {
  const path = join(root, 'new profile')
  const data = await UserData.create(path)
  expect(data.temporary).toBe(false)
  expect(await Bun.file(join(path, 'Default/Preferences')).exists()).toBe(false)
  await data.dispose()
  const info = await fs.stat(path)
  expect(info.isDirectory()).toBe(true)
})
test('existing profile bytes are never rewritten', async () => {
  const path = join(root, 'existing')
  await fs.mkdir(path)
  const state = '{ "brave": { "p3a": {"enabled": true} }, "other": 123 }'
  await fs.writeFile(join(path, 'Local State'), state)
  await fs.writeFile(join(path, 'keep.txt'), 'keep')
  const data = await UserData.create(path)
  await data.dispose()
  expect(await Bun.file(join(path, 'Local State')).text()).toBe(state)
  expect(await Bun.file(join(path, 'keep.txt')).text()).toBe('keep')
})
test('nonempty existing directories without Local State are not seeded', async () => {
  const path = join(root, 'no-state')
  await fs.mkdir(path)
  await fs.writeFile(join(path, 'keep.txt'), 'keep')
  const data = await UserData.create(path)
  expect(await Bun.file(join(path, 'Local State')).exists()).toBe(false)
  await data.dispose()
})
