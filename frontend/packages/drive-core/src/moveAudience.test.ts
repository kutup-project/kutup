import { beforeEach, describe, expect, it, vi } from 'vitest'

const access = vi.hoisted(() => ({ loadAccess: vi.fn<(id: string) => Promise<unknown>>() }))
vi.mock('./access', () => access)

const { moveAudience } = await import('./moveAudience')

const member = (accountId: string, includeSubfolders: boolean) => ({ accountId, account: `${accountId}@kutup.dev`, includeSubfolders })
const nobody = { members: [], publicLinks: [], federatedShares: [], above: [] }
const folder = (id: string, parentId: string | null = 'home', source = 'owned') => ({ id, parentId, source }) as never

const answers: Record<string, object> = {}
beforeEach(() => {
  for (const key of Object.keys(answers)) delete answers[key]
  access.loadAccess.mockReset().mockImplementation((id) => Promise.resolve({ ...nobody, ...answers[id] }))
})

describe('who a move lets in', () => {
  it('is nobody for a folder nobody else opens, or someone else\'s', async () => {
    expect(await moveAudience([{ folder: folder('a') }], folder('dest'))).toBeNull()
    expect(await moveAudience([{ folder: folder('a') }], folder('dest', 'x', 'shared'))).toBeNull()
    expect(access.loadAccess).not.toHaveBeenCalledWith('x')
  })

  it('is, for a folder, those whose access includes subfolders, from above too', async () => {
    answers.dest = {
      members: [member('bob', true), member('carol', false)],
      publicLinks: [{ includeSubfolders: false }, { includeSubfolders: true }],
      federatedShares: [{ recipientServer: 'b.org', recipientAccountId: '1', recipientUsername: 'dan' }],
      above: [{ folderId: 'top', members: [member('erin', true)], publicLinks: 2 }],
    }
    expect(await moveAudience([{ folder: folder('a') }], folder('dest'))).toEqual({ people: ['bob@kutup.dev', 'erin@kutup.dev'], links: 3 })
    // A file is seen by everyone with the folder.
    expect(await moveAudience([{ folder: folder('home'), file: {} }], folder('dest'))).toEqual({
      people: ['bob@kutup.dev', 'carol@kutup.dev', 'dan@b.org', 'erin@kutup.dev'],
      links: 4,
    })
  })

  it('leaves out who opens it already', async () => {
    const above = [{ folderId: 'top', members: [member('erin', true)], publicLinks: 1 }]
    answers.home = { above }
    answers.dest = { above }
    expect(await moveAudience([{ folder: folder('a') }], folder('dest'))).toBeNull()
    answers.dest = { above, members: [member('bob', true)] }
    expect(await moveAudience([{ folder: folder('a') }], folder('dest'))).toEqual({ people: ['bob@kutup.dev'], links: 0 })
  })

  it('fails when it can\'t be known, so nothing moves unasked', async () => {
    access.loadAccess.mockRejectedValue(new Error('offline'))
    await expect(moveAudience([{ folder: folder('a') }], folder('dest'))).rejects.toThrow('offline')
  })
})
