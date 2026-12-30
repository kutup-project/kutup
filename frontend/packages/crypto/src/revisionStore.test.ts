import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./storageGate', () => ({ storageReady: () => Promise.resolve() }))
import { indexedDbRevisionStore, OlderThanSeenError, plainGuardKeysForTesting, RevisionGuard } from './revisionGuard'

// The guard over the browser's own store: a listing's thousands of checks
// share a few transactions, and each keeps its own answer.
const guard = (account: string) => new RevisionGuard(indexedDbRevisionStore(), () => Promise.resolve(plainGuardKeysForTesting(account)))

afterEach(() => vi.restoreAllMocks())

describe('many revisions at once', () => {
  it('take a few transactions, and are there for the next visit', async () => {
    const opened = vi.spyOn(IDBDatabase.prototype, 'transaction')
    const ids = Array.from({ length: 2500 }, (_, i) => `f${i}`)
    const first = guard('many')
    await Promise.all(ids.map((id) => first.accept('file', id, 3)))
    expect(opened.mock.calls.length).toBeLessThan(20)
    opened.mockClear()
    const next = guard('many')
    await Promise.all(ids.map((id) => next.accept('file', id, 3)))
    // Seen already: read, and nothing written.
    expect(opened.mock.calls.length).toBeGreaterThan(0)
    expect(opened.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true)
    expect(await next.seen('file', 'f2499')).toBe(3)
  })

  it('refuse one that is older without the others', async () => {
    const seen = guard('mixed')
    await seen.accept('file', 'b', 9)
    const results = await Promise.allSettled(['a', 'b', 'c'].map((id) => guard('mixed').accept('file', id, 5)))
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(OlderThanSeenError)
    expect(await seen.seen('file', 'b')).toBe(9)
    expect(await seen.seen('file', 'c')).toBe(5)
  })

  it('leave the highest, from two tabs and within one batch', async () => {
    const [one, two] = [guard('tabs'), guard('tabs')]
    const revisions = [4, 9, 2, 7, 8, 1]
    await Promise.allSettled(revisions.map((revision, i) => (i % 2 ? one : two).accept('file', 'x', revision)))
    expect(await guard('tabs').seen('file', 'x')).toBe(9)
    // Forgotten, any is taken again.
    await one.reset('file', 'x')
    await two.accept('file', 'x', 1)
    expect(await one.seen('file', 'x')).toBe(1)
  })

  it('fail together when the browser cannot write, and work again after', async () => {
    const store = guard('failing')
    await store.accept('file', 'before', 1)
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new Error('disk')
    })
    const results = await Promise.allSettled(['a', 'b'].map((id) => store.accept('file', id, 1)))
    expect(results.every((r) => r.status === 'rejected')).toBe(true)
    await store.accept('file', 'a', 1)
    expect(await store.seen('file', 'a')).toBe(1)
  })
})
