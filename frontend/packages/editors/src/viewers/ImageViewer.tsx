import { ImageOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LoadingPanel } from '@kutup/ui/components/states'
import { isRawName } from '@kutup/files/media/raw'
import type { ViewerProps } from './dispatch'

/** `direct`: the browser draws it; `converting`/`converted`: a JPEG made here instead. */
type Shown = { kind: 'direct' } | { kind: 'converting' } | { kind: 'converted'; url: string } | { kind: 'broken' }

export default function ImageViewer(props: ViewerProps) {
  // Another file starts over.
  return <Picture key={props.blobUrl} {...props} />
}

function Picture({ filename, blobUrl, mimeType }: ViewerProps) {
  const { t } = useTranslation()
  // No browser draws RAW, and only Safari HEIC: those are converted on this
  // device, as Photos does. So is anything else the browser refuses.
  const [shown, setShown] = useState<Shown>({ kind: isRawName(filename) ? 'converting' : 'direct' })
  const converting = shown.kind === 'converting'

  useEffect(() => {
    if (!converting) return
    const controller = new AbortController()
    void (async () => {
      const blob = await (await fetch(blobUrl, { signal: controller.signal })).blob()
      const { displayableImage } = await import('@kutup/files/thumbnails')
      return displayableImage(new File([blob], filename, { type: mimeType }), controller.signal)
    })()
      .catch(() => null)
      .then((jpeg) => {
        if (controller.signal.aborted) return
        setShown(jpeg ? { kind: 'converted', url: URL.createObjectURL(jpeg) } : { kind: 'broken' })
      })
    return () => controller.abort()
  }, [converting, blobUrl, filename, mimeType])

  const made = shown.kind === 'converted' ? shown.url : null
  useEffect(() => {
    if (made) return () => URL.revokeObjectURL(made)
  }, [made])

  if (converting) return <LoadingPanel label={t('viewer.imageConverting')} />
  if (shown.kind === 'broken') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <ImageOff className="size-10" aria-hidden />
        {t('viewer.imageUnreadable')}
      </div>
    )
  }
  return (
    <div className="flex h-full w-full items-center justify-center overflow-auto bg-muted/40 p-4">
      <img
        src={made ?? blobUrl}
        alt={filename}
        onError={() => setShown({ kind: made ? 'broken' : 'converting' })}
        className="max-h-full max-w-full object-contain"
        draggable={false}
      />
    </div>
  )
}
