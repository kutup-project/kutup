import { beforeEach, describe, expect, it, vi } from 'vitest'
import { kutupCrypto } from './kutupCrypto'

// Kutup's CollabCrypto is today's calls, moved (docs/plans/drive-source.md, 3e):
// each method is checked against the call the editors and openCollabSession
// made themselves before.
const m = vi.hoisted(() => {
  class TooManyDevicesError extends Error {}
  const device = (id: number) => ({
    deviceId: id,
    account: 'aci:a@kutup.test',
    header: `${id}.cred`,
    manifestSequence: 4n,
    keypair: { publicKey: new Uint8Array(32), privateKey: new Uint8Array(64) },
  })
  return {
    TooManyDevicesError,
    device,
    currentDevice: vi.fn(() => Promise.resolve(device(3))),
    stillListed: vi.fn((): Promise<boolean | null> => Promise.resolve(true)),
    deviceRefused: vi.fn(() => Promise.resolve(true)),
    encryptCollabFrame: vi.fn(() => Promise.resolve(new Uint8Array([0xf0]))),
    openCollabFrame: vi.fn(),
    openCollabFrameAtGeneration: vi.fn(),
    collabSocketUrl: vi.fn(() => Promise.resolve('wss://drive.kutup.test/ws')),
    yjsSeedClientId: vi.fn(() => Promise.resolve(77)),
    checks: [] as unknown[],
  }
})
vi.mock('@kutup/session/currentDevice', () => ({
  currentDevice: m.currentDevice,
  stillListed: m.stillListed,
  deviceRefused: m.deviceRefused,
  TooManyDevicesError: m.TooManyDevicesError,
}))
vi.mock('./cryptoFrame', () => ({
  encryptCollabFrame: m.encryptCollabFrame,
  openCollabFrame: m.openCollabFrame,
  openCollabFrameAtGeneration: m.openCollabFrameAtGeneration,
}))
vi.mock('./socketUrl', () => ({ collabSocketUrl: m.collabSocketUrl }))
vi.mock('@kutup/crypto/yjsSeed', () => ({ yjsSeedClientId: m.yjsSeedClientId }))
vi.mock('./senders', () => ({
  SenderCheck: class {
    constructor(readonly options: unknown) {
      m.checks.push(options)
    }
  },
}))

const fileKey = new Uint8Array(32).fill(1)
const olderKey = new Uint8Array(32).fill(2)
const authority = vi.fn()
const name = vi.fn()

function crypto(base?: string) {
  return kutupCrypto({
    fileId: 'f1',
    base,
    fileKey,
    keyGeneration: 3,
    fileKeyAt: (generation) => Promise.resolve(generation === 2 ? olderKey : new Uint8Array()),
    authority,
    name,
  })
}

const opened = {
  sender: 'aci:b@kutup.test',
  kind: 1,
  keyGeneration: 2,
  docKeyId: 1,
  deviceId: 5,
  manifestSequence: 9n,
  sequence: 42n,
  plaintext: new Uint8Array([1, 2]),
}

beforeEach(() => {
  vi.clearAllMocks()
  m.checks.length = 0
})

