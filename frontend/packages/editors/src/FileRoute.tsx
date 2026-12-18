import { Suspense, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { LoadingPanel } from '@kutup/ui/components/states'

/**
 * `/file/:cid/:fid`, and `/shared/file/:fid` (`shared`): one file, full screen.
 * `page` is the app's file page — `FileEditorPage` under the app's
 * `DocumentStoreProvider` — loaded lazily, so neither the page and its editors
 * nor the store load with the app's home.
 */
export function FileRoute({ shared = false, page: Page }: { shared?: boolean; page: ComponentType<{ shared: boolean }> }) {
  const { t } = useTranslation()
  return (
    <Suspense
      fallback={
        <div className="flex min-h-svh items-center justify-center bg-background">
          <LoadingPanel label={t('file.opening')} />
        </div>
      }
    >
      <Page shared={shared} />
    </Suspense>
  )
}
