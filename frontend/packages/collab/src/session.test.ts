import * as Y from 'yjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CollabCrypto, CollabSender, FrameVerdict, OpenedFrame, SenderVerifier } from './crypto'
import type { CollabStates } from './states'
import { openCollabSession, type CollabSession } from './session'
import type { CollabTransportOpts } from './transport'

// openCollabSession over a CollabCrypto that is not Kutup's (docs/plans/drive-source.md,
// 3e): frames in the clear, a relay in memory. The session seals, opens and trusts
// frames only through the crypto it is given.

/** The relay: every tab's transport in one room; a frame goes to the others. */
const room = vi.hoisted(() => ({
  tabs: [] as { opts: CollabTransportOpts; url: string; closed: boolean }[],
  frames: [] as Uint8Array[],
}))

vi.mock('./transport', () => ({
  CollabTransport: class {
    private readonly tab: { opts: CollabTransportOpts; url: string; closed: boolean }
    constructor(opts: CollabTransportOpts) {
      const tab = { opts, url: '', closed: false }
      this.tab = tab
      room.tabs.push(tab)
      void (async () => {
        tab.url = typeof opts.url === 'string' ? opts.url : await opts.url()
        opts.onHello({ type: 'hello', fileId: 'f1', currentDocKeyId: 7, headSeq: 0, mySenderSeqHigh: 0, peers: [] })
      })()
    }
    send(bytes: Uint8Array) {
      room.frames.push(bytes)
      for (const other of room.tabs) {
        if (other !== this.tab && !other.closed) void other.opts.onFrame(bytes, { live: true })
      }
    }
    resync() {}
    pendingCount() {
      return 0
    }
    close() {
      this.tab.closed = true
    }
  },
}))

/** A frame in the clear: who sealed it, then what. */
interface ClearFrame {
  account: string
  deviceId: number
  kind: number
  sequence: string
  docKeyId: number
  plaintext: number[]
  forged?: boolean
}

const encode = (frame: ClearFrame) => new TextEncoder().encode(JSON.stringify(frame))
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as ClearFrame

function fakeCrypto(account: string, over: Partial<CollabCrypto> = {}) {
  let device = 1
  return {
    sender: vi.fn((): Promise<CollabSender> => Promise.resolve({ account, deviceId: device })),
    isDeviceLimit: (error: unknown) => error instanceof Error && error.message === 'limit',
    refused: vi.fn<CollabCrypto['refused']>(() =>
      Promise.resolve({ next: () => Promise.resolve({ account, deviceId: ++device }) }),
    ),
    socketUrl: vi.fn((sender: CollabSender) => Promise.resolve(`relay:${sender.account}#${sender.deviceId}`)),
    seedClientId: (content: Uint8Array) => Promise.resolve(content.length + 1),
    seal: vi.fn((sender: CollabSender, frame: Parameters<CollabCrypto['seal']>[1]) =>
      Promise.resolve(
        encode({
          account: sender.account,
          deviceId: sender.deviceId,
          kind: frame.kind,
          sequence: frame.sequence.toString(),
          docKeyId: frame.docKeyId,
          plaintext: [...frame.plaintext],
        }),
      ),
    ),
    open: vi.fn((bytes: Uint8Array): Promise<OpenedFrame> => {
      const frame = decode(bytes)
      return Promise.resolve({
        sender: frame.account,
        deviceId: frame.deviceId,
        kind: frame.kind,
        sequence: BigInt(frame.sequence),
        plaintext: new Uint8Array(frame.plaintext),
      })
    }),
    senders: (): SenderVerifier => ({
      verify: (bytes: Uint8Array): Promise<FrameVerdict> => Promise.resolve(decode(bytes).forged ? 'forged' : 'take'),
      whenTrusted: () => () => undefined,
      close: () => undefined,
    }),
    ...over,
  } satisfies CollabCrypto
}

function fakeStates(): CollabStates {
  return {
    loadState: () => Promise.resolve({ state: new Uint8Array(), seq: 0 }),
    loadStateAt: () => Promise.resolve(new Uint8Array()),
    saveState: () => Promise.resolve({ id: 'v1', seqAtSnapshot: 0 }),
    newestVersionId: () => Promise.resolve(null),
    labelVersion: () => Promise.resolve(),
    isQuotaExceeded: () => false,
  }
}

const open: CollabSession[] = []