describe('kutupCrypto', () => {
  it("is this sign-in's device as the sender; the device limit is TooManyDevicesError", async () => {
    const c = crypto()
    const sender = await c.sender()
    expect(sender).toMatchObject({ account: 'aci:a@kutup.test', deviceId: 3 })
    expect(c.isDeviceLimit(new m.TooManyDevicesError())).toBe(true)
    expect(c.isDeviceLimit(new Error('other'))).toBe(false)
  })

  it('seals under the file key as the device, with the hello’s document key', async () => {
    const c = crypto()
    const sender = await c.sender()
    const plaintext = new Uint8Array([9])
    expect(await c.seal(sender, { kind: 8, plaintext, sequence: 7n, docKeyId: 2 })).toEqual(new Uint8Array([0xf0]))
    expect(m.encryptCollabFrame).toHaveBeenCalledWith(
      plaintext,
      8,
      { fileId: 'f1', keyGeneration: 3, docKeyId: 2, sequence: 7n },
      fileKey,
      sender,
    )
  })

  it('seals only as a sender it gave out', async () => {
    await expect(crypto().seal({ account: 'aci:a@kutup.test', deviceId: 3 }, { kind: 1, plaintext: new Uint8Array(), sequence: 1n, docKeyId: 1 })).rejects.toThrow()
    await expect(crypto().socketUrl({ account: 'aci:a@kutup.test', deviceId: 3 })).rejects.toThrow()
  })

  it('opens under the current key only, or any generation for a replayed log', async () => {
    m.openCollabFrame.mockResolvedValue(opened)
    m.openCollabFrameAtGeneration.mockImplementation(
      async (_bytes: Uint8Array, keyAt: (generation: number) => Promise<Uint8Array>) => {
        expect(await keyAt(3)).toBe(fileKey)
        expect(await keyAt(2)).toBe(olderKey)
        return opened
      },
    )
    const c = crypto()
    const bytes = new Uint8Array([5])
    const frame = { sender: 'aci:b@kutup.test', deviceId: 5, kind: 1, sequence: 42n, plaintext: opened.plaintext }
    expect(await c.open(bytes, { anyGeneration: false })).toEqual(frame)
    expect(m.openCollabFrame).toHaveBeenCalledWith(bytes, fileKey, { fileId: 'f1', keyGeneration: 3 })
    expect(await c.open(bytes, { anyGeneration: true })).toEqual(frame)
    expect(m.openCollabFrameAtGeneration).toHaveBeenCalledWith(bytes, expect.any(Function), { fileId: 'f1', keyGeneration: 3 })
  })

  it("names a first content's seed by kutup-crypto's id for the file", async () => {
    const content = new Uint8Array([1, 2])
    expect(await crypto().seedClientId(content)).toBe(77)
    expect(m.yjsSeedClientId).toHaveBeenCalledWith('f1', content)
  })

  it("connects to this server's route, or a file on another server's route through it", async () => {
    const local = crypto()
    const sender = await local.sender()
    await local.socketUrl(sender)
    expect(m.collabSocketUrl).toHaveBeenLastCalledWith(sender, '/drive/files/f1')
    await crypto('/drive/federation/folder-shares/s1/files/f1').socketUrl(sender)
    expect(m.collabSocketUrl).toHaveBeenLastCalledWith(sender, '/drive/federation/folder-shares/s1/files/f1')
  })

  it('keeps a refused device the account still lists (or can’t tell)', async () => {
    const c = crypto()
    const sender = await c.sender()
    m.stillListed.mockResolvedValueOnce(true)
    expect(await c.refused(sender)).toBeNull()
    m.stillListed.mockResolvedValueOnce(null)
    expect(await c.refused(sender)).toBeNull()
    expect(m.deviceRefused).not.toHaveBeenCalled()
  })

  it('forgets a device the account stopped listing, and registers the next once per page', async () => {
    const c = crypto()
    const sender = await c.sender()
    m.stillListed.mockResolvedValueOnce(false)
    m.currentDevice.mockResolvedValueOnce(m.device(4))
    const replacement = await c.refused(sender)
    expect(m.deviceRefused).toHaveBeenCalledTimes(1)
    const next = await replacement?.next()
    expect(next).toMatchObject({ deviceId: 4 })
    // The next one seals.
    await c.seal(next!, { kind: 1, plaintext: new Uint8Array(), sequence: 1n, docKeyId: 1 })

    // This page replaced one already: no other.
    m.stillListed.mockResolvedValueOnce(false)
    m.deviceRefused.mockResolvedValueOnce(false)
    expect(await (await c.refused(sender))?.next()).toBeNull()
  })

  it("checks senders with the identity pins and Kutup's names, telling the editor", () => {
    const onRefused = vi.fn()
    const onMalformed = vi.fn()
    crypto().senders({ onRefused, onMalformed })
    expect(m.checks).toEqual([{ onRefused, onMalformed, authority, name }])
  })
})
