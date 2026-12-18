import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QuotaExceededError } from '@kutup/session/errors'
import { kutupStates, type StateCommit } from './kutupStates'

// The HTTP layer and the sealing, recorded: what kutupStates sends is checked
// request by request, as the server receives it (docs/plans/drive-source.md, 3d:
// the same requests as SnapshotTrigger's own sealing and storing sent before).
const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}))
vi.mock('@kutup/session/client', () => ({ default: http }))

const crypto = vi.hoisted(() => ({
  sealed: [] as { bytes: Uint8Array; key: Uint8Array; context: unknown; signer: unknown }[],
  opened: [] as { blob: Uint8Array; key: Uint8Array; expected: unknown }[],
}))
vi.mock('@kutup/crypto/driveBlocks', () => ({
  newRevisionId: () => 'rev-1',
  manifestSignerOf: (identityRoot: unknown, accountId: string) => Promise.resolve({ identityRoot, accountId }),
  sealDriveFile: (bytes: Uint8Array, key: Uint8Array, context: unknown, signer: unknown) => {
    crypto.sealed.push({ bytes, key, context, signer })
    return Promise.resolve({ bytes: new Uint8Array([0x5e, ...bytes]), revisionContentEnvelope: 'content-envelope' })
  },
  openDriveObject: (blob: Uint8Array, key: Uint8Array, expected: unknown) => {
    crypto.opened.push({ blob, key, expected })
    return Promise.resolve(blob.slice(1))
  },
}))
vi.mock('@kutup/session/store', () => ({
  getSession: () => ({ accountId: 'acc-1', roots: { identityRoot: 'root-1' } }),
}))

const KEY = new Uint8Array([7])
const OLD_KEY = new Uint8Array([6])

/** A Blob's bytes (jsdom's Blob has no arrayBuffer()). */
function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsArrayBuffer(blob)
  })
}

/** A FormData as the server reads it: each field, the file as its bytes. */
async function fields(form: FormData): Promise<[string, string | number[]][]> {
  const out: [string, string | number[]][] = []
  for (const [name, value] of form.entries()) {
    out.push([name, typeof value === 'string' ? value : [...(await bytesOf(value))]])
  }
  return out
}

function version(id: string, extra: Partial<{ kind: 'file' | 'yjs'; seqAtSnapshot: number; keyGeneration: number }> = {}) {
  return { id, kind: 'yjs', seqAtSnapshot: 3, keyGeneration: 2, revisionContentEnvelope: `rc-${id}`, ...extra }
}

beforeEach(() => {
  http.get.mockReset()
  http.post.mockReset()
  http.patch.mockReset()
  crypto.sealed.length = 0
  crypto.opened.length = 0
})

describe('kutupStates.saveState', () => {
  it('seals the state for a new revision and stores it in one request, with the metadata naming it', async () => {
    http.post.mockResolvedValue({ data: { id: 'rev-1', seqAtSnapshot: 12 } })
    const named: string[] = []
    const commitState: StateCommit = (revisionId, store) => {
      named.push(revisionId)
      return store({ metadataEnvelope: 'meta-env', metadataRevision: 8 })
    }
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 2, commitState })

    const saved = await states.saveState(new Uint8Array([1, 2, 3]), { label: 'Milestone', keepForever: true, position: { seq: 12, docKeyId: 4 } })

    expect(saved).toEqual({ id: 'rev-1', seqAtSnapshot: 12 })
    expect(crypto.sealed).toEqual([
      {
        bytes: new Uint8Array([1, 2, 3]),
        key: KEY,
        context: { fileId: 'f1', revisionId: 'rev-1', generation: 2 },
        signer: { identityRoot: 'root-1', accountId: 'acc-1' },
      },
    ])
    expect(named).toEqual(['rev-1'])
    expect(http.post).toHaveBeenCalledTimes(1)
    const [url, form] = http.post.mock.calls[0] as [string, FormData]
    expect(url).toBe('/drive/files/f1/versions')
    expect(await fields(form)).toEqual([
      ['kind', 'yjs'],
      ['seqAtSnapshot', '12'],
      ['docKeyId', '4'],
      ['keepForever', 'true'],
      ['label', 'Milestone'],
      ['revisionId', 'rev-1'],
      ['revisionContentEnvelope', 'content-envelope'],
      ['metadataEnvelope', 'meta-env'],
      ['metadataRevision', '8'],
      ['file', [0x5e, 1, 2, 3]],
    ])
  })

  it('an autosave: no label, kept by the retention period', async () => {
    http.post.mockResolvedValue({ data: { id: 'rev-1', seqAtSnapshot: 0 } })
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 1, commitState: (_id, store) => store({ metadataEnvelope: 'm', metadataRevision: 2 }) })
    await states.saveState(new Uint8Array([9]), { position: { seq: 0, docKeyId: 1 } })
    const [, form] = http.post.mock.calls[0] as [string, FormData]
    expect(await fields(form)).toEqual([
      ['kind', 'yjs'],
      ['seqAtSnapshot', '0'],
      ['docKeyId', '1'],
      ['keepForever', 'false'],
      ['revisionId', 'rev-1'],
      ['revisionContentEnvelope', 'content-envelope'],
      ['metadataEnvelope', 'm'],
      ['metadataRevision', '2'],
      ['file', [0x5e, 9]],
    ])
  })

  it('a file on another server saves through its route here', async () => {
    http.post.mockResolvedValue({ data: { id: 'rev-1', seqAtSnapshot: 3 } })
    const base = '/drive/federation/file-shares/s1'
    const states = kutupStates({ fileId: 'f1', base, fileKey: KEY, keyGeneration: 1 })
    await states.saveState(new Uint8Array([1]), { position: { seq: 3, docKeyId: 1 } })
    expect(http.post.mock.calls[0][0]).toBe(`${base}/versions`)
  })

  it('a full storage is QuotaExceededError, which it recognises', async () => {
    http.post.mockRejectedValue(Object.assign(new Error('413'), { isAxiosError: true, response: { status: 413 } }))
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 1 })
    const error = await states.saveState(new Uint8Array([1]), { position: { seq: 0, docKeyId: 1 } }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(QuotaExceededError)
    expect(states.isQuotaExceeded(error)).toBe(true)
    expect(states.isQuotaExceeded(new Error('other'))).toBe(false)
  })
})

