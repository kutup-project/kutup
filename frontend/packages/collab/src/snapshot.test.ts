import { describe, it, expect, vi } from 'vitest'
import * as Y from 'yjs'
import { SnapshotTrigger } from './snapshot'
import type { CollabStates, StatePosition } from './states'

class Full extends Error {}

/** Where the trigger stores: a fake, recording what it is asked. Default: storing succeeds; no versions yet (`newest`: the newest version's id). */
function fakeStates(newest: string | null = null) {
  return {
    saveState: vi.fn<CollabStates['saveState']>().mockResolvedValue({ id: 'v1', seqAtSnapshot: 0 }),
    newestVersionId: vi.fn<CollabStates['newestVersionId']>().mockResolvedValue(newest),
    labelVersion: vi.fn<CollabStates['labelVersion']>().mockResolvedValue(undefined),
    isQuotaExceeded: (error: unknown) => error instanceof Full,
  }
}

const at = (seq: number, docKeyId = 1): (() => StatePosition) => () => ({ seq, docKeyId })

describe('SnapshotTrigger', () => {
  it('does not snapshot when no updates have arrived', async () => {
    const states = fakeStates()
    const t = new SnapshotTrigger({ ydoc: new Y.Doc(), states, getPosition: at(0) })
    // forceSave with no updates and no label is a no-op
    await t.forceSave()
    expect(states.saveState).not.toHaveBeenCalled()
    t.destroy()
  })

  it('forceSave with explicit label always snapshots', async () => {
    const states = fakeStates()
    const t = new SnapshotTrigger({ ydoc: new Y.Doc(), states, getPosition: at(5) })
    await t.forceSave('checkpoint-1', true)
    expect(states.saveState).toHaveBeenCalledTimes(1)
    expect(states.saveState.mock.calls[0][1]).toEqual({ label: 'checkpoint-1', keepForever: true, position: { seq: 5, docKeyId: 1 } })
    t.destroy()
  })

  it('hard ceiling of 200 updates triggers a snapshot', async () => {
    const ydoc = new Y.Doc()
    const ytext = ydoc.getText('content')
    const states = fakeStates()
    const t = new SnapshotTrigger({ ydoc, states, getPosition: at(0) })
    // Fire 201 distinct updates.
    for (let i = 0; i < 201; i++) {
      ytext.insert(0, 'x')
    }
    // The hard-ceiling branch fires .snapshot() synchronously (no setTimeout). Wait a tick.
    await new Promise((r) => setTimeout(r, 50))
    expect(states.saveState).toHaveBeenCalled()
    t.destroy()
  })

  it('forceSave on a full storage calls onError + disarms the trigger', async () => {
    const ydoc = new Y.Doc()
    const onError = vi.fn()
    // First save: full. Later ones would succeed, but the trigger should
    // disarm after it and never save again on its own.
    const states = fakeStates()
    states.saveState.mockRejectedValueOnce(new Full())
    const t = new SnapshotTrigger({ ydoc, states, getPosition: at(0), onError })
    await t.forceSave('checkpoint-1', false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Full)

    // Subsequent edits must NOT trigger another autosave attempt.
    ydoc.getText('c').insert(0, 'x')
    // Waiting > IDLE_MS would time the test out; if disarmed, no timer was even set.
    await new Promise((r) => setTimeout(r, 100))
    expect(states.saveState).toHaveBeenCalledTimes(1) // still just the full one
    t.destroy()
  })

  it('forceSave re-throws other errors', async () => {
    const onError = vi.fn()
    const states = fakeStates()
    states.saveState.mockRejectedValueOnce(new Error('boom'))
    const t = new SnapshotTrigger({ ydoc: new Y.Doc(), states, getPosition: at(0), onError })
    await expect(t.forceSave('checkpoint-1', false)).rejects.toThrow('boom')
    expect(onError).toHaveBeenCalledTimes(1)
    t.destroy()
  })

  it('naming unchanged content names the latest version instead of storing a copy', async () => {
    const onSnapshot = vi.fn()
    const states = fakeStates('latest')
    const t = new SnapshotTrigger({ ydoc: new Y.Doc(), states, getPosition: at(0), onSnapshot })
    await t.forceSave('Milestone', true)
    expect(states.saveState).not.toHaveBeenCalled()
    expect(states.labelVersion).toHaveBeenCalledWith('latest', { label: 'Milestone', keepForever: true })
    expect(onSnapshot).toHaveBeenCalledWith('latest', true)
    t.destroy()
  })

  it('names the version it saved last without asking again', async () => {
    const states = fakeStates()
    states.saveState.mockResolvedValue({ id: 'v9', seqAtSnapshot: 2 })
    const ydoc = new Y.Doc()
    const t = new SnapshotTrigger({ ydoc, states, getPosition: at(2) })
    ydoc.getText('content').insert(0, 'x')
    await t.forceSave()
    await t.forceSave('Milestone', true)
    expect(states.newestVersionId).not.toHaveBeenCalled()
    expect(states.labelVersion).toHaveBeenCalledWith('v9', { label: 'Milestone', keepForever: true })
    t.destroy()
  })

  it('saves the state with the position read when it was encoded', async () => {
    const ydoc = new Y.Doc()
    let seq = 12
    const states = fakeStates()
    // A frame applied while the state is being stored is not in it: the
    // position must not move with it.
    states.saveState.mockImplementation(() => {
      seq = 13
      return Promise.resolve({ id: 'v9', seqAtSnapshot: 12 })
    })
    const t = new SnapshotTrigger({ ydoc, states, getPosition: () => ({ seq, docKeyId: 4 }) })
    ydoc.getText('content').insert(0, 'hello')
    await t.forceSave()
    const [state, opts] = states.saveState.mock.calls[0]
    expect(state).toEqual(Y.encodeStateAsUpdateV2(ydoc))
    expect(opts).toEqual({ label: undefined, keepForever: false, position: { seq: 12, docKeyId: 4 } })
    t.destroy()
  })
})
