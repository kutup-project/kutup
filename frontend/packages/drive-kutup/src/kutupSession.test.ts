import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as shortcuts from '@kutup/session/shortcuts'
import { kutupSessionSource } from './kutupSession'

// appUrl needs Kutup's app directory, which a unit test does not load: what matters is the call.
const appUrl = vi.hoisted(() => vi.fn((app: string, path: string) => `https://${app}.example${path}`))
vi.mock('@kutup/session/apps', () => ({ appUrl }))

// The session store and the account API, recorded.
const m = vi.hoisted(() => ({
  session: { accountId: 'acc-1', username: 'ada@kutup.test', color: '#111111' },
  patch: vi.fn((): Promise<unknown> => Promise.resolve({})),
  broadcastColor: vi.fn(),
}))
vi.mock('@kutup/session/store', () => ({
  useRequiredSession: () => m.session,
  getSession: () => m.session,
  updateSession: (patch: { color: string | null }) => Object.assign(m.session, patch),
}))
vi.mock('@kutup/session/client', () => ({ default: { patch: m.patch } }))
vi.mock('@kutup/session/sessionSync', () => ({ broadcastColor: m.broadcastColor }))

beforeEach(() => {
  m.session.color = '#111111'
  vi.clearAllMocks()
})

// Kutup's SessionSource is today's session code, unchanged (docs/plans/drive-source.md, PR 2).
describe('kutupSessionSource', () => {
  it('is the session as it was: the account, the shortcuts preference, Pass for a vault', () => {
    const s = kutupSessionSource('acc-1')
    expect(s.accountId).toBe('acc-1')
    expect(s.useShortcutsEnabled).toBe(shortcuts.useShortcutsEnabled)
    expect(s.setShortcutsEnabled).toBe(shortcuts.setShortcutsEnabled)
    expect(s.newPasswordUrl?.('a/b c')).toBe('https://pass.example/new?folder=a%2Fb%20c')
    expect(appUrl).toHaveBeenCalledWith('pass', '/new?folder=a%2Fb%20c')
  })

  it('shows collaborators the account name and the colour it chose', () => {
    const { result } = renderHook(() => kutupSessionSource('acc-1').usePresence())
    expect(result.current).toEqual({ name: 'ada@kutup.test', color: '#111111' })
  })

  it('saves a cursor colour on the account and tells the other tabs', async () => {
    await kutupSessionSource('acc-1').setCursorColor('#222222')
    expect(m.session.color).toBe('#222222')
    expect(m.patch).toHaveBeenCalledWith('/account', { color: '#222222' })
    expect(m.broadcastColor).toHaveBeenCalledWith('#222222')
  })

  it('goes back to the previous colour when the server refuses it', async () => {
    m.patch.mockRejectedValueOnce(new Error('refused'))
    await expect(kutupSessionSource('acc-1').setCursorColor('#222222')).rejects.toThrow('refused')
    expect(m.session.color).toBe('#111111')
    expect(m.broadcastColor.mock.calls).toEqual([['#222222'], ['#111111']])
  })
})