describe('kutupStates loading', () => {
  it('opens the newest Yjs state against its own record, with the key of its generation', async () => {
    http.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/versions')
          ? { data: [version('whole', { kind: 'file' }), version('v2', { seqAtSnapshot: 9, keyGeneration: 1 }), version('v1')] }
          : { data: new Uint8Array([0x5e, 4, 5]).buffer },
      ),
    )
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 2, fileKeyAt: () => Promise.resolve(OLD_KEY) })
    expect(await states.loadState()).toEqual({ state: new Uint8Array([4, 5]), seq: 9 })
    expect(http.get).toHaveBeenLastCalledWith('/drive/files/f1/versions/v2/download', { responseType: 'arraybuffer' })
    expect(crypto.opened[0].key).toBe(OLD_KEY)
    expect(crypto.opened[0].expected).toEqual({ fileId: 'f1', generation: 1, revisionId: 'v2', revisionContentEnvelope: 'rc-v2' })
  })

  it('never saved: null; saved but empty: an empty state', async () => {
    http.get.mockResolvedValueOnce({ data: [version('whole', { kind: 'file' })] })
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 2 })
    expect(await states.loadState()).toBeNull()
    http.get.mockResolvedValueOnce({ data: [version('v1', { seqAtSnapshot: 4 })] }).mockResolvedValueOnce({ data: new ArrayBuffer(0) })
    expect(await states.loadState()).toEqual({ state: new Uint8Array(0), seq: 4 })
    expect(crypto.opened).toEqual([])
  })

  it('a version for a restore, by its id', async () => {
    http.get.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/versions') ? { data: [version('v2'), version('v1')] } : { data: new Uint8Array([0x5e, 8]).buffer }),
    )
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 2 })
    expect(await states.loadStateAt('v1')).toEqual(new Uint8Array([8]))
    expect(http.get).toHaveBeenLastCalledWith('/drive/files/f1/versions/v1/download', { responseType: 'arraybuffer' })
    await expect(states.loadStateAt('gone')).rejects.toThrow('no such version')
  })
})

describe('kutupStates naming and the seed', () => {
  it('names the newest version in place', async () => {
    http.get.mockResolvedValue({ data: [version('v2'), version('v1')] })
    http.patch.mockResolvedValue({ data: {} })
    const states = kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 2 })
    expect(await states.newestVersionId()).toBe('v2')
    await states.labelVersion('v2', { label: 'Milestone', keepForever: true })
    expect(http.patch).toHaveBeenCalledWith('/drive/files/f1/versions/v2', { label: 'Milestone', keepForever: true })
  })

  it('claims the seed: true only for the first to ask', async () => {
    let claimed = false
    http.post.mockImplementation((url: string) => {
      expect(url).toBe('/drive/files/f1/claim-seed')
      // The server's atomic claim: exactly one caller ever commits.
      const committed = !claimed
      claimed = true
      return Promise.resolve({ data: { committed } })
    })
    const tab = () => kutupStates({ fileId: 'f1', fileKey: KEY, keyGeneration: 1 })
    const answers = await Promise.all([tab().claimSeed(), tab().claimSeed(), tab().claimSeed()])
    expect(answers.filter(Boolean)).toHaveLength(1)
    expect(await tab().claimSeed()).toBe(false)
  })
})
