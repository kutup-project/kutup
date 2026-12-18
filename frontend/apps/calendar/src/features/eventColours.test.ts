import { describe, expect, it } from 'vitest'
import { colourOf } from './eventColours'

// The colour an event shows: yours (by its UID, in its calendar's record),
// else its calendar's.

describe('the colour an event shows', () => {
  const event = (calendarId: string, uid: string) => ({ calendarId, fields: { uid } }) as never
  const colours = new Map([['cal-1', new Map([['uid-1', '#ec3e7c']])]])

  it('is yours where you chose one, else the calendar’s', () => {
    expect(colourOf(event('cal-1', 'uid-1'), colours, '#8080ff')).toBe('#ec3e7c')
    expect(colourOf(event('cal-1', 'uid-2'), colours, '#8080ff')).toBe('#8080ff')
    expect(colourOf(event('cal-2', 'uid-1'), colours, '#1da583')).toBe('#1da583')
    expect(colourOf(event('cal-1', 'uid-1'), undefined, '#1da583')).toBe('#1da583')
  })
})
