import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Copy, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { bookingPagesKey, changeBookingPage, deleteBookingPage, loadBookingPages, type BookingPage } from '@kutup/calendar-core/bookings'
import { useRequiredSession } from '@kutup/session/store'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@kutup/ui/components/dropdown-menu'
import { BookingPageDialog } from './BookingPageDialog'

// The sidebar's booking pages (docs/plans/calendar-booking-pages.md §7,
// slice 2): each page with its waiting bookings, copy its link, edit,
// pause, delete; and a new one. Shown once the account owns a calendar.

function PageRow({ page, onEdit, onDelete }: { page: BookingPage; onEdit: () => void; onDelete: () => void }) {
  const { t } = useTranslation()
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  const pause = useMutation({
    mutationFn: (paused: boolean) => changeBookingPage(session, page, { paused }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: bookingPagesKey }),
    onError: () => toast.error(t('booking.editor.failed')),
  })
  return (
    <li className="group flex items-center gap-2 rounded-md px-3 py-1.5 text-sm hover:bg-chrome-accent/60" data-testid="booking-page-row">
      <CalendarClock className="size-4 shrink-0 text-chrome-muted" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{page.text.title}</span>
      {page.blockedReason ? <span className="text-xs text-destructive" title={t('booking.blockedHint')}>{t('booking.blocked')}</span> : page.paused ? <span className="text-xs text-chrome-muted">{t('booking.paused')}</span> : null}
      {page.openRequests > 0 ? (
        <span className="rounded-full bg-chrome-accent px-1.5 text-xs" aria-label={t('booking.waiting', { count: page.openRequests })}>
          {page.openRequests}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          className="text-chrome-muted opacity-0 hover:text-chrome-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
          aria-label={t('booking.actions', { name: page.text.title })}
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(page.url).then(() => toast.success(t('booking.copied')))}>
            <Copy />
            {t('booking.copy')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil />
            {t('booking.edit')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => pause.mutate(!page.paused)}>
            {page.paused ? <Play /> : <Pause />}
            {page.paused ? t('booking.resume') : t('booking.pause')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onDelete} className="text-destructive">
            <Trash2 />
            {t('booking.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

export function BookingPagesNav({ canMake }: { canMake: boolean }) {
  const { t } = useTranslation()
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  const pages = useQuery({ queryKey: bookingPagesKey, queryFn: () => loadBookingPages(session), staleTime: 30_000 })
  const [editing, setEditing] = useState<BookingPage | 'new' | null>(null)
  const [deleting, setDeleting] = useState<BookingPage | null>(null)
  const remove = useMutation({
    mutationFn: (page: BookingPage) => deleteBookingPage(page.id),
    onSuccess: () => {
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: bookingPagesKey })
    },
  })
  if (!canMake && !pages.data?.length) return null
  return (
    <>
      <li className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wider text-chrome-muted">{t('booking.title')}</li>
      {(pages.data ?? []).map((page) => (
        <PageRow key={page.id} page={page} onEdit={() => setEditing(page)} onDelete={() => setDeleting(page)} />
      ))}
      {canMake ? (
        <li>
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-chrome-muted hover:bg-chrome-accent/60 hover:text-chrome-foreground"
            data-testid="booking-new"
          >
            <Plus className="size-4" aria-hidden />
            {t('booking.new')}
          </button>
        </li>
      ) : null}
      <BookingPageDialog page={editing === 'new' || editing === null ? undefined : editing} open={editing !== null} onOpenChange={(open) => !open && setEditing(null)} />
      <ConfirmDestructive
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('booking.deleteTitle', { name: deleting?.text.title ?? '' })}
        description={t('booking.deleteText')}
        submit={t('booking.delete')}
        pending={remove.isPending}
        error={remove.error}
        errorFallback={t('booking.deleteFailed')}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </>
  )
}
