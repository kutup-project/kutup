import { beforeEach, describe, expect, it, vi } from 'vitest'
import { leavePendingLink, takePendingLink, type PendingLink } from './pendingLink'

const link: PendingLink = { token: 'Zk3_9-aQ', key: new Uint8Array(32).fill(7), kind: 'collection', owner: 'alice@kutup.test', name: null }

describe('a link on its way to the account', () => {
  beforeEach(() => sessionStorage.clear())

  it('is taken once', () => {
    expect(leavePendingLink(link)).toBe(true)
    expect(takePendingLink()).toEqual(link)
    expect(takePendingLink()).toBeNull()
  })

  it('is forgotten after an hour', () => {
    vi.useFakeTimers()
    try {
      leavePendingLink(link)
      vi.advanceTimersByTime(61 * 60 * 1000)
      expect(takePendingLink()).toBeNull()
      expect(sessionStorage.length).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is refused when it is not one', () => {
    leavePendingLink(link)
    const [key] = Object.keys(sessionStorage)
    const good = JSON.parse(sessionStorage.getItem(key)!) as object
    for (const bad of [{ token: '../x' }, { key: 'AAAA' }, { kind: 'album' }, { owner: '' }, { at: 'x' }]) {
      sessionStorage.setItem(key, JSON.stringify({ ...good, ...bad }))
      expect(takePendingLink()).toBeNull()
    }
    sessionStorage.setItem(key, 'not json')
    expect(takePendingLink()).toBeNull()
  })
})
