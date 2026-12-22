import { describe, expect, it } from 'vitest'
import { formatTime } from './invitationMail'

describe('invitation times', () => {
  it('shows a UTC time with its zone named (Intl refuses timeZoneName with dateStyle)', () => {
    expect(formatTime({ utc: '2026-12-22T06:00:00Z' }, 'en')).toBe('Tuesday, December 22, 2026 at 6:00 AM (UTC)')
  })

  it('shows a zoned time as written, with its zone', () => {
    expect(formatTime({ zoned: { local: '2026-12-22T09:00:00', tzid: 'Europe/Istanbul' } }, 'en')).toMatch(/^Tuesday, December 22, 2026 at 9:00 AM \(/)
  })
})
