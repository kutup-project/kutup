import { useMutation, useQuery } from '@tanstack/react-query'
import { CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, Clock, Lock, MapPin } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import type { BookingSlot } from '@kutup/crypto/calendar'
import { Alert } from '@kutup/ui/components/alert'
import { Button } from '@kutup/ui/components/button'
import { Input } from '@kutup/ui/components/input'
import { Label } from '@kutup/ui/components/label'
import { LoadingPanel } from '@kutup/ui/components/states'
import { Textarea } from '@kutup/ui/components/textarea'
import { LinkBlocked } from '../public/publicClient'
import { BookingNotFound, BookingRefused, loadFreeSlots, openPublicBooking, requestBooking } from './bookingClient'

// A booking page as a visitor opens it, without an account
// (docs/plans/calendar-booking-pages.md §7, slice 3): the page's text
// opened from the link's secret, the free times of a week shown in the
// visitor's own time zone, and a request (name, email, a note) sealed to the
// page's owner. The owner's Kutup makes the event and sends the invitation.

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const DAY = 86_400

/** The visitor's local day of a Unix second, as "YYYY-MM-DD". */
function dayOf(seconds: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(seconds * 1000))
}

export function BookingPublicPage() {
  const { t, i18n } = useTranslation()
  const { pageId = '' } = useParams()
  // Read once: the fragment is the key, and never goes to the server.
  const [secret] = useState(() => decodeURIComponent(window.location.hash.replace(/^#/, '')))
  const [week, setWeek] = useState(0)
  const [chosen, setChosen] = useState<BookingSlot | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [done, setDone] = useState<BookingSlot | null>(null)

  const page = useQuery({ queryKey: ['booking-page', pageId], queryFn: () => openPublicBooking(pageId, secret), retry: false, staleTime: Infinity })
  const weeks = Math.max(1, Math.ceil((page.data?.horizonDays ?? 7) / 7))
  const window_ = useMemo(() => {
    const now = Math.floor(Date.now() / 1000)
    return { from: now + week * 7 * DAY, to: now + (week + 1) * 7 * DAY }
  }, [week])
  const slots = useQuery({
    queryKey: ['booking-slots', pageId, window_.from],
    enabled: !!page.data && !page.data.paused,
    queryFn: () => loadFreeSlots(pageId, secret, window_.from, window_.to),
  })

  const ask = useMutation({
    mutationFn: (slot: BookingSlot) => requestBooking(pageId, secret, page.data!, slot, { name: name.trim(), email: email.trim(), note: note.trim(), timeZone: ZONE }),
    onSuccess: (_, slot) => setDone(slot),
    onError: (error) => {
      // Someone else took it meanwhile: show what is still free.
      if (error instanceof BookingRefused && error.code === 'slotTaken') {
        setChosen(null)
        void slots.refetch()
      }
    },
  })

  const time = (seconds: number) => new Intl.DateTimeFormat(i18n.language, { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }).format(new Date(seconds * 1000))
  const longDay = (seconds: number) =>
    new Intl.DateTimeFormat(i18n.language, { timeZone: ZONE, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(seconds * 1000))

  if (page.error instanceof LinkBlocked) {
    const key = page.error.legal ? 'blockedLegal' : 'blocked'
    return (
      <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 p-6">
        <Alert variant="error" title={t(`publicLink.errors.${key}.title`)}>
          {t(`publicLink.errors.${key}.body`)}
        </Alert>
      </main>
    )
  }
  if (page.error) {
    return (
      <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 p-6">
        <Alert variant="error" title={t('booking.public.gone.title')}>
          {page.error instanceof BookingNotFound ? t('booking.public.gone.body') : t('booking.public.unreadable')}
        </Alert>
      </main>
    )
  }
  if (!page.data) return <LoadingPanel label={t('booking.public.opening')} />
  const { text, slotMinutes, paused } = page.data

  const byDay = new Map<string, BookingSlot[]>()
  for (const slot of slots.data ?? []) {
    const day = dayOf(slot.start)
    byDay.set(day, [...(byDay.get(day) ?? []), slot])
  }
  const refusal = ask.error instanceof BookingRefused ? ask.error.code : ask.error ? 'failed' : null

  return (
    <main className="mx-auto max-w-2xl space-y-5 p-4 sm:p-6" data-testid="booking-public">
      <header className="space-y-2">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <CalendarClock className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{text.title}</span>
        </h1>
        {text.description ? <p className="whitespace-pre-wrap text-sm text-muted-foreground">{text.description}</p> : null}
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Clock className="size-4" aria-hidden />
            {t('booking.editor.minutes', { count: slotMinutes })}
          </span>
          {text.location ? (
            <span className="flex items-center gap-1.5">
              <MapPin className="size-4" aria-hidden />
              {text.location}
            </span>
          ) : null}
        </p>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden />
          {t('booking.public.private')}
        </p>
      </header>

      {done ? (
        <Alert title={t('booking.public.requested.title')} data-testid="booking-requested">
          <span className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t('booking.public.requested.body', { day: longDay(done.start), time: time(done.start), email: email.trim() })}
          </span>
        </Alert>
      ) : paused ? (
        <Alert>{t('booking.public.paused')}</Alert>
      ) : chosen ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            ask.mutate(chosen)
          }}
        >
          <p className="font-medium" data-testid="booking-chosen">
            {t('booking.public.chosen', { day: longDay(chosen.start), from: time(chosen.start), to: time(chosen.end) })}
          </p>
          <div className="space-y-2">
            <Label htmlFor="booking-name">{t('booking.public.name')}</Label>
            <Input id="booking-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="booking-email">{t('booking.public.email')}</Label>
            <Input id="booking-email" type="email" value={email} maxLength={320} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="booking-note">{t('booking.public.note')}</Label>
            <Textarea id="booking-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} rows={3} />
          </div>
          {refusal ? <Alert variant="error">{t(`booking.public.refused.${refusal}`, { defaultValue: t('booking.public.refused.failed') })}</Alert> : null}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setChosen(null)}>
              {t('booking.public.back')}
            </Button>
            <Button type="submit" loading={ask.isPending} disabled={!name.trim() || !email.trim()} data-testid="booking-request">
              {t('booking.public.request')}
            </Button>
          </div>
        </form>
      ) : (
        <section className="space-y-3" aria-label={t('booking.public.times')}>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{t('booking.public.zone', { zone: ZONE.replaceAll('_', ' ') })}</p>
            <div className="flex gap-1">
              <Button variant="outline" size="icon" aria-label={t('booking.public.previous')} disabled={week === 0} onClick={() => setWeek(week - 1)}>
                <ChevronLeft />
              </Button>
              <Button variant="outline" size="icon" aria-label={t('booking.public.next')} disabled={week + 1 >= weeks} onClick={() => setWeek(week + 1)}>
                <ChevronRight />
              </Button>
            </div>
          </div>
          {refusal === 'slotTaken' ? <Alert variant="error">{t('booking.public.refused.slotTaken')}</Alert> : null}
          {slots.isPending ? <LoadingPanel label={t('booking.public.loading')} /> : null}
          {slots.isError ? <Alert variant="error">{t('booking.public.unreadable')}</Alert> : null}
          {slots.data && byDay.size === 0 ? <p className="text-sm text-muted-foreground">{t('booking.public.none')}</p> : null}
          {[...byDay.entries()].map(([day, list]) => (
            <div key={day} className="space-y-2" data-testid="booking-day">
              <h2 className="text-sm font-medium">{longDay(list[0].start)}</h2>
              <div className="flex flex-wrap gap-2">
                {list.map((slot) => (
                  <Button key={slot.start} type="button" variant="outline" size="sm" onClick={() => setChosen(slot)} data-testid="booking-slot">
                    {time(slot.start)}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </main>
  )
}
