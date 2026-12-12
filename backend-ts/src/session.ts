import { SignJWT, jwtVerify } from 'jose'
import argon2 from 'argon2'

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4, hashLength: 32 })
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return argon2.verify(hash, password)
}

export async function signSession(username: string, secret: string, expiresAt: number): Promise<string> {
  return new SignJWT({ sub: username, exp: expiresAt }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .sign(new TextEncoder().encode(secret))
}

export async function verifySession(token: string, secret: string): Promise<string> {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { algorithms: ['HS256'] })
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Invalid session')
  return payload.sub
}
