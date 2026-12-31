import type { PublicFileView, PublicSource } from '@kutup/drive-source/public'
import { chooseViewer } from '@kutup/editors/viewers/dispatch'

/**
 * How a public link's file is shown here: video and audio play, where the
 * source can stream them; a picture is read whole and drawn. Null: neither.
 */
export function publicViewOf(source: PublicSource, file: PublicFileView): 'plays' | 'picture' | null {
  const kind = file.name ? chooseViewer(file.name)?.kind : undefined
  if (kind === 'video' || kind === 'audio') return source.playable(file) ? 'plays' : null
  return kind === 'image' && source.readable(file) ? 'picture' : null
}