async function tab(crypto: CollabCrypto) {
  const session = await openCollabSession({
    crypto,
    readOnly: false,
    states: fakeStates(),
    username: 'someone',
    cursorColor: '#336699',
    replaceContent: () => undefined,
    labels: { preRestore: () => 'before', restored: () => 'restored' },
    onStatus: () => undefined,
    senders: crypto.senders({}),
    signal: new AbortController().signal,
  })
  if (!session) throw new Error('not opened')
  open.push(session)
  return session
}

const textOf = (session: CollabSession) => session.doc.getText('content').toJSON()

afterEach(() => {
  for (const session of open.splice(0)) session.close()
  room.tabs.length = 0
  room.frames.length = 0
})

describe('openCollabSession over a CollabCrypto', () => {
  it("two tabs co-edit: each edit is sealed as its tab's sender and opened by the other", async () => {
    const aliceCrypto = fakeCrypto('alice')
    const bobCrypto = fakeCrypto('bob')
    const alice = await tab(aliceCrypto)
    const bob = await tab(bobCrypto)
    await vi.waitFor(() => expect(room.tabs.every((t) => t.url)).toBe(true))
    expect(room.tabs.map((t) => t.url)).toEqual(['relay:alice#1', 'relay:bob#1'])

    alice.doc.getText('content').insert(0, 'hello')
    await vi.waitFor(() => expect(textOf(bob)).toBe('hello'))
    bob.doc.getText('content').insert(5, ' world')
    await vi.waitFor(() => expect(textOf(alice)).toBe('hello world'))

    // Sealed with the document key the relay named, opened from any key generation.
    const sealed = vi.mocked(aliceCrypto.seal).mock.calls.find(([, frame]) => frame.kind === 1)
    expect(sealed?.[0]).toEqual({ account: 'alice', deviceId: 1 })
    expect(sealed?.[1].docKeyId).toBe(7)
    expect(bobCrypto.open).toHaveBeenCalledWith(expect.anything(), { anyGeneration: true })
  })

  it('drops a frame its verifier calls forged', async () => {
    const bob = await tab(fakeCrypto('bob'))
    await vi.waitFor(() => expect(room.tabs[0]?.url).toBeTruthy())
    const intruder = new Y.Doc()
    intruder.getText('content').insert(0, 'forged')
    const update = Y.encodeStateAsUpdate(intruder)
    const frame = { account: 'mallory', deviceId: 1, kind: 1, sequence: '1', docKeyId: 7, plaintext: [...update] }
    await room.tabs[0].opts.onFrame(encode({ ...frame, forged: true }), { live: true })
    expect(textOf(bob)).toBe('')
    // The same frame, trusted, applies.
    await room.tabs[0].opts.onFrame(encode(frame), { live: true })
    expect(textOf(bob)).toBe('forged')
  })

  it("rejects with the crypto's device-limit error when no sender can be had", async () => {
    const crypto = fakeCrypto('alice', { sender: () => Promise.reject(new Error('limit')) })
    const error = await tab(crypto).catch((e: unknown) => e)
    expect(crypto.isDeviceLimit(error)).toBe(true)
    expect(room.tabs).toHaveLength(0)
  })

  it('takes the next sender after the relay refused this one, and seals as it', async () => {
    const crypto = fakeCrypto('alice')
    const alice = await tab(crypto)
    await vi.waitFor(() => expect(room.tabs[0]?.url).toBe('relay:alice#1'))
    await room.tabs[0].opts.onRefused?.()
    expect(crypto.refused).toHaveBeenCalledWith({ account: 'alice', deviceId: 1 })
    // The next connect asks for the new sender's address.
    expect(await (room.tabs[0].opts.url as () => Promise<string>)()).toBe('relay:alice#2')
    alice.doc.getText('content').insert(0, 'x')
    await vi.waitFor(() => expect(vi.mocked(crypto.seal).mock.calls.some(([sender, frame]) => frame.kind === 1 && sender.deviceId === 2)).toBe(true))
  })

  it('keeps its sender when the crypto says it still stands', async () => {
    const crypto = fakeCrypto('alice', { refused: vi.fn<CollabCrypto['refused']>(() => Promise.resolve(null)) })
    await tab(crypto)
    await vi.waitFor(() => expect(room.tabs[0]?.url).toBe('relay:alice#1'))
    await room.tabs[0].opts.onRefused?.()
    expect(await (room.tabs[0].opts.url as () => Promise<string>)()).toBe('relay:alice#1')
  })
})
