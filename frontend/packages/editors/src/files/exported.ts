// A note or whiteboard as it leaves Kutup, with the pictures kept inside it:
// a whiteboard as Excalidraw's own format (pictures inline), a note as the
// note and an assets/ folder. Whoever reads the pictures passes them in: the
// signed-in account (`embedded`) or a public link's page (`public/share`).

import { imageTypeOf } from '../text/noteImages'

const NOTE_ASSET = /kutup:asset\/([A-Za-z0-9-]{1,100})/g

export type EmbeddingKind = 'note' | 'whiteboard'

/** Whether a file of this name can hold pictures of its own. */
export function embeddingKind(name: string | null | undefined): EmbeddingKind | null {
  const lower = (name ?? '').toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'note'
  if (lower.endsWith('.excalidraw')) return 'whiteboard'
  return null
}

/** The asset ids a note or whiteboard uses, from its content. */
export function embeddedAssetIds(kind: EmbeddingKind, text: string): string[] {
  if (kind === 'note') return [...new Set([...text.matchAll(NOTE_ASSET)].map((m) => m[1]))]
  try {
    const scene = JSON.parse(text) as { elements?: { type?: string; fileId?: string | null; isDeleted?: boolean }[] }
    const ids = (scene.elements ?? [])
      .filter((e) => e.type === 'image' && e.fileId && !e.isDeleted)
      .map((e) => e.fileId!)
    return [...new Set(ids)]
  } catch {
    return []
  }
}

const EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

/** A picture's name in an exported note's assets/ folder. */
function assetFileName(assetId: string, bytes: Uint8Array): string {
  return `${assetId.replace(/^img-/, '').slice(0, 16)}.${EXTENSION[imageTypeOf(bytes) ?? ''] ?? 'bin'}`
}

export interface ExportedFile {
  /** Path inside the download (relative to where the file goes). */
  path: string
  bytes: Uint8Array
}

/**
 * A file as it should leave Kutup, with its pictures: a note with pictures
 * becomes the note (its links pointing at assets/…) and the pictures; a
 * whiteboard gets its pictures back inline (Excalidraw's own format). Null
 * when there is nothing to carry (the file as it is will do).
 */
export async function exportWithPictures(
  name: string,
  text: string,
  /** The pictures that open, by id. */
  read: (assetIds: string[]) => Promise<Map<string, Uint8Array>>,
): Promise<ExportedFile[] | null> {
  const kind = embeddingKind(name)
  if (!kind) return null
  const ids = embeddedAssetIds(kind, text)
  if (ids.length === 0) return null
  const assets = await read(ids)
  if (kind === 'whiteboard') {
    try {
      const scene = JSON.parse(text) as { files?: Record<string, unknown> }
      const files: Record<string, unknown> = { ...(scene.files ?? {}) }
      for (const [id, bytes] of assets) {
        const dataURL = new TextDecoder().decode(bytes)
        const mimeType = /^data:([^;,]+)[;,]/.exec(dataURL)?.[1] ?? 'image/png'
        files[id] = { id, mimeType, dataURL, created: Date.now() }
      }
      return [{ path: name, bytes: new TextEncoder().encode(JSON.stringify({ ...scene, files })) }]
    } catch {
      return null
    }
  }
  const out: ExportedFile[] = []
  const names = new Map<string, string>()
  for (const [id, bytes] of assets) {
    const picture = assetFileName(id, bytes)
    names.set(id, picture)
    out.push({ path: `assets/${picture}`, bytes })
  }
  // Pictures that did not open keep their kutup: link (nothing to point at).
  const markdown = text.replace(NOTE_ASSET, (whole, id: string) => (names.has(id) ? `assets/${names.get(id)}` : whole))
  return [{ path: name, bytes: new TextEncoder().encode(markdown) }, ...out]
}
