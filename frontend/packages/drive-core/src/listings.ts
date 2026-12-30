import api from '@kutup/session/client'

/**
 * Drive's own lists, asked for with the tag of the last answer
 * (docs/plans/drive-live-updates.md). An unchanged list comes back as a `304`
 * without a body, and the rows held from last time are returned: the same
 * array, so a caller can tell by `===` that nothing changed.
 */
const held = new Map<string, { tag: string; rows: unknown[] }>()

/** How often an open app asks again: Proton's event interval. */
export const LIVE_MS = 30_000

/** Lists held at once; the longest unused goes first. */
const HELD_LISTS = 32

export async function getList<T>(path: string, params?: Record<string, string | boolean>): Promise<T[]> {
  const key = `${path}?${JSON.stringify(params ?? {})}`
  const last = held.get(key)
  const answer = await api.get<T[]>(path, {
    ...(params ? { params } : {}),
    ...(last ? { headers: { 'If-None-Match': last.tag }, validateStatus: (status) => status === 304 || (status >= 200 && status < 300) } : {}),
  })
  if (last && answer.status === 304) {
    held.delete(key)
    held.set(key, last)
    return last.rows as T[]
  }
  held.delete(key)
  const tag: unknown = answer.headers?.etag
  if (typeof tag === 'string' && tag) {
    held.set(key, { tag, rows: answer.data })
    const oldest = held.keys().next().value
    if (held.size > HELD_LISTS && oldest !== undefined) held.delete(oldest)
  }
  return answer.data
}
