/**
 * The token of a public link's address (`https://drive.example/s/{token}#key`),
 * for an administrator to find the link by. Only the token: what follows `#`
 * is the link's key and stays in this browser. Null: not such an address.
 */
export function linkToken(address: string): string | null {
  const text = address.trim()
  if (/^[\w-]+$/.test(text)) return text
  try {
    const { pathname } = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    return /^\/s\/([\w-]+)(?:\/|$)/.exec(pathname)?.[1] ?? null
  } catch {
    return null
  }
}
