const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How many days are left before the trash's sweep deletes an item moved
 * there at `deletedAt` for good: the server's hourly sweep takes items older
 * than `retentionDays` (`jobs::trash_sweep_once`). Rounded up, so the last
 * day reads 1; 0 once it is due; null when the trash keeps items until
 * emptied (a retention of 0) or the date can't be read.
 */
export function daysUntilPurge(deletedAt: string, retentionDays: number, now: number = Date.now()): number | null {
  if (!(retentionDays > 0)) return null
  const deleted = Date.parse(deletedAt)
  if (Number.isNaN(deleted)) return null
  const left = deleted + retentionDays * DAY_MS - now
  return left <= 0 ? 0 : Math.ceil(left / DAY_MS)
}
