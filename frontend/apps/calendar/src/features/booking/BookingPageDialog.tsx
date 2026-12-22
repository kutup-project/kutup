import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { bookingOfferedSlots, checkBookingRules, localToUtc, timeZones, utcToLocal } from '@kutup/crypto/calendar'
import { useCalendars } from '@kutup/calendar-core/api'
import {
  BookingPageRefused,
  bookingPagesKey,
  changeBookingPage,
  createBookingPageOn,
  type BookingPage,
} from '@kutup/calendar-core/bookings'
import { useRequiredSession } from '@kutup/session/store'
import { Alert } from '@kutup/ui/components/alert'
import { Button } from '@kutup/ui/components/button'
import { Checkbox } from '@kutup/ui/components/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@kutup/ui/components/dialog'
import { Input } from '@kutup/ui/components/input'
import { Label } from '@kutup/ui/components/label'
import { Textarea } from '@kutup/ui/components/textarea'
import { Choice } from '../Choice'
import { zoneOptions } from '../format'
import {
  defaultForm,
  formOf,
  HORIZON_CHOICES,
  NOTICE_CHOICES,
  rulesOf,
  SLOT_CHOICES,
  type AvailabilityForm,
  type FormProblem,
  type Span,
} from './availability'

// The booking page editor (docs/plans/calendar-booking-pages.md §7, slice
// 2): what visitors see (sealed under the link's secret), the calendar the
// bookings go to, and when it may be booked. Weekly hours are spans per
// weekday; specific dates add one-off spans. The rules are checked by the
// Rust core before they are sent, as the server checks them.

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
/** "00:00" as a span's end is midnight at its close. */
const endOf = (to: string) => (to === '00:00' ? '24:00' : to)

function weekdayName(day: number, locale: string): string {
  // 2026-12-21 is a Monday: day 1.
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 11, 20 + day)))
}

function SpanRow({ span, onChange, onRemove, label }: { span: Span; onChange: (span: Span) => void; onRemove: () => void; label: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-2">
      <Input type="time" step={300} value={span.from} onChange={(e) => onChange({ ...span, from: e.target.value })} aria-label={t('booking.editor.from', { day: label })} className="w-28" />
      <span aria-hidden>–</span>
      <Input
        type="time"
        step={300}
        value={span.to === '24:00' ? '00:00' : span.to}
        onChange={(e) => onChange({ ...span, to: endOf(e.target.value) })}
        aria-label={t('booking.editor.to', { day: label })}
        className="w-28"
      />
      <Button type="button" variant="ghost" size="icon" onClick={onRemove} aria-label={t('booking.editor.removeSpan', { day: label })}>
        <X />
      </Button>
    </div>
  )
}

