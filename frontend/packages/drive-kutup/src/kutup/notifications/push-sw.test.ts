// @vitest-environment node
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

// Kutup's service worker (@kutup/config src/sw/kutup-sw.js) with Drive's
// push on, run against a fake worker global: what a share notice shows, and
// what a click opens.

const SOURCE = readFileSync(new URL('../../../../config/src/sw/kutup-sw.js', import.meta.url), 'utf8')
const ACCOUNT = '3f1c9a52-6b7e-4f0e-9d1a-2c3b4d5e6f70'
/** The server's `account` for this subscription secret ([1; 16]) and account (its Rust test pins it too). */
const ACCOUNT_TAG = 'bOzkrVOAPAcr6dlqCNiyod'

type Handler = (event: { waitUntil: (p: Promise<unknown>) => void; data?: { json: () => unknown }; notification?: unknown }) => void

function worker(paths: string[] = [], photos = 'https://photos.kutup.test/') {
  const handlers: Record<string, Handler> = {}
  const showNotification = vi.fn((_title: string, _options: { body: string; tag: string; data: { to: string } }) => Promise.resolve())
  const openWindow = vi.fn((_url: string) => Promise.resolve(null))
  const windows = paths.map((path) => ({
    url: `https://drive.kutup.test${path}`,
    postMessage: vi.fn(),
    focus: vi.fn(() => Promise.resolve()),
    navigate: vi.fn((_url: string) => Promise.resolve()),
  }))
  const query = new URLSearchParams({ push: 'drive', title: 'Kutup Drive', body: '{{from}} shared something with you', photos, lang: 'en', account: ACCOUNT })
  const self = {
    location: { href: `https://drive.kutup.test/kutup-sw.js?${query}` },
    addEventListener: (name: string, handler: Handler) => {
      handlers[name] = handler
    },
    skipWaiting: () => undefined,
    clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve(windows), openWindow },
    registration: {
      showNotification,
      pushManager: { getSubscription: () => Promise.resolve({ getKey: () => new Uint8Array(16).fill(1).buffer }) },
    },
  }
  runInNewContext(SOURCE, { self, crypto: webcrypto, URL, URLSearchParams, TextEncoder, btoa, Intl })
  const fire = async (name: string, event: Partial<Parameters<Handler>[0]>) => {
    let done: Promise<unknown> = Promise.resolve()
    handlers[name]({ waitUntil: (p) => { done = p }, ...event })
    await done
  }
  const push = (payload: unknown) => fire('push', { data: { json: () => payload } })
  const click = (to: unknown) => fire('notificationclick', { notification: { close: () => undefined, data: { to } } })
  return { push, click, showNotification, openWindow, windows }
}

const share = (extra: object = {}) => ({ kind: 'share', from: 'ayse@kutup.test', album: false, account: ACCOUNT_TAG, ...extra })

describe('a share notice', () => {
  it('says who shared, never what, and tells an open Drive', async () => {
    const w = worker(['/'])
    await w.push(share())
    const [title, options] = w.showNotification.mock.calls[0]
    expect(title).toBe('Kutup Drive')
    expect(options.body).toBe('ayse@kutup.test shared something with you')
    expect(options.tag).toBe('kutup-drive-share:ayse@kutup.test')
    expect(options.data).toEqual({ to: 'shared' })
    expect(w.windows[0].postMessage).toHaveBeenCalledWith({ type: 'share_invited' })
  })

  it('leads to the albums for an album, and to the start page for another account', async () => {
    const w = worker()
    await w.push(share({ album: true }))
    await w.push(share({ account: 'someone-else' }))
    expect(w.showNotification.mock.calls.map(([, o]) => o.data.to)).toEqual(['albums', 'start'])
  })

  it('shows nothing for anything else', async () => {
    const w = worker()
    await w.push(share({ kind: 'other' }))
    await w.push(share({ from: 7 }))
    expect(w.showNotification).not.toHaveBeenCalled()
  })

  it('a click brings a listing to it, and leaves an open file alone', async () => {
    const listing = worker(['/file/1', '/trash'])
    await listing.click('shared')
    expect(listing.windows[0].focus).not.toHaveBeenCalled()
    expect(listing.windows[1].navigate).toHaveBeenCalledWith('/shared')
    expect(listing.openWindow).not.toHaveBeenCalled()
    const file = worker(['/file/1'])
    await file.click('shared')
    expect(file.openWindow).toHaveBeenCalledWith('/shared')
  })

  it('an album opens Photos, only over https', async () => {
    const w = worker(['/'])
    await w.click('albums')
    expect(w.openWindow).toHaveBeenCalledWith('https://photos.kutup.test/albums')
    const odd = worker([], 'javascript:alert(1)')
    await odd.click('albums')
    expect(odd.openWindow).toHaveBeenCalledWith('/')
  })
})
