import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { CALENDAR_COLORS, type Calendar, type CalendarEvent } from '@kutup/calendar-core/api'
import { eventColoursKey, loadEventColours, setEventColour, type EventColours } from '@kutup/calendar-core/eventColours'
import { useRequiredSession } from '@kutup/session/store'
import { cn } from '@kutup/ui/lib/cn'

// Your own colour for an event (docs/plans/calendar-event-colours.md): in
// your encrypted records, set from the event's popover whether or not you
// may edit the event, shown instead of its calendar's.

/** Each calendar's event colours, read once for the shown calendars. */
export function useEventColours(calendars: readonly Calendar[] | undefined) {
  const session = useRequiredSession()
  const ids = (calendars ?? []).map((c) => c.id).sort()
  return useQuery({
    queryKey: [...eventColoursKey, ids.join(',')],
    enabled: ids.length > 0,
    queryFn: () => loadEventColours(session, ids),
  })
}

/** The colour an event shows: yours, else its calendar's. */
export function colourOf(event: Pick<CalendarEvent, 'calendarId' | 'fields'>, colours: ReadonlyMap<string, EventColours> | undefined, calendarColour: string): string {
  return colours?.get(event.calendarId)?.get(event.fields.uid) ?? calendarColour
}

/** The popover's colour choice: the calendar's own, or one of the palette. */
export function EventColourChoice({ event, calendar }: { event: CalendarEvent; calendar: Calendar }) {
  const { t } = useTranslation()
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  const colours = useEventColours([calendar])
  const mine = colours.data?.get(calendar.id)?.get(event.fields.uid) ?? null
  const choose = (colour: string | null) => {
    if (colour === mine) return
    void setEventColour(session, calendar.id, event.fields.uid, colour).then(
      () => queryClient.invalidateQueries({ queryKey: eventColoursKey }),
      () => toast.error(t('eventColour.failed')),
    )
  }
  const swatch = (colour: string | null, label: string) => {
    const shown = colour ?? calendar.color
    const selected = colour === mine
    return (
      <button
        key={colour ?? 'calendar'}
        type="button"
        aria-label={label}
        aria-pressed={selected}
        title={label}
        onClick={() => choose(colour)}
        disabled={colours.isPending}
        className={cn('grid size-6 place-items-center rounded-full text-white ring-offset-2 ring-offset-background', selected && 'ring-2 ring-ring', colour === null && 'border-2 border-dashed border-background')}
        style={{ background: shown }}
        data-testid={colour ? `event-colour-${colour.slice(1)}` : 'event-colour-calendar'}
      >
        {selected ? <Check className="size-3.5" aria-hidden /> : null}
      </button>
    )
  }
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('eventColour.label')} data-testid="event-colour">
      {swatch(null, t('eventColour.calendars'))}
      {CALENDAR_COLORS.filter((c) => c !== calendar.color).map((colour) => swatch(colour, t('eventColour.pick', { colour })))}
    </div>
  )
}
