import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useDriveSource } from '@kutup/drive-source/context'
import type { FolderTree, ItemRef } from '@kutup/drive-source/source'

/**
 * Saves what was chosen to this device and says how it went: one file as
 * itself; a folder, or several items (as `archive`), as a ZIP with
 * everything below each folder.
 */
export function useDownload() {
  const source = useDriveSource()
  const { t } = useTranslation()
  return useCallback(
    async (tree: FolderTree | undefined, targets: ItemRef[], archive: string) => {
      const [only] = targets
      if (!only) return
      try {
        if (targets.length === 1 && only.file) {
          await source.downloadFile(only.folder, only.file)
          return
        }
        // Not loaded yet: what is below a folder isn't known.
        if (!tree) throw new Error('the folders are not loaded')
        const id = toast.loading(t('drive.zipping'))
        const progress = (done: number, total: number) => toast.loading(t('drive.zipProgress', { done, total }), { id })
        const { result, skipped } = await (targets.length === 1
          ? source.downloadFolderZip(tree, only.folder, progress)
          : source.downloadSelectionZip(tree, targets, archive, progress)
        ).finally(() => toast.dismiss(id))
        if (skipped > 0) toast.warning(t('drive.zipSkipped', { count: skipped }))
        else if (result === 'empty') toast.info(t('drive.zipEmpty'))
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        const failure = source.downloadFailure(error)
        toast.error(failure === 'zipTooLarge' ? t('drive.zipTooLarge') : failure === 'fileTooLarge' ? t('drive.fileTooLargeForBrowser') : t('drive.downloadFailed'))
      }
    },
    [source, t],
  )
}
