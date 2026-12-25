// A download the service worker streams to disk (@kutup/config
// src/sw/kutup-sw.js, "Downloads"), as Proton Drive's: for files too large
// for memory in browsers without a save picker (Firefox, Safari, phones).
//
//   page                         service worker              browser
//   start_download (port) ---->
//                         <----  ready
//   hidden frame, GET /sw/download/{id} ----------------->
//                         <----  started
//                         <----  pull   (the browser wants more)
//   chunk                 ---->  the response's body  ---->  the file on disk
//   end                   ---->
//
// The page sends a block only when asked, so nothing piles up while the disk
// or a "where to save" question holds the browser back. The page holds the
// keys and the bytes: closing it ends the download, so the browser asks
// first. A worker that is stopped loses the download; pings keep it running,
// and one that stops answering them fails it.

import { newStreamId } from '../stream/page'

export const DOWNLOAD_PATH = '/sw/download/'
/** How long the worker may take to answer, and the browser to ask for the file. */
const START_TIMEOUT_MS = 10_000
const PING_MS = 10_000
/** This many pings in a row unanswered: the worker is gone. Counted, not timed: a hidden tab's timers run late. */
const SILENT_PINGS = 6
/** The frame and the pings outlive the last block, which the browser may still be writing. */
const AFTER_END_MS = 30_000

export interface WorkerDownload {
  /** Resolves once the browser has taken the bytes. */
  write(plain: Uint8Array): Promise<void>
  finalize(): Promise<void>
  abort(): Promise<void>
}

type FromWorker = { type: 'ready' | 'started' | 'pull' | 'cancel' | 'pong' }

/** Stopped from the browser's own list of downloads: as a cancelled save picker, no failure to report. */
const cancelled = () => new DOMException('the download was cancelled', 'AbortError')

/**
 * Starts a download named `filename`, of exactly `size` bytes when given.
 * Null when it did not start (a worker of an older release, a browser that
 * ignores the frame): the caller still has its bytes.
 */
export async function openWorkerDownload(filename: string, size?: number): Promise<WorkerDownload | null> {
  const worker = navigator.serviceWorker?.controller
  if (!worker) return null
  const id = newStreamId()
  const { port1: port, port2 } = new MessageChannel()
  const frame = document.createElement('iframe')
  frame.hidden = true

  /** The browser's requests for more that have no block yet. */
  let pulls = 0
  let failure: Error | null = null
  let unanswered = 0
  let wake: (() => void) | null = null
  const signal = () => {
    wake?.()
    wake = null
  }
  const fail = (error: Error) => {
    failure ??= error
    signal()
  }

  let on: Partial<Record<FromWorker['type'], () => void>> = {}
  port.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    unanswered = 0
    if (data.type === 'pull') {
      pulls++
      signal()
    } else if (data.type === 'cancel') {
      fail(cancelled())
    }
    on[data.type]?.()
  }

  const answered = (type: 'ready' | 'started', ask: () => void) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS)
      on = {
        [type]: () => {
          clearTimeout(timer)
          resolve(true)
        },
      }
      ask()
    })
  const started =
    (await answered('ready', () => worker.postMessage({ type: 'start_download', id, filename, size }, [port2]))) &&
    (await answered('started', () => {
      frame.src = `${DOWNLOAD_PATH}${id}`
      document.body.append(frame)
    }))
  on = {}
  if (!started) {
    worker.postMessage({ type: 'drop_download', id })
    frame.remove()
    port.close()
    return null
  }

  const ping = () => worker.postMessage({ type: 'ping_download', id })
  const pings = setInterval(() => {
    if (++unanswered > SILENT_PINGS) fail(new Error('the service worker stopped'))
    else ping()
  }, PING_MS)
  const leaving = (event: BeforeUnloadEvent) => event.preventDefault()
  window.addEventListener('beforeunload', leaving)

  let closed = false
  const close = (delay: number) => {
    if (closed) return
    closed = true
    window.removeEventListener('beforeunload', leaving)
    setTimeout(() => {
      clearInterval(pings)
      frame.remove()
      port.close()
    }, delay)
  }

  /** Waits until the browser wants a block. */
  const wanted = async () => {
    while (!failure && pulls === 0) await new Promise<void>((resolve) => (wake = resolve))
    if (failure) {
      close(0)
      throw failure
    }
    pulls--
  }

  return {
    async write(plain) {
      if (plain.length === 0) return
      await wanted()
      // A copy to give away: the caller's block may be a view, or kept.
      const bytes = plain.slice().buffer
      port.postMessage({ type: 'chunk', bytes }, [bytes])
      // Messages on a port don't count as work for the worker; this does.
      ping()
    },
    async finalize() {
      // The browser asks once more after the last block: by then it has them all.
      await wanted()
      port.postMessage({ type: 'end' })
      close(AFTER_END_MS)
    },
    async abort() {
      if (closed) return
      port.postMessage({ type: 'abort' })
      close(1000)
    },
  }
}
