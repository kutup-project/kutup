/** What a public address names: a Drive, Photos or Office link, a calendar's, or a booking page. */
export interface PublicLinkName {
  kind: 'share' | 'calendar' | 'bookingPage'
  token: string
}

const PATHS: [PublicLinkName['kind'], RegExp][] = [
  ['share', /^\/s\/([\w-]+)(?:\/|$)/],
  ['calendar', /^\/l\/([\w-]+)\/?$/],
  ['calendar', /^\/api\/v1\/calendar\/links\/([\w-]+)\//],
  ['bookingPage', /^\/book\/([\w-]+)\/?$/],
]

/**
 * The link a public address (`https://drive.example/s/{token}#key`) names,
 * for an administrator to find it by. Only that part: what follows `#`, or a
 * calendar feed's `?key=`, is the link's key and stays in this browser.
 * Null: not such an address.
 */
export function linkToken(address: string): PublicLinkName | null {
  const text = address.trim()
  if (/^[\w-]+$/.test(text)) return { kind: 'share', token: text }
  try {
    const { pathname } = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    for (const [kind, path] of PATHS) {
      const token = path.exec(pathname)?.[1]
      if (token) return { kind, token }
    }
    return null
  } catch {
    return null
  }
}
