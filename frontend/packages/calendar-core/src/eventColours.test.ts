import { describe, expect, it } from 'vitest'
import { withEventColour } from './eventColours'

// Your own event colours (docs/plans/calendar-event-colours.md): set and
// taken off by UID, the rest kept.

describe('an event colour in the record', () => {
  it('is set, replaced and taken off by UID', () => {
    let colours = withEventColour({}, 'a', '#1da583')
    colours = withEventColour(colours, 'b', '#ec3e7c')
    expect(colours).toEqual({ a: '#1da583', b: '#ec3e7c' })
    expect(withEventColour(colours, 'a', '#8080ff')).toEqual({ a: '#8080ff', b: '#ec3e7c' })
    expect(withEventColour(colours, 'a', null)).toEqual({ b: '#ec3e7c' })
    expect(withEventColour({}, 'gone', null)).toEqual({})
  })
})
