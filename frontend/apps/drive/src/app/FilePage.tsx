import { useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { kutupFileChrome } from '@kutup/drive-kutup/kutupFileChrome'
import { FileEditorPage } from '@kutup/editors/FileEditorPage'
import { kutupDocumentStore } from '@kutup/editors/kutupStore'
import { DocumentStoreProvider } from '@kutup/editors/storeContext'
import { useAccountUiPreferences } from '@kutup/session/uiPreferences'

/** The file page with Kutup's document store (loaded with the page: FileRoute). */
export default function FilePage({ shared }: { shared: boolean }) {
  // Outside the app's shell, with its own theme switch: the account's theme and language.
  useAccountUiPreferences()
  const queryClient = useQueryClient()
  const store = useMemo(() => kutupDocumentStore(queryClient), [queryClient])
  return (
    <DocumentStoreProvider store={store}>
      <FileEditorPage shared={shared} chrome={kutupFileChrome} />
    </DocumentStoreProvider>
  )
}
