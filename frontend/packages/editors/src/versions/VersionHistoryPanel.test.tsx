// An open history lists a version saved while it is open.

import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { DocumentStore, OpenDocument } from '../store'
import { DocumentStoreProvider } from '../storeContext'
import VersionHistoryPanel from './VersionHistoryPanel'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('./VersionRow', () => ({ default: ({ v }: { v: { id: string } }) => <div>{v.id}</div> }))

it('reads the list again after a save, keeping the old one on screen meanwhile', async () => {
  const versions = vi.fn().mockResolvedValueOnce([{ id: 'v1' }]).mockResolvedValueOnce([{ id: 'v2' }, { id: 'v1' }])
  const store = { versions } as unknown as DocumentStore
  const doc = { fileId: 'f1' } as unknown as OpenDocument
  const panel = (saves: number) => (
    <DocumentStoreProvider store={store}>
      <VersionHistoryPanel doc={doc} saves={saves} />
    </DocumentStoreProvider>
  )
  const { rerender } = render(panel(0))
  expect(await screen.findByText('v1')).toBeTruthy()
  rerender(panel(1))
  expect(screen.getByText('v1')).toBeTruthy()
  expect(await screen.findByText('v2')).toBeTruthy()
})
