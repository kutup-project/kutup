import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ItemKind } from '@kutup/drive-source/kinds'
import api from '@kutup/session/client'
import { openSharedRow, type SharedFile, type SharedFileRow } from './fileShares'
import { openRow, type CollectionRowWithTimes } from './folders'
import { useDriveIdentity, type DriveIdentity } from './identity'
import type { Folder } from './model'
import { useDriveMutation } from './mutations'

/**
 * What someone here shared with you and you have not accepted
 * (docs/plans/drive-invitations.md). It is named, from the envelope sealed
 * for you, and opens nothing until you accept it.
 */
export interface ShareInvitation {
  /** The share, to accept or decline it by. */
  id: string
  what: 'folder' | 'file' | 'album'
  /** Null when its envelope does not open or was not signed by who it names: it can only be declined. */
  name: string | null
  kind: ItemKind
  canEdit: boolean
  from: { folder: Folder } | { shared: SharedFile }
}

export interface InvitationsAnswer {
  folders: CollectionRowWithTimes[]
  files: SharedFileRow[]
  albums: CollectionRowWithTimes[]
}

export const invitationsKey = ['share-invitations'] as const

export async function openInvitations(answer: InvitationsAnswer, me: DriveIdentity): Promise<ShareInvitation[]> {
  const collection = async (row: CollectionRowWithTimes, what: 'folder' | 'album'): Promise<ShareInvitation> => {
    const folder = await openRow(row, me)
    return { id: row.shareId ?? '', what, name: folder.name, kind: 'folder', canEdit: folder.canUpload, from: { folder } }
  }
  const opened = await Promise.all([
    ...answer.folders.map((row) => collection(row, 'folder')),
    ...answer.files.map(async (row): Promise<ShareInvitation> => {
      const shared = await openSharedRow(row, me)
      return { id: row.shareId ?? '', what: 'file', name: shared.file.name, kind: shared.file.kind, canEdit: row.canEdit, from: { shared } }
    }),
    ...answer.albums.map((row) => collection(row, 'album')),
  ])
  return opened.filter((invitation) => invitation.id)
}

/** The invitations waiting for an answer; asked again when the window is looked at. */
export function useShareInvitations() {
  const identity = useDriveIdentity()
  return useQuery({
    queryKey: [...invitationsKey, identity.data?.accountId],
    enabled: identity.isSuccess,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data } = await api.get<InvitationsAnswer>('/drive/shared-with-me/invitations')
      return openInvitations(data, identity.data!)
    },
  })
}

/** Accept (`true`) or decline (`false`) an invitation. */
export function useAnswerInvitation() {
  const queryClient = useQueryClient()
  const answer = useDriveMutation(({ invitation, accept }: { invitation: ShareInvitation; accept: boolean }) =>
    accept
      ? api.post(`/drive/shared-with-me/${invitation.id}/accept`).then(() => undefined)
      : api.delete(`/drive/shared-with-me/${invitation.id}`).then(() => undefined),
  )
  return useMutation({
    mutationFn: (input: { invitation: ShareInvitation; accept: boolean }) => answer.mutateAsync(input),
    // Refused too: it may have been taken back meanwhile.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: invitationsKey }),
        // Photos' own list (albums.albumsKey).
        queryClient.invalidateQueries({ queryKey: ['albums'] }),
      ]),
  })
}
