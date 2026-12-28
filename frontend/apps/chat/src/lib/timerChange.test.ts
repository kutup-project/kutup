import { describe, expect, it } from 'vitest'
import { changeTimer, timerBeingSet } from './timerChange'

describe('a timer being changed', () => {
  it('is what a message written meanwhile waits for and carries', async () => {
    let finish!: () => void
    const change = changeTimer('a', 30, () => new Promise<void>((resolve) => (finish = resolve)))
    let carried: unknown = 'waiting'
    const send = timerBeingSet('a').then((timer) => (carried = timer))
    expect(await timerBeingSet('b')).toBeNull()
    expect(carried).toBe('waiting')
    finish()
    await Promise.all([change, send])
    expect(carried).toEqual({ seconds: 30 })
    // Done: the conversation itself says it from here on.
    expect(await timerBeingSet('a')).toBeNull()
  })

  it('turned off is carried too', async () => {
    let finish!: () => void
    const change = changeTimer('a', undefined, () => new Promise<void>((resolve) => (finish = resolve)))
    const send = timerBeingSet('a')
    finish()
    await change
    expect(await send).toEqual({ seconds: undefined })
  })

  it('that fails stops the message', async () => {
    let fail!: (error: Error) => void
    const change = changeTimer('a', 30, () => new Promise<void>((_, reject) => (fail = reject)))
    const send = timerBeingSet('a')
    fail(new Error('offline'))
    await expect(change).rejects.toThrow('offline')
    await expect(send).rejects.toThrow('offline')
    expect(await timerBeingSet('a')).toBeNull()
  })
})
