import { describe, expect, it } from 'vitest'
import type { PublicFileView, PublicSource } from '@kutup/drive-source/public'
import { publicViewOf } from './playable'

const source = (can: { playable?: boolean; readable?: boolean }) =>
  ({ playable: () => can.playable ?? false, readable: () => can.readable ?? false }) as unknown as PublicSource
const all = source({ playable: true, readable: true })
const f = (name: string | null): PublicFileView => ({ row: { id: '1', createdAt: '' }, name, mimeType: '', size: 1 })

describe('publicViewOf', () => {
  it('plays video and audio the source can stream', () => {
    expect(publicViewOf(all, f('a.mp4'))).toBe('plays')
    expect(publicViewOf(all, f('a.mp3'))).toBe('plays')
    expect(publicViewOf(source({ readable: true }), f('a.mp4'))).toBeNull()
  })
  it('shows pictures it can read, a phone and a camera format too', () => {
    for (const name of ['a.jpg', 'a.png', 'a.heic', 'a.dng']) expect(publicViewOf(source({ readable: true }), f(name))).toBe('picture')
    expect(publicViewOf(source({ playable: true }), f('a.jpg'))).toBeNull()
  })
  it('not documents, not unnamed files', () => {
    expect(publicViewOf(all, f('a.pdf'))).toBeNull()
    expect(publicViewOf(all, f(null))).toBeNull()
  })
})
