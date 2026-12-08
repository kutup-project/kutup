import { useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { FileEditorPage } from '@kutup/editors/FileEditorPage'
import { kutupDocumentStore } from '@kutup/editors/kutupStore'
import { DocumentStoreProvider } from '@kutup/editors/storeContext'

/** The file page with Kutup's document store (loaded with the page: FileRoute). */
export default function FilePage({ shared }: { shared: boolean }) {
  const queryClient = useQueryClient()
  const store = useMemo(() => kutupDocumentStore(queryClient), [queryClient])
  return (
    <DocumentStoreProvider store={store}>
      <FileEditorPage shared={shared} />
    </DocumentStoreProvider>
  )
}
