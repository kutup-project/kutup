// Kutup's SessionSource (docs/plans/drive-source.md, "PR 2", "3e"): today's session
// code, unchanged: the signed-in account, the shortcuts preference, Kutup Pass for a new
// password vault, and the name and cursor colour collaborators see.

import type { SessionSource } from '@kutup/drive-source/session'
import { appUrl } from '@kutup/session/apps'
import api from '@kutup/session/client'
import { broadcastColor } from '@kutup/session/sessionSync'
import { setShortcutsEnabled, useShortcutsEnabled } from '@kutup/session/shortcuts'
import { getSession, updateSession, useRequiredSession } from '@kutup/session/store'

/** The signed-in person's name and cursor colour, as the session holds them. */
function usePresence() {
  const session = useRequiredSession()
  return { name: session.username, color: session.color }
}

/**
 * The cursor colour belongs to the account: saved on the server and synced to the
 * other tabs at once, rolled back if the server refuses it.
 */
async function setCursorColor(hex: string): Promise<void> {
  const previous = getSession()?.color ?? null
  updateSession({ color: hex })
  broadcastColor(hex)
  try {
    await api.patch('/account', { color: hex })
  } catch (error) {
    updateSession({ color: previous })
    broadcastColor(previous)
    throw error
  }
}

/** The session source for the signed-in account `accountId`. */
export function kutupSessionSource(accountId: string): SessionSource {
  return {
    accountId,
    useShortcutsEnabled,
    setShortcutsEnabled,
    // A password vault is made in Pass, which asks for its password (Drive holds no vault
    // keys); Pass opens it in this folder.
    newPasswordUrl: (folderId) => appUrl('pass', `/new?folder=${encodeURIComponent(folderId)}`),
    usePresence,
    setCursorColor,
  }
}
