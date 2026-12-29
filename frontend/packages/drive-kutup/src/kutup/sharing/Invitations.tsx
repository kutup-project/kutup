import { InvitationCount, ShareInvitations } from '@kutup/drive-ui/ShareInvitations'

/** The folders and files waiting for an answer, above "Shared with me". */
export function KutupInvitations() {
  return <ShareInvitations what="drive" />
}

export function KutupInvitationCount() {
  return <InvitationCount what="drive" />
}
