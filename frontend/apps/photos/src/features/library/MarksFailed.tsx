import { useTranslation } from 'react-i18next'
import { Alert } from '@kutup/ui/components/alert'

/** In place of photos when it can't be told which of them are hidden. */
export function MarksFailed() {
  const { t } = useTranslation()
  return (
    <div className="px-4 py-6 md:px-8">
      <Alert variant="error" title={t('timeline.failedTitle')}>
        {t('timeline.failedDescription')}
      </Alert>
    </div>
  )
}
