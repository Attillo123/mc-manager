import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export function fernetKey(secret: string, explicit?: string): Buffer {
  if (!explicit) return createHash('sha256').update(secret, 'utf8').digest()
  if (!/^[A-Za-z0-9_-]{43}=$/.test(explicit)) throw new Error('Invalid encryption configuration')
  const key = Buffer.from(explicit, 'base64url')
  if (key.length !== 32) throw new Error('Invalid encryption configuration')
  return key
}
export function encryptSecret(value: string, key: Buffer): string {
  const iv = randomBytes(16)
  const header = Buffer.alloc(9); header[0] = 0x80; header.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 1)
  const cipher = createCipheriv('aes-128-cbc', key.subarray(16), iv)
  const signed = Buffer.concat([header, iv, cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([signed, createHmac('sha256', key.subarray(0, 16)).update(signed).digest()]).toString('base64url').padEnd(Math.ceil((signed.length + 32) / 3) * 4, '=')
}
export function decryptSecret(token: string, key: Buffer): string {
  try {
    const bytes = Buffer.from(token, 'base64url')
    if (bytes.length < 73 || bytes[0] !== 0x80) throw new Error()
    const signed = bytes.subarray(0, -32)
    const expected = createHmac('sha256', key.subarray(0, 16)).update(signed).digest()
    if (!timingSafeEqual(expected, bytes.subarray(-32))) throw new Error()
    const cipher = createDecipheriv('aes-128-cbc', key.subarray(16), bytes.subarray(9, 25))
    const plain = Buffer.concat([cipher.update(bytes.subarray(25, -32)), cipher.final()])
    return new TextDecoder('utf-8', { fatal: true }).decode(plain)
  } catch { throw new Error('无法解密节点凭据') }
}
