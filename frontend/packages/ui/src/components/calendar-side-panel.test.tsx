import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CalendarSidePanel } from './calendar-side-panel'

const CALENDAR = 'https://calendar.kutup.test/'

function setup() {
  const mintFork = vi.fn((state: string) => Promise.resolve(`https://calendar.kutup.test/login#selector=s&sk=k&state=${state}`))
  const onClose = vi.fn()
  render(<CalendarSidePanel calendarUrl={CALENDAR} parent="mail" mintFork={mintFork} onClose={onClose} />)
  const frame = screen.getByTestId('calendar-panel-frame') as HTMLIFrameElement
  const post = (data: unknown, origin = 'https://calendar.kutup.test', source: MessageEventSource | null = frame.contentWindow) =>
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }))
  return { mintFork, onClose, frame, post }
}

describe('Calendar side panel', () => {
  it('frames Calendar naming its parent', () => {
    const { frame } = setup()
    expect(frame.getAttribute('src')).toBe('https://calendar.kutup.test/?panel=mail')
  })

  it('mints a fork only for its own frame, at Calendar’s origin, with a well-formed state', async () => {
    const { mintFork, frame, post } = setup()
    post({ type: 'kutup-panel-fork', app: 'calendar', state: 'abc' }, 'https://evil.test')
    post({ type: 'kutup-panel-fork', app: 'calendar', state: 'abc' }, 'https://calendar.kutup.test', window)
    post({ type: 'kutup-panel-fork', app: 'drive', state: 'abc' })
    post({ type: 'kutup-panel-fork', app: 'calendar', state: 'a b' })
    expect(mintFork).not.toHaveBeenCalled()
    post({ type: 'kutup-panel-fork', app: 'calendar', state: 'abc_123' })
    await waitFor(() => expect(frame.getAttribute('src') ?? frame.src).toContain('state=abc_123'))
    expect(mintFork).toHaveBeenCalledWith('abc_123')
  })

  it('never sends the frame to another origin', async () => {
    const mintFork = vi.fn(() => Promise.resolve('https://evil.test/login#selector=s'))
    render(<CalendarSidePanel calendarUrl={CALENDAR} parent="drive" mintFork={mintFork} onClose={() => {}} />)
    const frame = screen.getByTestId('calendar-panel-frame') as HTMLIFrameElement
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'kutup-panel-fork', app: 'calendar', state: 'abc' }, origin: 'https://calendar.kutup.test', source: frame.contentWindow }))
    await waitFor(() => expect(screen.getByTestId('calendar-panel-failed')).toBeTruthy())
  })

  it('closes when its own frame asks', () => {
    const { onClose, post } = setup()
    post({ type: 'kutup-panel-close' }, 'https://evil.test')
    expect(onClose).not.toHaveBeenCalled()
    post({ type: 'kutup-panel-close' })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
