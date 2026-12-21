import { describe, expect, it } from 'vitest'
import { defaultForm, formOf, minutesOf, rulesOf, textOf } from './availability'

// Istanbul is UTC+3 all year: a fixed conversion is enough here.
const toUtc = (local: string) => Promise.resolve(new Date(`${local}+03:00`).toISOString())
const toLocal = (utc: string) => Promise.resolve(new Date(Date.parse(utc) + 3 * 3600_000).toISOString().slice(0, 19))

describe('booking availability form', () => {
  it('reads and writes wall-clock times', () => {
    expect(minutesOf('09:30')).toBe(570)
    expect(minutesOf('24:00')).toBe(1440)
    expect(minutesOf('24:30')).toBeNull()
    expect(minutesOf('9:30')).toBeNull()
    expect(textOf(570)).toBe('09:30')
  })

  it('makes weekday rules from the default form', async () => {
    const made = await rulesOf(defaultForm('Europe/Istanbul'), toUtc)
    expect(made).toEqual({
      rules: {
        v: 1,
        timeZone: 'Europe/Istanbul',
        slotMinutes: 30,
        noticeMinutes: 0,
        horizonDays: 30,
        weekly: [1, 2, 3, 4, 5].map((day) => ({ day, from: 540, to: 1020 })),
      },
    })
  })

  it('turns specific dates into UTC instants in the page zone, and back', async () => {
    const form = { ...defaultForm('Europe/Istanbul'), weekly: {}, dates: [{ date: '2026-12-24', from: '10:00', to: '24:00' }] }
    const made = await rulesOf(form, toUtc)
    if (!('rules' in made)) throw new Error('no rules')
    expect(made.rules.oneOff).toEqual([{ start: Date.parse('2026-12-24T07:00:00Z') / 1000, end: Date.parse('2026-12-24T21:00:00Z') / 1000 }])
    const back = await formOf(made.rules, toLocal)
    expect(back.dates).toEqual([{ date: '2026-12-24', from: '10:00', to: '24:00' }])
  })

  it('says what is wrong', async () => {
    const empty = { ...defaultForm('UTC'), weekly: {} }
    expect(await rulesOf(empty, toUtc)).toEqual({ problem: 'noHours' })
    const backwards = { ...defaultForm('UTC'), weekly: { 1: [{ from: '12:00', to: '09:00' }] } }
    expect(await rulesOf(backwards, toUtc)).toEqual({ problem: 'badSpan' })
    const short = { ...defaultForm('UTC'), slotMinutes: 60, weekly: { 1: [{ from: '09:00', to: '09:30' }] } }
    expect(await rulesOf(short, toUtc)).toEqual({ problem: 'shortSpan' })
  })
})
