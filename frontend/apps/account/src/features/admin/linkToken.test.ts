import { describe, expect, it } from 'vitest'
import { linkToken } from './linkToken'

describe('linkToken', () => {
  it("takes an address's token and leaves its key", () => {
    expect(linkToken(' https://drive.example/s/aB3-_x#v1.secret ')).toBe('aB3-_x')
    expect(linkToken('https://office.example/s/tok/file-id?x=1#v1.secret')).toBe('tok')
    expect(linkToken('photos.example/s/tok')).toBe('tok')
    expect(linkToken('tok')).toBe('tok')
  })
  it('refuses another address', () => {
    for (const other of ['', 'https://calendar.example/book/1#k', 'https://drive.example/', 'not an address', 'tok#v1.secret'])
      expect(linkToken(other)).toBeNull()
  })
})