export function BookingPageDialog({ page, open, onOpenChange }: { page?: BookingPage; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useTranslation()
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  const calendars = useCalendars()
  const own = useMemo(() => (calendars.data?.calendars ?? []).filter((c) => c.owned && !c.feed), [calendars.data])
  const zones = useQuery({ queryKey: ['calendar', 'zones'], queryFn: timeZones, staleTime: Infinity, enabled: open })

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [location, setLocation] = useState('')
  const [calendarId, setCalendarId] = useState('')
  const [conflicts, setConflicts] = useState<string[]>([])
  const [form, setForm] = useState<AvailabilityForm>(() => defaultForm(browserZone()))
  const [problem, setProblem] = useState<FormProblem | 'rules' | null>(null)
  const [made, setMade] = useState<BookingPage | null>(null)

  useEffect(() => {
    if (!open) return
    setMade(null)
    setProblem(null)
    if (page) {
      setTitle(page.text.title)
      setDescription(page.text.description)
      setLocation(page.text.location)
      setCalendarId(page.calendarId)
      setConflicts(page.conflictCalendarIds)
      void formOf(page.rules, utcToLocal).then(setForm)
    } else {
      setTitle('')
      setDescription('')
      setLocation('')
      setCalendarId(own[0]?.id ?? '')
      setConflicts([])
      setForm(defaultForm(browserZone()))
    }
    // Reset when opened, not when the calendars refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, page])

  // How many times the hours offer in the next week, before busy times.
  const preview = useQuery({
    queryKey: ['calendar', 'booking-preview', form],
    enabled: open,
    queryFn: async () => {
      const made = await rulesOf(form, localToUtc)
      if (!('rules' in made)) return null
      const now = Math.floor(Date.now() / 1000)
      return (await bookingOfferedSlots(made.rules, now, now + 7 * 86_400, now)).length
    },
  })

  const save = useMutation({
    mutationFn: async () => {
      const made = await rulesOf(form, localToUtc)
      if (!('rules' in made)) {
        setProblem(made.problem)
        return null
      }
      try {
        await checkBookingRules(made.rules)
      } catch {
        setProblem('rules')
        return null
      }
      const text = { title: title.trim(), description: description.trim(), location: location.trim() }
      const conflictCalendarIds = conflicts.filter((id) => id !== calendarId)
      return page
        ? changeBookingPage(session, page, { text, rules: made.rules, conflictCalendarIds })
        : createBookingPageOn(session, { calendarId, text, rules: made.rules, conflictCalendarIds })
    },
    onSuccess: (saved) => {
      if (!saved) return
      void queryClient.invalidateQueries({ queryKey: bookingPagesKey })
      if (page) {
        onOpenChange(false)
        toast.success(t('booking.editor.saved'))
      } else {
        setMade(saved)
      }
    },
  })

  const refusal = save.error instanceof BookingPageRefused ? save.error : null
  const setSpans = (day: number, spans: Span[]) => setForm((f) => ({ ...f, weekly: { ...f.weekly, [day]: spans } }))
  const minutes = (value: number) =>
    value === 0 ? t('booking.editor.noNotice') : value % 1440 === 0 ? t('booking.editor.days', { count: value / 1440 }) : t('booking.editor.hours', { count: value / 60 })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" data-testid="booking-editor">
        <DialogHeader>
          <DialogTitle>{made ? t('booking.editor.madeTitle') : page ? t('booking.editor.editTitle') : t('booking.editor.newTitle')}</DialogTitle>
        </DialogHeader>
        {made ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t('booking.editor.madeText')}</p>
            <div className="flex gap-2">
              <Input readOnly value={made.url} aria-label={t('booking.link')} data-testid="booking-made-link" />
              <Button
                type="button"
                variant="outline"
                onClick={() => void navigator.clipboard.writeText(made.url).then(() => toast.success(t('booking.copied')))}
              >
                <Copy />
                {t('booking.copy')}
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t('booking.editor.done')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault()
              setProblem(null)
              save.mutate()
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="booking-title">{t('booking.editor.title')}</Label>
              <Input id="booking-title" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} required data-testid="booking-title" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="booking-description">{t('booking.editor.description')}</Label>
              <Textarea id="booking-description" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} rows={3} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="booking-location">{t('booking.editor.location')}</Label>
              <Input id="booking-location" value={location} maxLength={1000} onChange={(e) => setLocation(e.target.value)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="booking-calendar">{t('booking.editor.calendar')}</Label>
                <Choice
                  id="booking-calendar"
                  value={calendarId}
                  disabled={Boolean(page)}
                  options={own.map((c) => ({ value: c.id, label: c.name }))}
                  onChange={setCalendarId}
                  testId="booking-calendar"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="booking-length">{t('booking.editor.length')}</Label>
                <Choice
                  id="booking-length"
                  value={String(form.slotMinutes)}
                  options={SLOT_CHOICES.map((m) => ({ value: String(m), label: t('booking.editor.minutes', { count: m }) }))}
                  onChange={(v) => setForm((f) => ({ ...f, slotMinutes: Number(v) }))}
                  testId="booking-length"
                />
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('booking.editor.weekly')}</legend>
              {[1, 2, 3, 4, 5, 6, 7].map((day) => {
                const name = weekdayName(day, i18n.language)
                const spans = form.weekly[day] ?? []
                return (
                  <div key={day} className="flex flex-wrap items-start gap-3 border-b py-2 last:border-b-0" data-testid={`booking-day-${day}`}>
                    <div className="flex w-36 items-center gap-2 pt-2">
                      <Checkbox
                        id={`booking-day-${day}`}
                        checked={spans.length > 0}
                        onCheckedChange={(on) => setSpans(day, on === true ? [{ from: '09:00', to: '17:00' }] : [])}
                      />
                      <Label htmlFor={`booking-day-${day}`}>{name}</Label>
                    </div>
                    <div className="flex-1 space-y-2">
                      {spans.length === 0 ? <p className="pt-2 text-sm text-muted-foreground">{t('booking.editor.closed')}</p> : null}
                      {spans.map((span, i) => (
                        <SpanRow
                          key={i}
                          span={span}
                          label={name}
                          onChange={(next) => setSpans(day, spans.map((s, j) => (j === i ? next : s)))}
                          onRemove={() => setSpans(day, spans.filter((_, j) => j !== i))}
                        />
                      ))}
                    </div>
                    {spans.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => setSpans(day, [...spans, { from: '13:00', to: '17:00' }])}
                        aria-label={t('booking.editor.addSpan', { day: name })}
                      >
                        <Plus />
                      </Button>
                    ) : null}
                  </div>
                )
              })}
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('booking.editor.dates')}</legend>
              <p className="text-xs text-muted-foreground">{t('booking.editor.datesHint')}</p>
              {form.dates.map((span, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Input
                    type="date"
                    value={span.date}
                    className="w-40"
                    aria-label={t('booking.editor.date')}
                    onChange={(e) => setForm((f) => ({ ...f, dates: f.dates.map((d, j) => (j === i ? { ...d, date: e.target.value } : d)) }))}
                  />
                  <SpanRow
                    span={span}
                    label={span.date}
                    onChange={(next) => setForm((f) => ({ ...f, dates: f.dates.map((d, j) => (j === i ? { ...d, ...next } : d)) }))}
                    onRemove={() => setForm((f) => ({ ...f, dates: f.dates.filter((_, j) => j !== i) }))}
                  />
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setForm((f) => ({ ...f, dates: [...f.dates, { date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), from: '09:00', to: '12:00' }] }))
                }
              >
                <Plus />
                {t('booking.editor.addDate')}
              </Button>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="booking-zone">{t('booking.editor.zone')}</Label>
                <Choice id="booking-zone" value={form.timeZone} options={zoneOptions(zones.data, form.timeZone)} onChange={(v) => setForm((f) => ({ ...f, timeZone: v }))} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="booking-notice">{t('booking.editor.notice')}</Label>
                <Choice
                  id="booking-notice"
                  value={String(form.noticeMinutes)}
                  options={NOTICE_CHOICES.map((m) => ({ value: String(m), label: minutes(m) }))}
                  onChange={(v) => setForm((f) => ({ ...f, noticeMinutes: Number(v) }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="booking-horizon">{t('booking.editor.horizon')}</Label>
                <Choice
                  id="booking-horizon"
                  value={String(form.horizonDays)}
                  options={HORIZON_CHOICES.map((d) => ({ value: String(d), label: t('booking.editor.days', { count: d }) }))}
                  onChange={(v) => setForm((f) => ({ ...f, horizonDays: Number(v) }))}
                />
              </div>
            </div>

            {own.length > 1 ? (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t('booking.editor.conflicts')}</legend>
                <p className="text-xs text-muted-foreground">{t('booking.editor.conflictsHint')}</p>
                {own
                  .filter((c) => c.id !== calendarId)
                  .map((c) => (
                    <div key={c.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`booking-conflict-${c.id}`}
                        checked={conflicts.includes(c.id)}
                        onCheckedChange={(on) => setConflicts((now) => (on === true ? [...now, c.id] : now.filter((id) => id !== c.id)))}
                      />
                      <Label htmlFor={`booking-conflict-${c.id}`}>{c.name}</Label>
                    </div>
                  ))}
              </fieldset>
            ) : null}

            <p className="text-sm text-muted-foreground" data-testid="booking-preview">
              {preview.data === null || preview.data === undefined ? '' : t('booking.editor.preview', { count: preview.data })}
            </p>
            {problem ? <Alert variant="error">{t(`booking.editor.problem.${problem}`)}</Alert> : null}
            {refusal ? <Alert variant="error">{t(`booking.refused.${refusal.code}`, { max: refusal.max, defaultValue: t('booking.editor.failed') })}</Alert> : null}
            {save.error && !refusal ? <Alert variant="error">{t('booking.editor.failed')}</Alert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={save.isPending} disabled={!title.trim() || !calendarId} data-testid="booking-save">
                {page ? t('booking.editor.save') : t('booking.editor.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
