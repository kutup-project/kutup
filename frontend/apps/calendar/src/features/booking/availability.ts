import type { BookingRules } from '@kutup/crypto/calendar'

// The booking page editor's form and the rules it makes
// (docs/plans/calendar-booking-pages.md §4): weekly hours as wall-clock
// "HH:MM" spans per ISO weekday, specific dates as a day and a span, in the
// page's time zone. The Rust core checks the rules again (`checkBookingRules`)
// before they are sent, as the server does.

/** One span of a day, wall-clock "HH:MM" ("24:00" ends at midnight). */
export interface Span {
  from: string
  to: string
}

/** A specific date ("YYYY-MM-DD") and its span. */
export interface DateSpan extends Span {
  date: string
}

export interface AvailabilityForm {
  timeZone: string
  slotMinutes: number
  noticeMinutes: number
  horizonDays: number
  /** ISO weekday (1 = Monday … 7 = Sunday) → its spans; a day without spans is closed. */
  weekly: Record<number, Span[]>
  dates: DateSpan[]
}

export const SLOT_CHOICES = [15, 30, 45, 60, 90, 120] as const
export const NOTICE_CHOICES = [0, 60, 4 * 60, 24 * 60, 2 * 24 * 60] as const
export const HORIZON_CHOICES = [14, 30, 60, 90] as const

/** Weekdays 09:00–17:00, half-hour slots, no notice, 30 days ahead (Proton's defaults). */
export function defaultForm(timeZone: string): AvailabilityForm {
  const weekly: Record<number, Span[]> = {}
  for (let day = 1; day <= 7; day++) weekly[day] = day <= 5 ? [{ from: '09:00', to: '17:00' }] : []
  return { timeZone, slotMinutes: 30, noticeMinutes: 0, horizonDays: 30, weekly, dates: [] }
}

/** "HH:MM" → minutes after midnight, or null when it isn't one ("24:00" is 1440). */
export function minutesOf(text: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(text)
  if (!match) return null
  const [hours, minutes] = [Number(match[1]), Number(match[2])]
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes > 0)) return null
  return hours * 60 + minutes
}

export function textOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** Why the form makes no rules (a key under `booking.editor.problem`), or null. */
export type FormProblem = 'noHours' | 'badSpan' | 'shortSpan'

/**
 * The rules the form makes. `localToUtc` turns a wall-clock time in the
 * page's zone ("YYYY-MM-DDTHH:MM:SS") into a UTC instant (the calendar's
 * own conversion, through WASM).
 */
export async function rulesOf(
  form: AvailabilityForm,
  localToUtc: (local: string, zone: string) => Promise<string>,
): Promise<{ rules: BookingRules } | { problem: FormProblem }> {
  const weekly: NonNullable<BookingRules['weekly']> = []
  for (let day = 1; day <= 7; day++) {
    for (const span of form.weekly[day] ?? []) {
      const [from, to] = [minutesOf(span.from), minutesOf(span.to)]
      if (from === null || to === null || to <= from) return { problem: 'badSpan' }
      if (to - from < form.slotMinutes) return { problem: 'shortSpan' }
      weekly.push({ day, from, to })
    }
  }
  const oneOff: NonNullable<BookingRules['oneOff']> = []
  for (const span of form.dates) {
    const [from, to] = [minutesOf(span.from), minutesOf(span.to)]
    if (!/^\d{4}-\d{2}-\d{2}$/.test(span.date) || from === null || to === null || to <= from) return { problem: 'badSpan' }
    if (to - from < form.slotMinutes) return { problem: 'shortSpan' }
    const at = async (minutes: number) => {
      // 24:00 is the next day's midnight.
      const day = minutes === 1440 ? nextDay(span.date) : span.date
      const utc = await localToUtc(`${day}T${textOf(minutes === 1440 ? 0 : minutes)}:00`, form.timeZone)
      return Math.floor(Date.parse(utc) / 1000)
    }
    oneOff.push({ start: await at(from), end: await at(to) })
  }
  if (weekly.length === 0 && oneOff.length === 0) return { problem: 'noHours' }
  return {
    rules: {
      v: 1,
      timeZone: form.timeZone,
      slotMinutes: form.slotMinutes,
      noticeMinutes: form.noticeMinutes,
      horizonDays: form.horizonDays,
      ...(weekly.length ? { weekly } : {}),
      ...(oneOff.length ? { oneOff } : {}),
    },
  }
}

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

/**
 * The form a page's rules came from (to edit it). `utcToLocal` turns a UTC
 * instant into wall-clock "YYYY-MM-DDTHH:MM:SS" in the zone.
 */
export async function formOf(
  rules: BookingRules,
  utcToLocal: (utc: string, zone: string) => Promise<string>,
): Promise<AvailabilityForm> {
  const weekly: Record<number, Span[]> = {}
  for (let day = 1; day <= 7; day++) weekly[day] = []
  for (const range of rules.weekly ?? []) weekly[range.day]?.push({ from: textOf(range.from), to: textOf(range.to) })
  const dates: DateSpan[] = []
  for (const range of rules.oneOff ?? []) {
    const start = await utcToLocal(new Date(range.start * 1000).toISOString(), rules.timeZone)
    const end = await utcToLocal(new Date(range.end * 1000).toISOString(), rules.timeZone)
    const date = start.slice(0, 10)
    const to = end.slice(0, 10) === date ? end.slice(11, 16) : '24:00'
    dates.push({ date, from: start.slice(11, 16), to })
  }
  return {
    timeZone: rules.timeZone,
    slotMinutes: rules.slotMinutes,
    noticeMinutes: rules.noticeMinutes,
    horizonDays: rules.horizonDays,
    weekly,
    dates,
  }
}
