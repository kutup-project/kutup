import { Folder, HardDrive } from 'lucide-react'
import { useContext, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SidebarNavLink } from '@kutup/ui/components/app-shell'
import { useDriveSource } from '@kutup/drive-source/context'
import { folderPath } from '@kutup/drive-source/routes'
import type { FolderView } from '@kutup/drive-source/source'
import { ITEM_DRAG_TYPE } from '../explorer/dragItems'
import { folderHex } from './colors'
import { FolderDropContext } from './folderDrop'
import { sidebarRows } from './sidebarRows'

/** My files in the sidebar and, opened there, its folders as a tree (Proton Drive's). */
export function SidebarFolders() {
  const { t, i18n } = useTranslation()
  const source = useDriveSource()
  const tree = source.useFolders().data
  const target = useContext(FolderDropContext)
  // Which folders are open here, until the app is closed or reloaded.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const rows = useMemo(() => (tree ? sidebarRows(tree, open, i18n.language) : []), [tree, open, i18n.language])
  const root = tree?.root
  const parent = Boolean(root && tree && (tree.childrenOf(root.id).length || tree.looseTopLevel.length))

  const expand = (id: string, name: string, isOpen: boolean) => ({
    open: isOpen,
    label: t(isOpen ? 'nav.hideFolders' : 'nav.showFolders', { name }),
    onToggle: () =>
      setOpen((now) => {
        const next = new Set(now)
        if (!next.delete(id)) next.add(id)
        return next
      }),
  })
  const drop = (folder: FolderView) => ({
    accepts: (types: readonly string[]) => types.includes(ITEM_DRAG_TYPE) && (target.current?.accepts(folder) ?? false),
    onDrop: () => target.current?.onDrop(folder),
  })

  return (
    <>
      <SidebarNavLink
        to="/"
        end
        icon={<HardDrive />}
        label={t('nav.myFiles')}
        drop={root ? drop(root) : undefined}
        expand={root && parent ? expand(root.id, t('nav.myFiles'), open.has(root.id)) : undefined}
      />
      {rows.map(({ folder, depth, open: isOpen, parent: hasFolders }) => {
        const name = folder.name ?? t('drive.encrypted')
        return (
          <SidebarNavLink
            key={folder.id}
            to={folderPath(folder)}
            end
            depth={depth}
            icon={<Folder style={{ color: folderHex(folder.color) ?? undefined }} />}
            label={name}
            drop={drop(folder)}
            expand={hasFolders ? expand(folder.id, name, isOpen) : undefined}
          />
        )
      })}
    </>
  )
}
