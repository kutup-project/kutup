import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useWhenReady } from './useWhenReady'

const render = (value?: string, failed = false) =>
  renderHook((props: { value?: string; failed: boolean }) => useWhenReady(props.value, props.failed), { initialProps: { value, failed } })

describe('useWhenReady', () => {
  it('gives what is here at once, and waits for what is not', async () => {
    await expect(render('library').result.current()).resolves.toBe('library')
    const { result, rerender } = render()
    const done = vi.fn()
    const both = Promise.all([result.current().then(done), result.current().then(done)])
    rerender({ value: undefined, failed: false })
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    rerender({ value: 'library', failed: false })
    await both
    expect(done.mock.calls).toEqual([['library'], ['library']])
  })

  it('rejects once loading failed, and works again when it is tried again', async () => {
    const { result, rerender } = render()
    const waiting = result.current()
    rerender({ value: undefined, failed: true })
    await expect(waiting).rejects.toThrow('could not be loaded')
    await expect(result.current()).rejects.toThrow('could not be loaded')
    rerender({ value: 'library', failed: false })
    await expect(result.current()).resolves.toBe('library')
  })
})
