import { describe, expect, it } from 'vitest'
import type { Album } from './albums'
import { completable, type JoinRequest } from './joinRequests'

// The owner's Photos completes join requests (docs/plans/photos-join-from-link.md)
// only for albums it owns and has open, and tries each request once a tab.

const album = (id: string, owned: boolean, open = true) => ({ id, owned, folder: { key: open ? new Uint8Array(32) : null } }) as unknown as Album
const request = (id: string, albumId: string): JoinRequest => ({ id, albumId, accountId: `acc-${id}`, account: `${id}@kutup.dev`, requestedAt: '2026-12-16T10:00:00Z' })

describe('join requests this Photos completes', () => {
  it('are those for albums it owns with their key in hand, not tried before', () => {
    const albums = [album('mine', true), album('theirs', false), album('locked', true, false)]
    const requests = [request('r1', 'mine'), request('r2', 'theirs'), request('r3', 'locked'), request('r4', 'gone'), request('r5', 'mine')]
    expect(completable(requests, albums, new Set(['r5'])).map((w) => w.request.id)).toEqual(['r1'])
    expect(completable(requests, albums, new Set()).map((w) => `${w.request.id}:${w.album.id}`)).toEqual(['r1:mine', 'r5:mine'])
    expect(completable([], albums, new Set())).toEqual([])
  })
})
