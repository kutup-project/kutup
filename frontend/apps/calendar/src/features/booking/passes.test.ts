import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { passes, RETRY_MS } from './passes'

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('passes', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('runs once more when asked during a pass, never two at a time', async () => {
    const ends: ((done: boolean) => void)[] = []
    const run = vi.fn(() => new Promise<boolean>((resolve) => void ends.push(resolve)))
    const { start } = passes(run)
    start()
    // A booking request came in after this pass had read the server.
    start()
    start()
    expect(run).toHaveBeenCalledTimes(1)
    ends[0](true)
    await settle()
    expect(run).toHaveBeenCalledTimes(2)
    ends[1](true)
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('tries again shortly after a failure or something left, a few times', async () => {
    const run = vi.fn<() => Promise<boolean>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(false)
    const { start, stop } = passes(run)
    start()
    await settle()
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(RETRY_MS * 10)
    expect(run).toHaveBeenCalledTimes(4)
    // Asked again (the minute, the tab coming back): it starts over, until stopped.
    start()
    await settle()
    stop()
    await vi.advanceTimersByTimeAsync(RETRY_MS * 10)
    expect(run).toHaveBeenCalledTimes(5)
  })
})
