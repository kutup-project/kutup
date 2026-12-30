import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pushSupported } from '@kutup/session/webPush'
import { Button } from '@kutup/ui/components/button'
import { Checkbox } from '@kutup/ui/components/checkbox'
import { Section } from '@kutup/ui/components/page'
import { notificationStatus, requestNotifications, type NotificationStatus } from '@kutup/ui/lib/desktopNotifications'
import { sharePush, stopSharePush, usePushKey } from './push'

/** Drive's settings: whether this browser says when someone shares something. Absent where the server sends no pushes. */
export function KutupNotificationSettings() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<NotificationStatus>(notificationStatus)
  const [wanted, setWanted] = useState(sharePush.wanted)
  const key = usePushKey()
  if (!key.data) return null
  return (
    <Section title={t('notifications.title')} description={t('notifications.description')}>
      <div data-testid="drive-notifications">
        {!pushSupported() || status === 'unsupported' ? (
          <p className="text-sm text-muted-foreground">{t('notifications.unsupported')}</p>
        ) : status === 'denied' ? (
          <p className="text-sm text-muted-foreground">{t('notifications.denied')}</p>
        ) : status === 'default' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              void requestNotifications().then((answer) => {
                setStatus(answer)
                sharePush.refresh()
              })
            }
          >
            {t('notifications.enable')}
          </Button>
        ) : (
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <Checkbox
              checked={wanted}
              onCheckedChange={(value) => {
                const on = value === true
                setWanted(on)
                sharePush.set(on)
                // The server drops a subscription whose browser ended it.
                if (!on) void stopSharePush().catch(() => undefined)
              }}
              data-testid="drive-notifications-shares"
            />
            {t('notifications.shares')}
          </label>
        )}
      </div>
    </Section>
  )
}
