/** How soon a pass that left something undone is tried again, and how often in a row. */
export const RETRY_MS = 10_000
const RETRIES = 3

/**
 * One pass at a time. Asked for while one runs, another follows it: what
 * came in after the running one had read the server is not left until the
 * next time somebody asks. `run` says whether everything was done; if not
 * (or it failed), it is tried again shortly, a few times.
 */
export function passes(run: () => Promise<boolean>): { start: () => void; stop: () => void } {
  let running = false
  let asked = false
  let left = RETRIES
  let retry: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const go = async () => {
    running = true
    clearTimeout(retry)
    let done: boolean
    do {
      asked = false
      done = await run().catch(() => false)
    } while (asked && !stopped)
    running = false
    if (stopped) return
    if (done) left = RETRIES
    else if (left-- > 0) retry = setTimeout(() => void go(), RETRY_MS)
  }
  return {
    start: () => {
      if (stopped) return
      left = RETRIES
      if (running) asked = true
      else void go()
    },
    /** For good: a pass under way finishes, and nothing follows it. */
    stop: () => {
      stopped = true
      clearTimeout(retry)
    },
  }
}
