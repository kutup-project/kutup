import { loadServerSettings } from './apps'

// This browser's Web Push subscription for the app on this origin, with the
// keys the server encrypts each push to (RFC 8291): Calendar's reminders and
// Drive's share notices. Kutup's one service worker (`@kutup/config`
// src/sw/kutup-sw.js) shows them; what it needs (its words, the account)
// travels in its registration URL. It holds no keys.

const WORKER = '/kutup-sw.js'

/** A `PushSubscription` as the server takes it (keys in base64url). */
export interface BrowserPushSubscription {
  endpoint: string
  p256dh: string
  auth: string
}

export function pushSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof window !== 'undefined' && 'PushManager' in window && typeof Notification !== 'undefined'
}

/** The server's VAPID key (Chat's: one per server), when it sends pushes. */
export async function pushKey(): Promise<string | null> {
  const settings = await loadServerSettings<{ chat?: { webPushPublicKey?: string } | null }>()
  return settings.chat?.webPushPublicKey ?? null
}

export interface PushPreference {
  /** Whether this browser takes the app's pushes (on unless turned off). */
  wanted: () => boolean
  set: (on: boolean) => void
  /** The browser's permission may have changed: the subscription is checked again. */
  refresh: () => void
  /** Changes whenever the setting does (the subscription is renewed then). */
  version: () => number
  onChange: (listener: () => void) => () => void
}

/** The app's switch in this browser, kept in local storage under `key`. */
export function pushPreference(key: string): PushPreference {
  const listeners = new Set<() => void>()
  let version = 0
  const refresh = () => {
    version += 1
    for (const listener of listeners) listener()
  }
  return {
    wanted: () => {
      try {
        return localStorage.getItem(key) !== 'off'
      } catch {
        return true
      }
    },
    set: (on) => {
      try {
        localStorage.setItem(key, on ? 'on' : 'off')
      } catch {
        // Holds until the page reloads.
      }
      refresh()
    },
    refresh,
    version: () => version,
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function base64url(buffer: ArrayBuffer | null): string {
  if (!buffer) throw new Error('the subscription has no keys')
  let text = ''
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function sameKey(current: ArrayBuffer | null | undefined, wanted: Uint8Array): boolean {
  if (!current) return false
  const bytes = new Uint8Array(current)
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index])
}

/**
 * Subscribes this browser, with `words` in the worker's registration URL
 * (`push` names the app). Safe to repeat (each start, and when the words
 * change): it renews what changed.
 */
export async function subscribeBrowser(publicKey: string, words: { push: string } & Record<string, string>): Promise<BrowserPushSubscription> {
  const query = new URLSearchParams(words).toString()
  // One registration per origin (scope `/`), shared by Web Push and media
  // streaming (@kutup/files stream/page.ts). Never `unregister()` it:
  // turning notifications off would break streaming too.
  const registration = await navigator.serviceWorker.register(`${WORKER}?${query}`, { scope: '/', updateViaCache: 'none' })
  await navigator.serviceWorker.ready
  const key = keyBytes(publicKey)
  let subscription = await registration.pushManager.getSubscription()
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    // The server's key changed: a subscription is bound to the old one.
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  return {
    endpoint: subscription.endpoint,
    p256dh: base64url(subscription.getKey('p256dh')),
    auth: base64url(subscription.getKey('auth')),
  }
}

/** Ends this browser's subscription; the worker stays registered (streaming uses it). */
export async function unsubscribeBrowser(): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration('/')
  const subscription = await registration?.pushManager.getSubscription()
  await subscription?.unsubscribe()
}
