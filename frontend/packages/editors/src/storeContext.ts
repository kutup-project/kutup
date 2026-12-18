// The app passes its DocumentStore once, at the top (DocumentStoreProvider); the
// file page and the editors read it here (docs/plans/drive-source.md, "3d").

import { createContext, createElement, useContext, type ReactNode } from 'react'
import type { DocumentStore } from './store'

const DocumentStoreContext = createContext<DocumentStore | null>(null)

export function DocumentStoreProvider({ store, children }: { store: DocumentStore; children: ReactNode }) {
  return createElement(DocumentStoreContext.Provider, { value: store }, children)
}

export function useDocumentStore(): DocumentStore {
  const store = useContext(DocumentStoreContext)
  if (!store) throw new Error('useDocumentStore outside DocumentStoreProvider')
  return store
}
