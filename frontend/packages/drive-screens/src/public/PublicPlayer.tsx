import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePublicSource } from '@kutup/drive-source/context'
import { usePlaybackOf } from '@kutup/drive-source/playback'
import type { PublicFileView } from '@kutup/drive-source/public'
import { chooseViewer } from '@kutup/editors/viewers/dispatch'
import { Button } from '@kutup/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@kutup/ui/components/dialog'
import { Spinner } from '@kutup/ui/components/states'
import { publicViewOf } from './playable'

/** Pictures are read whole into this tab's memory; larger ones are downloaded (as in Quick Look). */
const MAX_PICTURE_BYTES = 100 * 1024 * 1024

/**
 * A picture, video or song from a public link, shown where it is listed,
 * with the ones before and after it a step away.
 */
export function PublicPlayer({
  token,
  file,
  onClose,
  onDownload,
  onStep,
}: {
  token: string
  file: PublicFileView
  onClose: () => void
  onDownload: () => void
  /** To the file before (-1) or after (1); null where there is none. */
  onStep: Record<'previous' | 'next', (() => void) | null>
}) {
  const { t } = useTranslation()
  const source = usePublicSource()
  const picture = publicViewOf(source, file) === 'picture'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-4xl"
        onKeyDown={(event) => {
          // A player's own arrows seek.
          if (!picture || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          const step = event.key === 'ArrowLeft' ? onStep.previous : event.key === 'ArrowRight' ? onStep.next : null
          if (!step) return
          event.preventDefault()
          step()
        }}
      >
        <div className="flex items-center gap-1 pr-8">
          <DialogTitle className="min-w-0 flex-1 truncate text-base">{file.name}</DialogTitle>
          {onStep.previous || onStep.next ? (
            <>
              <Button variant="ghost" size="icon" aria-label={t('quickLook.previous')} disabled={!onStep.previous} onClick={() => onStep.previous?.()}>
                <ChevronLeft />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t('quickLook.next')} disabled={!onStep.next} onClick={() => onStep.next?.()}>
                <ChevronRight />
              </Button>
            </>
          ) : null}
          <Button variant="ghost" size="icon" aria-label={t('drive.actions.download')} onClick={onDownload}>
            <Download />
          </Button>
        </div>
        <DialogDescription className="sr-only">{t(picture ? 'public.player.pictureDescription' : 'public.player.description')}</DialogDescription>
        {picture ? <Picture key={file.row.id} token={token} file={file} /> : <Player key={file.row.id} token={token} file={file} />}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Streamed by block through the service worker with the link's key
 * (docs/plans/drive-block-format.md §4), or read whole where no worker
 * controls the page.
 */
function Player({ token, file }: { token: string; file: PublicFileView }) {
  const { t } = useTranslation()
  const source = usePublicSource()
  const name = file.name ?? ''
  const viewer = chooseViewer(name)
  const playback = usePlaybackOf(
    (signal, onProgress, onFallback) => source.openPlayback(token, file, signal, onProgress, onFallback),
    `${token}/${file.row.id}`)
  return (
    <div className="mt-4 flex min-h-40 items-center justify-center">
      {playback.kind === 'ready' && viewer ? (
        <Suspense fallback={<Spinner label={t('public.player.loading')} />}>
          <viewer.Component filename={name} blobUrl={playback.src} mimeType={viewer.mimeType} />
        </Suspense>
      ) : playback.kind === 'loading' ? (
        <Spinner label={t('public.player.loading')} />
      ) : (
        <p className="text-sm text-muted-foreground">{t(`quickLook.none.${playback.kind === 'tooLarge' ? 'size' : playback.kind}`)}</p>
      )}
    </div>
  )
}

/** A picture, decrypted here with the link's key. */
function Picture({ token, file }: { token: string; file: PublicFileView }) {
  const { t } = useTranslation()
  const source = usePublicSource()
  const name = file.name ?? ''
  const viewer = chooseViewer(name)
  const tooLarge = file.size > MAX_PICTURE_BYTES
  const content = useQuery({
    queryKey: ['public-picture', token, file.row.id],
    queryFn: ({ signal }) => source.read(token, file, signal),
    enabled: !tooLarge,
    retry: false,
    // Not kept once closed: pictures are large.
    gcTime: 0,
    staleTime: Infinity,
  })
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!content.data) return
    const made = URL.createObjectURL(new Blob([content.data as BlobPart], { type: viewer?.mimeType }))
    setUrl(made)
    return () => {
      setUrl(null)
      URL.revokeObjectURL(made)
    }
  }, [content.data, viewer?.mimeType])
  return (
    <div className="mt-4 flex h-[70svh] items-center justify-center">
      {tooLarge || content.isError ? (
        <p className="text-sm text-muted-foreground">{t(`quickLook.none.${tooLarge ? 'size' : 'failed'}`)}</p>
      ) : url && viewer ? (
        <Suspense fallback={<Spinner label={t('public.player.loading')} />}>
          <viewer.Component filename={name} blobUrl={url} mimeType={viewer.mimeType} />
        </Suspense>
      ) : (
        <Spinner label={t('public.player.loading')} />
      )}
    </div>
  )
}
