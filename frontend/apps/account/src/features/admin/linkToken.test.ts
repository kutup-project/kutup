import { describe, expect, it } from 'vitest'
import { linkToken } from './linkToken'

describe('linkToken', () => {
  it("takes what an address names and leaves its key", () => {
    const share = (token: string) => ({ kind: 'share', token })
    expect(linkToken(' https://drive.example/s/aB3-_x#v1.secret ')).toEqual(share('aB3-_x'))
    expect(linkToken('https://office.example/s/tok/file-id?x=1#v1.secret')).toEqual(share('tok'))
    expect(linkToken('photos.example/s/tok')).toEqual(share('tok'))
    expect(linkToken('tok')).toEqual(share('tok'))
  })
  it("knows a calendar's page and feed, and a booking page", () => {
    expect(linkToken('https://calendar.example/l/1-2#secret')).toEqual({ kind: 'calendar', token: '1-2' })
    expect(linkToken('https://calendar.example/api/v1/calendar/links/1-2/calendar.ics?key=secret')).toEqual({ kind: 'calendar', token: '1-2' })
    expect(linkToken('https://calendar.example/book/3-4#secret')).toEqual({ kind: 'bookingPage', token: '3-4' })
  })
  it('refuses another address', () => {
    for (const other of ['', 'https://drive.example/', 'https://drive.example/folder/1', 'not an address', 'tok#v1.secret']) expect(linkToken(other)).toBeNull()
  })
})
