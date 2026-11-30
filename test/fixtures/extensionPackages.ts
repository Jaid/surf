import type {KeyObject} from 'node:crypto'
import {createHash, createPublicKey, sign} from 'node:crypto'

import {BinaryWriter, WireType} from '@bufbuild/protobuf/wire'
import {strToU8, zipSync} from 'fflate'

export const manifestFor = (name: string) => ({
  manifest_version: 3,
  name,
  version: '1.0',
  content_scripts: [{
    matches: ['http://127.0.0.1/*'],
    js: ['content.js'],
    run_at: 'document_start',
  }],
})
export const scriptFor = (name: string) => `document.documentElement.dataset.${name} = chrome.runtime.id`
export const zipFor = (name: string, prefix = '') => Buffer.from(zipSync({
  [`${prefix}manifest.json`]: strToU8(JSON.stringify(manifestFor(name))),
  [`${prefix}content.js`]: strToU8(scriptFor(name)),
}))
const uint32 = (n: number) => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(n)
  return bytes
}
export const keyBytes = (privateKey: KeyObject) => createPublicKey(privateKey).export({
  type: 'spki',
  format: 'der',
})
const crxId = (key: KeyObject) => createHash('sha256').update(keyBytes(key)).digest().subarray(0, 16)
export const extensionId = (key: KeyObject) => crxId(key).toHex().replaceAll(/[\da-f]/g, digit => String.fromCodePoint(97 + Number.parseInt(digit, 16)))
export const crx2For = (zip: Buffer, privateKey: KeyObject) => {
  const key = keyBytes(privateKey)
  const signature = sign('sha1', zip, privateKey)
  return Buffer.concat([Buffer.from('Cr24'), uint32(2), uint32(key.length), uint32(signature.length), key, signature, zip])
}
export const crx3For = (zip: Buffer, developer: KeyObject, publisher?: KeyObject) => {
  const data = new BinaryWriter
  const signed = data.tag(1, WireType.LengthDelimited).bytes(crxId(developer)).finish()
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\0'), uint32(signed.length), signed, zip])
  const header = new BinaryWriter
  for (const key of publisher ? [publisher, developer] : [developer]) {
    const proof = data.tag(1, WireType.LengthDelimited).bytes(keyBytes(key)).tag(2, WireType.LengthDelimited).bytes(sign('sha256', message, key)).finish()
    header.tag(key.asymmetricKeyType === 'ec' ? 3 : 2, WireType.LengthDelimited).bytes(proof)
  }
  const encoded = header.tag(10_000, WireType.LengthDelimited).bytes(signed).finish()
  return Buffer.concat([Buffer.from('Cr24'), uint32(3), uint32(encoded.length), encoded, zip])
}
