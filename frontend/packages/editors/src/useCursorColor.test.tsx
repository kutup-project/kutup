import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCursorColor } from '@kutup/collab/identity'
import { SessionSourceProvider } from '@kutup/drive-source/provider'
import type { Presence, SessionSource } from '@kutup/drive-source/session'
import { useCursorColor } from './useCursorColor'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

function sessionWith(presence: Presence, setCursorColor: SessionSource['setCursorColor']): SessionSource {
  return {
    accountId: 'me',
    useShortcutsEnabled: () => true,
    setShortcutsEnabled: () => Promise.resolve(),
    newPasswordUrl: null,
    usePresence: () => presence,
    setCursorColor,
  }
}

function render(session: SessionSource) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionSourceProvider session={session}>{children}</SessionSourceProvider>
  )
  return renderHook(() => useCursorColor(), { wrapper })
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

// The cursor colour comes from the session source (docs/plans/drive-source.md, 3e).
describe('useCursorColor', () => {
  it("is the person's colour, or one kept in this browser until they pick one", () => {
    expect(render(sessionWith({ name: null, color: '#123456' }, vi.fn())).result.current[0]).toBe('#123456')
    const kept = render(sessionWith({ name: null, color: null }, vi.fn())).result.current[0]
    expect(kept).toBe(getCursorColor())
  })

  it('saves a new colour through the session source and keeps it here for the next load', async () => {
    const save = vi.fn(() => Promise.resolve())
    const { result } = render(sessionWith({ name: null, color: null }, save))
    await act(() => {
      result.current[1]('#abcdef')
      return Promise.resolve()
    })
    expect(save).toHaveBeenCalledWith('#abcdef')
    expect(getCursorColor()).toBe('#abcdef')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('says so when the save fails', async () => {
    const { result } = render(sessionWith({ name: null, color: null }, () => Promise.reject(new Error('refused'))))
    result.current[1]('#abcdef')
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('editor.colorSaveFailed'))
  })
})
