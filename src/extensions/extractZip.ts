import {pipeline} from 'node:stream/promises'
import {crc32} from 'node:zlib'

import {dirname, join} from 'forward-slash-path'
import fs from 'fs-extra'
import {fromBufferPromise} from 'yauzl'

const maxExtractedBytes = 1_000_000_000
const maxEntries = 65_536
const reservedName = /^(?:aux|con|nul|prn|conin\$|conout\$|(?:com|lpt)[\d²³¹]) *(?:\.|$)/i

/** Extract regular files only, into a new, private directory. Never restore archive links or overwrite an existing entry. */
export const extractZip = async (bytes: Buffer, folder: string) => {
  const zip = await fromBufferPromise(bytes)
  if (zip.entryCount > maxEntries) {
    throw new Error(`Extension ZIP exceeds ${maxEntries} entries.`)
  }
  await fs.mkdir(folder)
  let size = 0
  for await (const entry of zip.eachEntry()) {
    // yauzl already rejects absolute and parent-relative names. Also exclude Windows devices, alternate streams and ambiguous Win32 names.
    const parts = entry.fileName.split('/').filter(part => part && part !== '.')
    if (parts.some(part => /[\u{0}-\u{1F}"*:<>?|]|[ .]$/u.test(part) || reservedName.test(part))) {
      throw new Error(`Invalid extension ZIP path: ${JSON.stringify(entry.fileName)}.`)
    }
    const kind = entry.externalFileAttributes >>> 28
    if (kind !== 0 && kind !== 4 && kind !== 8 || entry.isEncrypted()) {
      throw new Error(`Unsupported extension ZIP entry: ${JSON.stringify(entry.fileName)}.`)
    }
    size += entry.uncompressedSize
    if (size > maxExtractedBytes) {
      throw new Error(`Extension ZIP exceeds ${maxExtractedBytes} uncompressed bytes.`)
    }
    const path = join(folder, ...parts)
    if (entry.fileName.endsWith('/') || kind === 4) {
      await fs.mkdir(path, {recursive: true})
      continue
    }
    await fs.mkdir(dirname(path), {recursive: true})
    const stream = await zip.openReadStreamPromise(entry)
    let checksum = 0
    stream.on('data', (chunk: Buffer) => {
      checksum = crc32(chunk, checksum)
    })
    await pipeline(stream, fs.createWriteStream(path, {flags: 'wx'}))
    if (checksum !== entry.crc32) {
      throw new Error(`CRC mismatch for extension ZIP entry ${JSON.stringify(entry.fileName)}.`)
    }
  }
}
