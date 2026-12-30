import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { invitationsKey } from '@kutup/drive-core/invitations'
import { appUrl } from '@kutup/session/apps'
import api from '@kutup/session/client'
import { useRequiredSession } from '@kutup/session/store'
import { pushKey, pushPreference, pushSupported, subscribeBrowser, unsubscribeBrowser } from '@kutup/session/webPush'

// "ayse@example.org shared something with you", while Drive is closed too
// (docs/plans/drive-invitations.md, slice 2). The server can't read what was
// shared, so the notice doesn't name it.

export const sharePush = pushPreference('kutup.drive.push')

export function usePushKey() {
  return useQuery({ queryKey: ['drive', 'push-key'], queryFn: pushKey, staleTime: Infinity })
}

/**
 * Keeps this browser's subscription current while it is wanted and allowed
 * (on each start, and when the language or the setting changes), and shows a
 * new invitation at once in a Drive that is open.
 */
export function useSharePush(): void {
  const version = useSyncExternalStore(sharePush.onChange, sharePush.version, sharePush.version)
  const { t, i18n } = useTranslation()
  const { accountId } = useRequiredSession()
  const publicKey = usePushKey().data
  const language = i18n.language
  useEffect(() => {
    if (!publicKey || !pushSupported() || !sharePush.wanted() || Notification.permission !== 'granted') return
    void subscribeBrowser(publicKey, {
      push: 'drive',
      title: t('notifications.push.title'),
      // Its placeholder stays for the worker to fill.
      body: t('notifications.push.body', { from: '{{from}}' }),
      photos: appUrl('photos'),
      lang: language,
      account: accountId,
    })
      .then((subscription) => api.put('/drive/push-subscription', subscription))
      // Tried again at the next start.
      .catch(() => undefined)
  }, [publicKey, accountId, language, t, version])

  const queryClient = useQueryClient()
  useEffect(() => {
    const workers = typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null
    if (!workers) return
    const heard = (event: MessageEvent<unknown>) => {
      const data = event.data as { type?: unknown } | null
      if (typeof data === 'object' && data?.type === 'share_invited') void queryClient.invalidateQueries({ queryKey: invitationsKey })
    }
    workers.addEventListener('message', heard)
    return () => workers.removeEventListener('message', heard)
  }, [queryClient])
}

/** No more notices in this browser. */
export async function stopSharePush(): Promise<void> {
  await unsubscribeBrowser()
  await api.delete('/drive/push-subscription')
}
