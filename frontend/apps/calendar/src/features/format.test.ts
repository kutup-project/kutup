import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatHour, formatLongDate, formatTime, formatWeekday } from './format'

afterEach(() => vi.restoreAllMocks())

describe('format', () => {
  it('keeps each language, option and clock apart', () => {
    for (let twice = 0; twice < 2; twice++) {
      expect(formatTime('2026-12-31T15:30:00', 'en', false)).toBe('15:30')
      expect(formatTime('2026-12-31T15:30:00', 'en', true)).toMatch(/^3:30\sPM$/)
      expect(formatTime('2026-12-31T15:30:00', 'tr', null)).toBe('15:30')
      expect(formatHour(15, 'en', true)).toMatch(/^3\sPM$/)
      expect(formatWeekday('2026-12-31', 'en', 'long')).toBe('Thursday')
      expect(formatWeekday('2026-12-31', 'en')).toBe('Thu')
      expect(formatLongDate('2026-12-31', 'tr')).toBe('31 Aralık 2026 Perşembe')
    }
  })

  it('makes one formatter for a whole week of slots', () => {
    const Real = Intl.DateTimeFormat
    const made = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      return new Real(...args)
    })
    for (let slot = 0; slot < 336; slot++) formatTime(`2026-12-31T${String(Math.floor(slot / 2) % 24).padStart(2, '0')}:00:00`, 'de', false)
    expect(made.mock.calls.length).toBe(1)
  })
})
