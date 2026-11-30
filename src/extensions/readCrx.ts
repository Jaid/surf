import {createHash, createPublicKey, createVerify} from 'node:crypto'

import {BinaryReader, WireType} from '@bufbuild/protobuf/wire'

const maxHeaderBytes = 1_000_000
// The CRX3 schema uses length-delimited protobuf fields for its key proofs and signed data.
function *byteFields(message: Uint8Array) {
  const reader = new BinaryReader(message)
  while (reader.pos < reader.len) {
    const [field, wire] = reader.tag()
    if (wire === WireType.LengthDelimited) {
      yield [field, reader.bytes()] as const
    } else {
      reader.skip(wire, field)
    }
  }
}
const requiredBytes = (message: Uint8Array, wanted: number) => {
  let result: Uint8Array | undefined
  for (const [field, bytes] of byteFields(message)) {
    if (field !== wanted) {
      continue
    }
    if (result) {
      throw new Error(`Duplicate CRX3 field ${wanted}.`)
    }
    result = bytes
  }
  if (!result?.length) {
    throw new Error(`Missing CRX3 field ${wanted}.`)
  }
  return result
}
const publicKey = (der: Uint8Array) => createPublicKey({
  format: 'der',
  type: 'spki',
  key: Buffer.from(der),
})

/** Verify the developer signature before treating the payload as an unpacked extension with that developer’s ID. */
export const readCrx = (file: Buffer) => {
  if (file.length < 12 || file.toString('latin1', 0, 4) !== 'Cr24') {
    throw new Error('Invalid CRX header (expected Cr24).')
  }
  const version = file.readUInt32LE(4)
  if (version === 2) {
    if (file.length < 16) {
      throw new Error('Truncated CRX2 header.')
    }
    const keyEnd = 16 + file.readUInt32LE(8)
    const zipStart = keyEnd + file.readUInt32LE(12)
    if (zipStart >= file.length || zipStart > maxHeaderBytes || keyEnd === 16 || keyEnd === zipStart) {
      throw new Error('Invalid CRX2 key or signature length.')
    }
    const der = file.subarray(16, keyEnd)
    const key = publicKey(der)
    const zip = file.subarray(zipStart)
    if (key.asymmetricKeyType !== 'rsa' || !createVerify('SHA1').update(zip).verify(key, file.subarray(keyEnd, zipStart))) {
      throw new Error('Invalid CRX2 developer signature.')
    }
    return {
      zip,
      key: der.toBase64(),
    }
  }
  if (version !== 3) {
    throw new Error(`Unsupported CRX version ${version}.`)
  }
  const size = file.readUInt32LE(8)
  if (!size || size > maxHeaderBytes || 12 + size >= file.length) {
    throw new Error('Invalid CRX3 header length.')
  }
  const header = file.subarray(12, 12 + size)
  const zip = file.subarray(12 + size)
  const signed = requiredBytes(header, 10_000)
  const id = requiredBytes(signed, 1)
  for (const [field, proof] of byteFields(header)) {
    if (field !== 2 && field !== 3) {
      continue
    }
    // Web Store packages can also have a publisher proof. It is not the key that identifies the extension.
    const der = requiredBytes(proof, 1)
    if (!createHash('sha256').update(der).digest().subarray(0, 16).equals(id)) {
      continue
    }
    const key = publicKey(der)
    const length = Buffer.alloc(4)
    length.writeUInt32LE(signed.length)
    const verifier = createVerify('SHA256').update('CRX3 SignedData\0').update(length).update(signed).update(zip)
    if (key.asymmetricKeyType !== (field === 2 ? 'rsa' : 'ec') || !verifier.verify(key, requiredBytes(proof, 2))) {
      throw new Error('Invalid CRX3 developer signature.')
    }
    return {
      zip,
      key: der.toBase64(),
    }
  }
  throw new Error('No CRX3 developer proof matches the signed extension ID.')
}
