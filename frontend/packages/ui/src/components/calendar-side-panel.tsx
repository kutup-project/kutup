import { CalendarDays } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './button'

// The Calendar side panel (docs/plans/calendar-side-panel.md), as Proton's
// drawer: the Calendar app itself in a frame beside Mail or Drive, using
// Calendar's own session. Two messages cross, each checked for the frame's
// window and Calendar's origin: the panel asks for a session fork when it has
// none (the parent mints one, for Calendar only, with the panel's state), and
// asks to be closed. Nothing else: the panel reads and writes through its own
// session.

/** The panel's messages (`@kutup/session/fork` `PANEL_FORK_MESSAGE` is the first). */
const FORK = 'kutup-panel-fork'
const CLOSE = 'kutup-panel-close'
/** A fork state as `requestFork` makes them. */
const STATE = /^[A-Za-z0-9_-]{1,100}$/

/** Whether the panel is open, remembered per app in this browser. */
export function useCalendarPanel(app: 'mail' | 'drive'): [boolean, (open: boolean) => void] {
  const key = `kutup.${app}.calendarPanel`
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  return [
    open,
    (next) => {
      setOpen(next)
      try {
        localStorage.setItem(key, next ? '1' : '0')
      } catch {
        // Not kept (private window): it holds for this page.
      }
    },
  ]
}

/** The header button that opens and closes the panel. */
export function CalendarPanelToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation()
  return (
    <Button
      variant="ghost"
      size="icon"
      className="hidden md:inline-flex"
      aria-label={open ? t('calendarPanel.close') : t('calendarPanel.open')}
      aria-pressed={open}
      onClick={onToggle}
      data-testid="calendar-panel-toggle"
    >
      <CalendarDays />
    </Button>
  )
}

/**
 * The panel's frame. `calendarUrl`: Calendar's home (`appUrl('calendar')`);
 * `parent`: this app, named in the frame's URL so the panel knows where to
 * post; `mintFork`: a fork for Calendar with the panel's state, as a URL on
 * Calendar's origin (`produceFork('calendar', state)`).
 */
export function CalendarSidePanel({
  calendarUrl,
  parent,
  mintFork,
  onClose,
}: {
  calendarUrl: string
  parent: 'mail' | 'drive'
  mintFork: (state: string) => Promise<string>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const frame = useRef<HTMLIFrameElement>(null)
  const origin = new URL(calendarUrl).origin
  const [src] = useState(() => {
    const url = new URL(calendarUrl)
    url.searchParams.set('panel', parent)
    return url.href
  })
  const [failed, setFailed] = useState(false)
  // The latest callbacks, without listening again.
  const latest = useRef({ mintFork, onClose })
  latest.current = { mintFork, onClose }

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return
      const data = event.data as { type?: unknown; app?: unknown; state?: unknown } | null
      if (data?.type === CLOSE) {
        latest.current.onClose()
        return
      }
      if (data?.type !== FORK || data.app !== 'calendar' || typeof data.state !== 'string' || !STATE.test(data.state)) return
      latest.current
        .mintFork(data.state)
        .then((url) => {
          // Only ever into Calendar's own origin.
          if (new URL(url).origin !== origin || !frame.current) throw new Error('fork for another origin')
          frame.current.src = url
        })
        .catch(() => setFailed(true))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origin])

  if (failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground" data-testid="calendar-panel-failed">
        <p>{t('calendarPanel.failed')}</p>
        <Button variant="outline" onClick={() => window.open(calendarUrl, '_blank', 'noopener')}>
          {t('calendarPanel.openCalendar')}
        </Button>
      </div>
    )
  }
  return (
    <iframe
      ref={frame}
      src={src}
      title={t('calendarPanel.title')}
      className="h-full w-full border-0"
      allow="clipboard-write"
      data-testid="calendar-panel-frame"
    />
  )
}
