import { describe, expect, it, vi } from 'vitest'

vi.mock('@kutup/session/client', () => ({ default: { get: vi.fn() } }))

const { daysUntilPurge } = await import('./trash')

// The sweep deletes items older than the retention (docs/plans/photos-parity.md).
describe('days until the trash deletes an item', () => {
  const deletedAt = '2026-12-01T12:00:00Z'
  const at = (iso: string) => Date.parse(iso)

  it('counts the days left, rounded up', () => {
    expect(daysUntilPurge(deletedAt, 30, at('2026-12-01T12:00:00Z'))).toBe(30)
    expect(daysUntilPurge(deletedAt, 30, at('2026-12-01T13:00:00Z'))).toBe(30)
    expect(daysUntilPurge(deletedAt, 30, at('2026-12-30T12:00:00Z'))).toBe(1)
    expect(daysUntilPurge(deletedAt, 30, at('2026-12-31T11:59:00Z'))).toBe(1)
  })

  it('is 0 once due, before the hourly sweep takes it', () => {
    expect(daysUntilPurge(deletedAt, 30, at('2026-12-31T12:00:00Z'))).toBe(0)
    expect(daysUntilPurge(deletedAt, 30, at('2027-01-05T00:00:00Z'))).toBe(0)
  })

  it('has no day when the trash keeps items, or the date is unreadable', () => {
    expect(daysUntilPurge(deletedAt, 0)).toBeNull()
    expect(daysUntilPurge('not a date', 30)).toBeNull()
  })
})
