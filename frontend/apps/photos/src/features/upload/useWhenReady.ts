import { useCallback, useEffect, useRef } from 'react'

/**
 * A function that gives `value` as soon as there is one: for an action taken
 * while the page is still loading. Rejects once loading has `failed`.
 */
export function useWhenReady<T>(value: T | undefined, failed: boolean): () => Promise<T> {
  const latest = useRef({ value, failed })
  latest.current = { value, failed }
  const waiting = useRef<{ resolve: (value: T) => void; reject: (error: Error) => void }[]>([])
  const settle = useCallback(() => {
    const now = latest.current
    if (now.value === undefined && !now.failed) return
    for (const { resolve, reject } of waiting.current.splice(0)) {
      if (now.value !== undefined) resolve(now.value)
      else reject(new Error('the library could not be loaded'))
    }
  }, [])
  useEffect(settle, [settle, value, failed])
  return useCallback(
    () =>
      new Promise<T>((resolve, reject) => {
        waiting.current.push({ resolve, reject })
        settle()
      }),
    [settle],
  )
}
