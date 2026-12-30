import { deletePushSubscription, savePushSubscription } from '@kutup/calendar-core/api'
import { pushKey, pushPreference, pushSupported, subscribeBrowser, unsubscribeBrowser } from '@kutup/session/webPush'

// Kutup's closed-app reminders (Proton's Calendar has none): this browser's
// push subscription (`@kutup/session/webPush`), with Calendar's push turned
// on in the service worker by `push=calendar`. The worker's words, zone and
// language travel in its registration URL; it holds no keys.

export { pushKey, pushSupported }

const preference = pushPreference('kutup.calendar.push')
/** Whether this browser takes reminders while Calendar is closed (on unless turned off). */
export const pushWanted = preference.wanted
export const setPushWanted = preference.set
export const pushVersion = preference.version
export const onPushChange = preference.onChange
export const refreshPush = preference.refresh

/** What the worker needs: its words, the account's zone and clock, the language, and the account it is for. */
export interface WorkerWords {
  title: string
  at: string
  today: string
  on: string
  onAt: string
  zone: string
  lang: string
  hour12: boolean | null
  account: string
}

/**
 * Subscribes this browser and gives the server its endpoint and keys. Safe
 * to repeat (each start, and when the words, zone or language change): it
 * renews what changed.
 */
export async function enablePush(publicKey: string, words: WorkerWords): Promise<void> {
  const { hour12, ...rest } = words
  await savePushSubscription(await subscribeBrowser(publicKey, { push: 'calendar', ...rest, ...(hour12 === null ? {} : { hour12: String(hour12) }) }))
}

/** No more reminders here while Calendar is closed. */
export async function disablePush(): Promise<void> {
  await unsubscribeBrowser()
  await deletePushSubscription()
}

/**
 * Shows a reminder through the worker when it is registered (so a later
 * push for the same alarm sees it and stays quiet, and a click opens the
 * event), else as a page notification.
 */
export async function showReminder(title: string, options: { body: string; tag: string; eventId: string }, fallback: () => void): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const registration = pushSupported() ? await navigator.serviceWorker.getRegistration('/') : undefined
  if (!registration) {
    fallback()
    return
  }
  await registration.showNotification(title, {
    body: options.body,
    tag: options.tag,
    icon: '/favicon.svg',
    data: { url: `/?event=${encodeURIComponent(options.eventId)}` },
  })
}
