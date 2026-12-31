import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useCalendars } from '@kutup/calendar-core/api'
import { bookingPagesKey, completeBookings } from '@kutup/calendar-core/bookings'
import { loadInviteSettings, saveInvitedEvent, sendLanguage } from '@kutup/calendar-core/invitations'
import { useMailAccount, usePinnedKeys } from '@kutup/mail-core/api'
import { useRequiredSession } from '@kutup/session/store'
import { passes } from './passes'

// While Calendar is open, this account's Kutup turns booking requests into
// events (docs/plans/calendar-booking-pages.md §5): at start, every minute
// and when the tab comes back, one pass at a time (one that left something
// tries again shortly). The visitor is invited through Mail, as any
// participant is.

const EVERY_MS = 60_000

export function useBookingCompleter() {
  const { t, i18n } = useTranslation()
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  const account = useMailAccount()
  const pinned = usePinnedKeys()
  const calendars = useCalendars()
  // The latest of each, read by the pass without restarting the timer.
  const latest = useRef({ account: account.data, pinned, calendars: calendars.data?.calendars, lng: i18n.language })
  latest.current = { account: account.data, pinned, calendars: calendars.data?.calendars, lng: i18n.language }
  // The pinned keys too: an invitation must not go without the key pinned for its address.
  const ready = !!account.data && !!calendars.data && !!pinned

  useEffect(() => {
    if (!ready) return
    const runner = passes(async () => {
      const { account, pinned, calendars, lng } = latest.current
      if (!account || !calendars || !pinned) return false
      const own = calendars.filter((c) => c.owned)
      const settings = await loadInviteSettings().catch(() => undefined)
      const outcomes = await completeBookings(session, account.serverDomain, new Set(own.map((c) => c.id)), async ({ calendarId, fields, attendees, newId }) => {
        const calendar = own.find((c) => c.id === calendarId)!
        const save = (who: typeof attendees) =>
          saveInvitedEvent({ session, account, pinned, calendar, fields, attendees: who, newId, lng: sendLanguage(settings, lng) })
        try {
          const saved = await save(attendees)
          return { unsent: saved.failures.length > 0 }
        } catch (error) {
          // The visitor gave one of this account's own addresses: the
          // event alone, with no one to invite.
          if (error instanceof Error && error.message === 'self invitation not allowed') {
            await save([])
            return { unsent: false }
          }
          throw error
        }
      })
      if (!outcomes.length) return true
      for (const outcome of outcomes) {
        if (outcome.kind === 'made') {
          if (outcome.unsent) toast.error(t('booking.completer.unsent', { email: outcome.email }))
          else toast.success(t('booking.completer.made', { email: outcome.email }))
        }
      }
      await queryClient.invalidateQueries({ queryKey: ['calendar'] })
      await queryClient.invalidateQueries({ queryKey: bookingPagesKey })
      return !outcomes.some((outcome) => outcome.kind === 'later')
    })
    runner.start()
    const timer = window.setInterval(runner.start, EVERY_MS)
    window.addEventListener('focus', runner.start)
    return () => {
      runner.stop()
      window.clearInterval(timer)
      window.removeEventListener('focus', runner.start)
    }
  }, [ready, session, queryClient, t])
}
