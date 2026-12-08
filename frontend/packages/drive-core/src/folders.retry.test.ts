import { describe, expect, it, vi } from 'vitest'

// A folder whose name failed to open is opened again by the next listing.
const openOwnedCollectionV1 = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@kutup/crypto', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openOwnedCollectionV1: (...args: unknown[]) => openOwnedCollectionV1(...args),
}))
vi.mock('@kutup/session/client', () => ({ default: {} }))

const { openRow } = await import('./folders')

const me = { accountId: 'me', authorityPublicKey: 'pk' } as never
const row = {
  id: 'c1', ownerAccountId: 'me', ownerKeyEnvelope: 'k1', nameEnvelope: 'n1', keyEpoch: 1, nameRevision: 2,
  epochStatementHash: 'h', collectionKind: 'folder', createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z',
} as never

describe('the folder name cache', () => {
  it('opens a folder again after it failed once', async () => {
    openOwnedCollectionV1.mockRejectedValueOnce(new Error('passing')).mockResolvedValue({ collectionKey: new Uint8Array(32), name: 'DOCS' })
    expect((await openRow(row, me)).name).toBeNull()
    expect((await openRow(row, me)).name).toBe('DOCS')
    await openRow(row, me)
    expect(openOwnedCollectionV1).toHaveBeenCalledTimes(2)
  })
})
