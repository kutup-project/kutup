import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicFile } from '@kutup/editors/public/share'

const share = vi.hoisted(() => ({
  linkKey: vi.fn(),
  loadShare: vi.fn(),
  downloadPublicFile: vi.fn(),
  openPublicFilePlayback: vi.fn(),
  readPublicFile: vi.fn(),
  publicFailure: vi.fn(),
  publicRetryAfter: vi.fn(),
}))
const order = vi.hoisted(() => [] as string[])
vi.mock('@kutup/editors/public/share', () => share)
vi.mock('@kutup/session/apps', () => ({ loadAppDirectory: vi.fn(() => Promise.resolve(void order.push('directory'))) }))
vi.mock('@kutup/editors/paths', () => ({ publicDocumentUrl: (token: string, id: string, hash: string) => `office/${token}/${id}${hash}` }))

const { kutupPublicSource: source } = await import('./kutupPublic')
const { takePendingLink } = await import('@kutup/drive-core/pendingLink')

const file = (fileKey: Uint8Array | null, content: object | null) =>
  ({ row: { id: 'f1', createdAt: '2026-11-30' }, name: 'a.mp4', mimeType: 'video/mp4', size: 3, fileKey, currentKey: fileKey, content, stateRevisionId: null }) as unknown as PublicFile

// Kutup's PublicSource is today's public link code (docs/plans/drive-source.md, PR 2).
describe('kutupPublicSource', () => {
  beforeEach(() => {
    order.length = 0
    vi.clearAllMocks()
  })

  it('loads the app origins before the share (an Office address needs them)', async () => {
    share.loadShare.mockImplementation(() => Promise.resolve((order.push('share'), { shareType: 'file', ownerAccount: 'a@x', files: [] })))
    await source.loadShare('tok', 'pw', 'fo1')
    expect(order).toEqual(['directory', 'share'])
    expect(share.loadShare).toHaveBeenCalledWith('tok', 'pw', 'fo1')
  })

  it('reads a file only when its key opened, and plays it only when its content is known too', () => {
    const key = new Uint8Array([1])
    expect(source.readable(file(key, null))).toBe(true)
    expect(source.readable(file(null, null))).toBe(false)
    expect(source.playable(file(key, {}))).toBe(true)
    expect(source.playable(file(key, null))).toBe(false)
    expect(source.playable(file(null, {}))).toBe(false)
  })

  it("hands Kutup's own objects to today's functions, and the link's key to Office", async () => {
    const f = file(new Uint8Array([1]), {})
    await source.download('tok', f)
    expect(share.downloadPublicFile).toHaveBeenCalledWith('tok', f)
    const signal = new AbortController().signal
    await source.read('tok', f, signal)
    expect(share.readPublicFile).toHaveBeenCalledWith('tok', f, signal)
    await source.openPlayback('tok', f, signal)
    expect(share.openPublicFilePlayback).toHaveBeenCalledWith('tok', f, signal, undefined, undefined)
    window.location.hash = '#key'
    expect(source.documentUrl?.('tok', f, null)).toBe('office/tok/f1#key')
  })

  it("leaves a link for the person's Drive, the key with it, and says where to go", () => {
    sessionStorage.clear()
    const view = { shareType: 'file' as const, ownerAccount: 'a@x.test', files: [file(null, null)], folders: [], folderId: null }
    share.linkKey.mockReturnValue(null)
    expect(source.save?.('tok', view)).toBeNull()
    share.linkKey.mockReturnValue(new Uint8Array(32).fill(7))
    expect(source.save?.('tok', view)).toBe('/shared')
    expect(takePendingLink()).toEqual({ token: 'tok', key: new Uint8Array(32).fill(7), kind: 'file', owner: 'a@x.test', name: 'a.mp4' })
    // A folder's link does not say the folder's name.
    source.save?.('tok', { ...view, shareType: 'collection' })
    expect(takePendingLink()?.name).toBeNull()
  })
})
