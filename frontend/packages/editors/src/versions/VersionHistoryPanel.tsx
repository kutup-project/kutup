import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import type { DocumentVersion, OpenDocument } from '../store'
import { useDocumentStore } from '../storeContext'
import VersionRow from './VersionRow'

interface Props {
  doc: OpenDocument
  /** Optional callback when the user clicks "Restore" on a version. The editor
   *  is responsible for actually restoring; the panel just emits the click. */
  onRestore?: (versionId: string) => void
  /** View-only access: no naming, keeping or restoring. */
  readOnly?: boolean
  /** Changes with each save made here: the list is read again. */
  saves?: number
}

export default function VersionHistoryPanel({ doc, onRestore, readOnly = false, saves = 0 }: Props) {
  const { t } = useTranslation()
  const store = useDocumentStore()
  const [versions, setVersions] = useState<DocumentVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const v = await store.versions(doc)
        if (!alive) return
        setVersions(v)
        setFailed(false)
      } catch {
        if (alive) setFailed(true)
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [store, doc, saves])

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t('editor.versions.loading')}
      </div>
    )
  }
  if (failed) return <div className="p-4 text-sm text-destructive">{t('editor.versions.loadFailed')}</div>
  if (versions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-sm text-muted-foreground">
        <p className="font-medium text-foreground">{t('editor.versions.empty')}</p>
        <p className="mt-1 text-xs">{t('editor.versions.emptyHint')}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col divide-y divide-border">
      {versions.map((v, index) => (
        <VersionRow
          key={v.id}
          doc={doc}
          v={v}
          // Newest first: the newest is the file's current content and stays.
          newest={index === 0}
          onChange={(updated) => setVersions((arr) => arr.map((x) => (x.id === v.id ? updated : x)))}
          onDeleted={() => setVersions((arr) => arr.filter((x) => x.id !== v.id))}
          onRestore={readOnly ? undefined : onRestore}
          readOnly={readOnly}
        />
      ))}
    </div>
  )
}
