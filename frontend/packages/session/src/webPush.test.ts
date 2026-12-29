// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pushPreference, subscribeBrowser, unsubscribeBrowser } from './webPush'

const KEY = 'AQID' // 1, 2, 3

function browser(held: { applicationServerKey: ArrayBuffer } | null) {
  const subscription = {
    endpoint: 'https://push.test/1',
    getKey: (name: string) => new Uint8Array(name === 'auth' ? [251, 255] : [1]).buffer,
    unsubscribe: vi.fn(() => Promise.resolve(true)),
  }
  const pushManager = {
    getSubscription: vi.fn(() => Promise.resolve(held ? { ...subscription, options: held } : null)),
    subscribe: vi.fn(() => Promise.resolve(subscription)),
  }
  const register = vi.fn(() => Promise.resolve({ pushManager }))
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, ready: Promise.resolve(), getRegistration: () => Promise.resolve({ pushManager }) },
  })
  return { subscription, pushManager, register }
}

describe('a browser taking an app’s pushes', () => {
  beforeEach(() => localStorage.clear())

  it('registers the worker with its words and subscribes once', async () => {
    const { register, pushManager } = browser(null)
    expect(await subscribeBrowser(KEY, { push: 'drive', body: 'a & b' })).toEqual({ endpoint: 'https://push.test/1', p256dh: 'AQ', auth: '-_8' })
    expect(register).toHaveBeenCalledWith('/kutup-sw.js?push=drive&body=a+%26+b', { scope: '/', updateViaCache: 'none' })
    expect(pushManager.subscribe).toHaveBeenCalledOnce()
  })

  it('keeps a subscription under the server’s key, and renews one under an older key', async () => {
    const same = browser({ applicationServerKey: new Uint8Array([1, 2, 3]).buffer })
    await subscribeBrowser(KEY, { push: 'drive' })
    expect(same.pushManager.subscribe).not.toHaveBeenCalled()
    const old = browser({ applicationServerKey: new Uint8Array([9]).buffer })
    await subscribeBrowser(KEY, { push: 'drive' })
    expect(old.subscription.unsubscribe).toHaveBeenCalledOnce()
    expect(old.pushManager.subscribe).toHaveBeenCalledOnce()
    await unsubscribeBrowser()
    expect(old.subscription.unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('is on until turned off, and says when that changes', () => {
    const preference = pushPreference('test.push')
    const listener = vi.fn()
    const stop = preference.onChange(listener)
    expect(preference.wanted()).toBe(true)
    preference.set(false)
    expect(preference.wanted()).toBe(false)
    expect(preference.version()).toBe(1)
    stop()
    preference.refresh()
    expect(listener).toHaveBeenCalledOnce()
  })
})
