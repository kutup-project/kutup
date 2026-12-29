// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShareInvitation } from '@kutup/drive-core/invitations'

const state = vi.hoisted(() => ({ data: [] as unknown[], isError: false, answer: vi.fn() }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}:${values.name}` : key) }),
}))
vi.mock('@kutup/drive-core/invitations', () => ({
  useShareInvitations: () => ({ data: state.data, isError: state.isError, error: null }),
  useAnswerInvitation: () => ({ mutate: state.answer, reset: vi.fn(), isPending: false, error: null }),
}))
vi.mock('@kutup/drive-core/people', () => ({ usePeople: () => ({ data: [] }), personOf: (_: unknown, account: string) => ({ name: account }) }))
vi.mock('@kutup/drive-core/identityStatus', () => ({ folderOwnerClaim: () => ({}) }))
vi.mock('./IdentityWarning', () => ({ IdentityWarningIcon: () => null }))

import { InvitationCount, ShareInvitations } from './ShareInvitations'

const invitation = (id: string, what: ShareInvitation['what'], name: string | null) =>
  ({ id, what, name, kind: 'folder', canEdit: false, from: { folder: { ownerAccount: 'ada@here.test' } } }) as unknown as ShareInvitation

let host: HTMLDivElement
let root: Root
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label)

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  state.data = []
  state.isError = false
  state.answer.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('share invitations', () => {
  it('shows nothing when none waits, and says when they could not be loaded', () => {
    act(() => root.render(<ShareInvitations what="drive" />))
    expect(host.textContent).toBe('')
    state.isError = true
    act(() => root.render(<ShareInvitations what="drive" />))
    expect(host.textContent).toContain('shareInvitations.loadFailed')
  })

  it('keeps albums to Photos and the rest to Drive, in the list and the count', () => {
    state.data = [invitation('1', 'folder', 'Plans'), invitation('2', 'file', 'Budget'), invitation('3', 'album', 'Trip')]
    act(() => root.render(<><InvitationCount what="drive" /><ShareInvitations what="albums" /></>))
    expect(host.querySelector('[data-testid=invitation-count]')!.textContent).toContain('2')
    expect(host.textContent).toContain('Trip')
    expect(host.textContent).not.toContain('Plans')
  })

  it('accepts at once, and declines only once confirmed', () => {
    state.data = [invitation('1', 'folder', 'Plans')]
    act(() => root.render(<ShareInvitations what="drive" />))
    act(() => button('shareInvitations.acceptNamed:Plans')!.click())
    expect(state.answer.mock.calls[0]?.[0]).toMatchObject({ accept: true, invitation: { id: '1' } })
    state.answer.mockReset()
    act(() => button('shareInvitations.declineNamed:Plans')!.click())
    expect(state.answer).not.toHaveBeenCalled()
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].find((b) => b.textContent === 'shareInvitations.decline')!.click())
    expect(state.answer.mock.calls[0]?.[0]).toMatchObject({ accept: false, invitation: { id: '1' } })
  })

  it('one that cannot be read can only be declined', () => {
    state.data = [invitation('1', 'folder', null)]
    act(() => root.render(<ShareInvitations what="drive" />))
    expect(button('shareInvitations.acceptNamed:shareInvitations.unreadable')).toBeUndefined()
    expect(button('shareInvitations.declineNamed:shareInvitations.unreadable')).toBeDefined()
  })
})
