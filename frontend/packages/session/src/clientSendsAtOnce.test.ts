import axios from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import api from './client'

/**
 * A change must be on its way before the page can be left: axios looking for
 * an XSRF cookie waits on the browser's cookie store first, and a reload in
 * between loses the request (docs/research/25-ci-browser-flakes.md).
 */
describe('requests', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'cookieStore')
  })

  it.each([
    ['the app client', api],
    ['the default instance', axios],
  ])('of %s are sent without waiting on the cookie store', async (_, client) => {
    // A store that never answers: whoever waits on it never sends.
    const get = vi.fn(() => new Promise(() => {}))
    Object.defineProperty(window, 'cookieStore', { configurable: true, value: { get } })
    const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {})
    // Same origin: where axios looks for the cookie.
    void client.patch(`${window.location.origin}/api/v1/mail/settings`, { font: 'georgia' }, { adapter: 'xhr' }).catch(() => {})
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(get).not.toHaveBeenCalled()
  })
})
