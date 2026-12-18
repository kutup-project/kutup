import { openScopeRecord, scopeRecordId, sealScopeRecord, type CalendarEventColoursRecord } from '@kutup/crypto/scopeRecords'
import { accountHead, HeadBlockedError } from '@kutup/session/accountHead'
import type { Session } from '@kutup/session/store'

// The account's own colours for its calendars' events
// (docs/plans/calendar-event-colours.md): one record of the
// `calendarEventColours` scope per calendar, sealed under the master key and
// filed under the calendar id hashed with the account's object-id key, so the
// server sees neither events nor colours. Keyed by an event's UID: a series
// and its changed occurrences share one colour.

const SCOPE = 'calendarEventColours'
/** The most events one calendar's record colours (Rust checks it too). */
export const MAX_COLOURED_EVENTS = 2000

/** A calendar's colours: an event's UID to `#rrggbb`. */
export type EventColours = ReadonlyMap<string, string>

/** The colours record id of a calendar (its 16 UUID bytes, hashed under the object-id key). */
async function recordId(session: Session, calendarId: string): Promise<string> {
  const hex = calendarId.replace(/-/g, '')
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return scopeRecordId(session.roots.objectIdKey, SCOPE, bytes)
}

/**
 * Each calendar's colours, by calendar id, read with the verified head. A
 * record this device can't open, or the app blocked on another history,
 * counts as no colours: events show their calendar's.
 */
export async function loadEventColours(session: Session, calendarIds: readonly string[]): Promise<Map<string, EventColours>> {
  const out = new Map<string, EventColours>()
  let copy
  try {
    copy = await (await accountHead(session)).records(SCOPE)
  } catch (error) {
    if (error instanceof HeadBlockedError) return out
    throw error
  }
  for (const calendarId of calendarIds) {
    const id = await recordId(session, calendarId)
    const stored = copy.records.get(id)
    if (!stored) continue
    try {
      const opened = await openScopeRecord<CalendarEventColoursRecord>(session.masterKeys, session.envelopeBinding, SCOPE, id, stored.envelope)
      if (opened.revision === stored.revision) out.set(calendarId, new Map(Object.entries(opened.value.colours)))
    } catch {
      // Unreadable here: the calendar's colour.
    }
  }
  return out
}

/** `colours` with `uid` set to `colour`, or taken off (null). */
export function withEventColour(colours: Record<string, string>, uid: string, colour: string | null): Record<string, string> {
  const next = { ...colours }
  if (colour) next[uid] = colour
  else delete next[uid]
  return next
}

/**
 * Gives the event `uid` of a calendar a colour of this account's own, or
 * takes it off (null: the calendar's colour). A calendar left with none
 * loses its record. Over the limit, the oldest-named entries go first
 * (Rust refuses more than {@link MAX_COLOURED_EVENTS}).
 */
export async function setEventColour(session: Session, calendarId: string, uid: string, colour: string | null): Promise<void> {
  const id = await recordId(session, calendarId)
  await (await accountHead(session)).recordsWrite(SCOPE, async (copy) => {
    const stored = copy.records.get(id)
    let current: CalendarEventColoursRecord = { colours: {} }
    if (stored) {
      const opened = await openScopeRecord<CalendarEventColoursRecord>(session.masterKeys, session.envelopeBinding, SCOPE, id, stored.envelope)
      current = opened.value
    }
    const { colours, ...rest } = current
    let next = withEventColour(colours, uid, colour)
    const uids = Object.keys(next)
    if (uids.length > MAX_COLOURED_EVENTS) {
      const keep = new Set(uids.filter((u) => u !== uid).slice(uids.length - MAX_COLOURED_EVENTS))
      keep.add(uid)
      next = Object.fromEntries(Object.entries(next).filter(([u]) => keep.has(u)))
    }
    if (Object.keys(next).length === 0) return stored ? { puts: [], deletes: [id], done: undefined } : null
    const revision = (stored?.revision ?? 0) + 1
    const envelope = await sealScopeRecord(session.masterKeys, session.envelopeBinding, SCOPE, id, revision, { ...rest, colours: next })
    return { puts: [{ id, revision, envelope }], deletes: [], done: undefined }
  })
}

/** Drops a calendar's colours record (the calendar deleted, or left). */
export async function forgetEventColours(session: Session, calendarId: string): Promise<void> {
  const id = await recordId(session, calendarId)
  await (await accountHead(session)).recordsWrite(SCOPE, (copy) =>
    Promise.resolve(copy.records.has(id) ? { puts: [], deletes: [id], done: undefined } : null),
  )
}

/** The query key of the account's event colours. */
export const eventColoursKey = ['calendar', 'event-colours'] as const
