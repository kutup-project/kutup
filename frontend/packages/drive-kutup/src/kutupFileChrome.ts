// Kutup's parts of the file page (`FileChrome`, docs/plans/drive-source.md, "3f"): its logo,
// and a back button to the app the file was opened from. Today's code, moved from the page.

import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import type { FolderView } from '@kutup/drive-source/source'
import type { FileBack, FileChrome } from '@kutup/editors/fileChrome'
import { currentApp, folderPath, openedFrom } from '@kutup/editors/paths'
import { appUrl } from '@kutup/session/apps'
import { KutupFileLogo } from './KutupFileLogo'

/**
 * Where the back button goes: to the app the file was opened from (`?from=`,
 * only `drive` or `office`, so the parameter cannot send anyone elsewhere),
 * or else this app's own place for it — Office's home, or the file's folder
 * in Drive. Within this app a route, to the other one its page.
 */
function useBack(folder: FolderView | undefined): FileBack {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const app = openedFrom(params.get('from')) ?? currentApp()
  const shortLabel = app === 'office' ? t('file.backToOffice') : t('file.backToDrive')
  const place = (path: string) => (app === currentApp() ? { to: path } : { href: appUrl(app, path) })
  if (app === 'office') return { ...place('/'), label: shortLabel, shortLabel }
  if (!folder) return { ...place('/'), label: shortLabel, shortLabel }
  return {
    ...place(folderPath(folder)),
    label: t('file.backTo', {
      folder: folder.isRoot ? t('file.myFiles') : folder.source === 'file' ? t('file.sharedWithMe') : folder.name,
    }),
    shortLabel,
  }
}

export const kutupFileChrome: FileChrome = { Logo: KutupFileLogo, useBack }
