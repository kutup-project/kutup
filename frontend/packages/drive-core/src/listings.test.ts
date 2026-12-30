import { beforeEach, describe, expect, it, vi } from 'vitest'

// Lists asked for again by tag (docs/plans/drive-live-updates.md).
const get = vi.fn<(path: string, config: { headers?: Record<string, string>; validateStatus?: (s: number) => boolean }) => Promise<unknown>>()
vi.mock('@kutup/session/client', () => ({ default: { get } }))
const { getList } = await import('./listings')

beforeEach(() => get.mockReset())

describe('getList', () => {
  it('names the last tag, and gives the same rows back while nothing changed', async () => {
    get.mockResolvedValueOnce({ status: 200, data: [{ id: 'a' }], headers: { etag: '"1"' } })
    const first = await getList('/one')
    expect(get.mock.calls[0]![1].headers).toBeUndefined()

    get.mockResolvedValueOnce({ status: 304, data: '', headers: { etag: '"1"' } })
    expect(await getList('/one')).toBe(first)
    const config = get.mock.calls[1]![1]
    expect(config.headers).toEqual({ 'If-None-Match': '"1"' })
    expect([200, 304, 401, 500].map((s) => config.validateStatus!(s))).toEqual([true, true, false, false])
  })

  it('takes a changed list and its new tag', async () => {
    get.mockResolvedValueOnce({ status: 200, data: [], headers: { etag: '"1"' } })
    await getList('/two')
    get.mockResolvedValueOnce({ status: 200, data: [{ id: 'b' }], headers: { etag: '"2"' } })
    expect(await getList('/two')).toEqual([{ id: 'b' }])
    get.mockResolvedValueOnce({ status: 304, data: '', headers: {} })
    expect(await getList('/two')).toEqual([{ id: 'b' }])
    expect(get.mock.calls[2]![1].headers).toEqual({ 'If-None-Match': '"2"' })
  })

  it('keeps lists with other parameters apart, and works without a tag', async () => {
    get.mockResolvedValue({ status: 200, data: [], headers: {} })
    await getList('/three', { below: true })
    await getList('/three', { below: true })
    expect(get.mock.calls[1]![1]).toEqual({ params: { below: true } })
  })
})
