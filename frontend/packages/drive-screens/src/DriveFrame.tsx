import { HardDrive, Settings, Share2, Trash2, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet } from 'react-router-dom'
import { AppShell, SidebarNavLink } from '@kutup/ui/components/app-shell'
import { useDriveSource } from '@kutup/drive-source/context'
import { NewMenu } from './features/create/NewMenu'
import { SearchBox } from './features/search/SearchBox'
import { DriveShortcuts } from './features/shortcuts/DriveShortcuts'

/**
 * Drive's frame: New, My files / Shared with me / Trash / Settings, the
 * search, the keyboard shortcuts, and the page in it. The account's parts
 * are the app's (docs/plans/drive-source.md, PR 2): its user menu, app
 * switcher and banner, and what it shows under the sidebar (in Kutup:
 * feedback and the storage meter), and its lockup where it is not Kutup
 * Drive (the sidebar's corner; Kutup's by default), and a side panel.
 */
export function DriveFrame({
  userMenu,
  appSwitcher,
  banner,
  sidebarFooter,
  lockup,
  sidePanel,
}: {
  userMenu?: ReactNode
  appSwitcher?: ReactNode
  banner?: ReactNode
  sidebarFooter?: ReactNode
  lockup?: ReactNode
  /** A panel beside the files (in Kutup: the Calendar side panel). */
  sidePanel?: ReactNode
}) {
  const { t } = useTranslation()
  const { InvitationCount } = useDriveSource()
  return (
    <>
      <DriveShortcuts />
      <AppShell
        banner={banner}
        appName={t('apps.drive')}
        lockup={lockup}
        flush
        switcher={appSwitcher}
        primaryAction={<NewMenu />}
        nav={
          <>
            <SidebarNavLink to="/" end icon={<HardDrive />} label={t('nav.myFiles')} />
            <SidebarNavLink to="/shared" end icon={<Users />} label={t('nav.shared')} trailing={InvitationCount ? <InvitationCount /> : undefined} />
            <SidebarNavLink to="/shared-by-me" icon={<Share2 />} label={t('nav.sharedByMe')} />
            <SidebarNavLink to="/trash" icon={<Trash2 />} label={t('nav.trash')} />
            <SidebarNavLink to="/settings" icon={<Settings />} label={t('nav.settings')} />
          </>
        }
        sidebarFooter={sidebarFooter}
        headerStart={<SearchBox />}
        headerEnd={userMenu}
        sidePanel={sidePanel}
      >
        <Outlet />
      </AppShell>
    </>
  )
}
