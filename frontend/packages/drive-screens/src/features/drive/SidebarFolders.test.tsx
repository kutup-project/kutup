import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import type { FolderTree, FolderView } from '@kutup/drive-source/source'
import { ITEM_DRAG_TYPE } from '../explorer/dragItems'
import { FolderDropContext } from './folderDrop'
import { sidebarRows } from './sidebarRows'

// My files in the sidebar with its folders as a tree.

const folder = (id: string, name: string, parentId: string | null) =>
  ({ id, name, parentId, source: 'owned', color: null, isRoot: id === 'root' }) as unknown as FolderView
const all = [
  folder('root', 'My files', null),
  folder('b', 'Plan 10', 'root'),
  folder('a', 'Plan 9', 'root'),
  folder('c', 'Below', 'a'),
  folder('l', 'Loose', null),
]
const tree = {
  all,
  root: all[0],
  looseTopLevel: [all[4]],
  childrenOf: (id: string) => all.filter((f) => f.parentId === id),
} as unknown as FolderTree

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { name?: string }) => (o?.name ? `${key} ${o.name}` : key), i18n: { language: 'en' } }),
}))
vi.mock('@kutup/drive-source/context', () => ({ useDriveSource: () => ({ useFolders: () => ({ data: tree }) }) }))
const { SidebarFolders } = await import('./SidebarFolders')

const names = () => screen.getAllByRole('link').map((link) => link.textContent)

describe('the folders in the sidebar', () => {
  it('are closed at first, open a level at a time, and link to their pages', () => {
    render(<MemoryRouter><SidebarFolders /></MemoryRouter>)
    expect(names()).toEqual(['nav.myFiles'])
    fireEvent.click(screen.getByRole('button', { name: 'nav.showFolders nav.myFiles' }))
    // By name, numbers as numbers; what the server lost the parent of too.
    expect(names()).toEqual(['nav.myFiles', 'Loose', 'Plan 9', 'Plan 10'])
    expect(screen.getByRole('link', { name: 'Plan 9' })).toHaveAttribute('href', '/folders/a')
    // No button on a folder without folders.
    expect(screen.queryByRole('button', { name: /Plan 10/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'nav.showFolders Plan 9' }))
    expect(names()).toEqual(['nav.myFiles', 'Loose', 'Plan 9', 'Below', 'Plan 10'])
    fireEvent.click(screen.getByRole('button', { name: 'nav.hideFolders nav.myFiles' }))
    expect(names()).toEqual(['nav.myFiles'])
  })

  it('take what the open page lets them take', () => {
    const onDrop = vi.fn()
    const drop = { current: { accepts: (dest: FolderView) => dest.id === 'a', onDrop } }
    render(
      <FolderDropContext.Provider value={drop}>
        <MemoryRouter><SidebarFolders /></MemoryRouter>
      </FolderDropContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'nav.showFolders nav.myFiles' }))
    const dataTransfer = { types: [ITEM_DRAG_TYPE] }
    fireEvent.drop(screen.getByRole('link', { name: 'Plan 10' }), { dataTransfer })
    expect(onDrop).not.toHaveBeenCalled()
    fireEvent.drop(screen.getByRole('link', { name: 'Plan 9' }), { dataTransfer })
    expect(onDrop).toHaveBeenCalledWith(all[2])
  })

  it('never go round in a loop', () => {
    const x = folder('x', 'X', 'y')
    const y = folder('y', 'Y', 'x')
    const looped = { root: all[0], looseTopLevel: [x], childrenOf: (id: string) => (id === 'x' ? [y] : id === 'y' ? [x] : []) } as unknown as FolderTree
    expect(sidebarRows(looped, new Set(['root', 'x', 'y']), 'en').map((r) => r.folder.id)).toEqual(['x', 'y'])
  })
})
