import { createHash, randomBytes } from 'node:crypto'

export type Clock = () => number

export function newId(): string {
  return randomBytes(9).toString('base64url')
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
