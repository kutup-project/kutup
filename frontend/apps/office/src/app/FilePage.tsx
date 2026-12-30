import { useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { DriveSourceProvider, SessionSourceProvider } from '@kutup/drive-source/provider'
import { kutupDriveSource } from '@kutup/drive-kutup/kutupSource'
import { kutupSessionSource } from '@kutup/drive-kutup/kutupSession'
import { kutupFileChrome } from '@kutup/drive-kutup/kutupFileChrome'
import { FileEditorPage } from '@kutup/editors/FileEditorPage'
import { kutupDocumentStore } from '@kutup/editors/kutupStore'
import { DocumentStoreProvider } from '@kutup/editors/storeContext'
import { useAccountUiPreferences } from '@kutup/session/uiPreferences'
import { useRequiredSession } from '@kutup/session/store'

/**
 * The file page with Kutup's sources and document store, as Drive has them
 * (the page is the same); loaded with the page (FileRoute).
 */
export default function FilePage({ shared }: { shared: boolean }) {
  // Outside the app's shell, with its own theme switch: the account's theme and language.
  useAccountUiPreferences()
  const queryClient = useQueryClient()
  const { accountId } = useRequiredSession()
  const session = useMemo(() => kutupSessionSource(accountId), [accountId])
  const store = useMemo(() => kutupDocumentStore(queryClient), [queryClient])
  return (
    <SessionSourceProvider session={session}>
      <DriveSourceProvider source={kutupDriveSource}>
        <DocumentStoreProvider store={store}>
          <FileEditorPage shared={shared} chrome={kutupFileChrome} />
        </DocumentStoreProvider>
      </DriveSourceProvider>
    </SessionSourceProvider>
  )
}
