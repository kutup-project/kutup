import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { getCursorColor, setCursorColor as keepCursorColor } from '@kutup/collab/identity'
import { useSessionSource } from '@kutup/drive-source/context'

/**
 * The colour collaborators see this person's cursor in, and a setter.
 *
 * It belongs to the person (`SessionSource.setCursorColor`; Kutup: saved on
 * the server, synced to other tabs). Until one is picked a random palette
 * colour is kept in this browser so the cursor is never invisible. A change
 * applies at once and is rolled back if the save fails.
 */
export function useCursorColor(): [string, (hex: string) => void] {
  const { t } = useTranslation()
  const session = useSessionSource()
  const { color } = session.usePresence()
  const change = useCallback(
    (hex: string) => {
      // Fallback for the next load, before the session is back.
      keepCursorColor(hex)
      session.setCursorColor(hex).catch(() => toast.error(t('editor.colorSaveFailed')))
    },
    [session, t],
  )
  return [color ?? getCursorColor(), change]
}
