// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { i18n, initI18n } from '@kutup/i18n'
import en from '../../locales/en.json'
import tr from '../../locales/tr.json'

const state = vi.hoisted((): { key: string | null; status: string; stop: Mock; set: Mock; refresh: Mock } => ({ key: 'AQID', status: 'default', stop: vi.fn(() => Promise.resolve()), set: vi.fn(), refresh: vi.fn() }))
vi.mock('./push', () => ({
  usePushKey: () => ({ data: state.key }),
  sharePush: { wanted: () => true, set: state.set, refresh: state.refresh },
  stopSharePush: state.stop,
}))
vi.mock('@kutup/session/webPush', () => ({ pushSupported: () => true }))
vi.mock('@kutup/ui/lib/desktopNotifications', () => ({
  notificationStatus: () => state.status,
  requestNotifications: () => Promise.resolve('granted'),
}))

import { KutupNotificationSettings } from './NotificationSettings'

describe('Drive’s notification setting', () => {
  beforeEach(async () => {
    initI18n({ en, tr })
    await i18n.changeLanguage('en')
    Object.assign(state, { key: 'AQID', status: 'default' })
    vi.clearAllMocks()
  })

  it('is absent where the server sends no pushes', () => {
    state.key = null
    const { container } = render(<KutupNotificationSettings />)
    expect(container.textContent).toBe('')
  })

  it('asks the browser first, then can be turned off', async () => {
    render(<KutupNotificationSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
    const box = await screen.findByRole('checkbox', { name: 'When someone shares something with me' })
    expect(state.refresh).toHaveBeenCalledOnce()
    expect(box.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(box)
    expect(state.set).toHaveBeenCalledWith(false)
    await waitFor(() => expect(state.stop).toHaveBeenCalledOnce())
  })

  it('says how to allow what the browser blocks', () => {
    state.status = 'denied'
    render(<KutupNotificationSettings />)
    expect(screen.getByText(/site settings/)).toBeTruthy()
  })

  it('the worker’s words keep the placeholder it fills', async () => {
    for (const language of ['en', 'tr']) {
      await i18n.changeLanguage(language)
      expect(i18n.t('notifications.push.body', { from: '{{from}}' })).toMatch(/^\{\{from\}\} /)
    }
  })
})
