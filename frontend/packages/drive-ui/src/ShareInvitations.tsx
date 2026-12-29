import { BookImage, Check, X } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { folderOwnerClaim } from '@kutup/drive-core/identityStatus'
import { useAnswerInvitation, useShareInvitations, type ShareInvitation } from '@kutup/drive-core/invitations'
import { personOf, usePeople } from '@kutup/drive-core/people'
import { Alert } from '@kutup/ui/components/alert'
import { Button } from '@kutup/ui/components/button'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'
import { IdentityWarningIcon } from './IdentityWarning'
import { KindIcon } from './KindIcon'

/** Photos asks about albums, Drive about folders and files. */
type What = 'drive' | 'albums'

function belongs(what: What, invitation: ShareInvitation): boolean {
  return (invitation.what === 'album') === (what === 'albums')
}

/** How many invitations wait, for the sidebar (0 while not known). */
function useInvitationCount(what: What): number {
  const invitations = useShareInvitations()
  return (invitations.data ?? []).filter((i) => belongs(what, i)).length
}

/** The count beside a sidebar entry; nothing when none waits. */
export function InvitationCount({ what }: { what: What }) {
  const { t } = useTranslation()
  const count = useInvitationCount(what)
  if (count === 0) return null
  return (
    <span className="rounded-full bg-primary px-1.5 text-xs font-medium tabular-nums text-primary-foreground" data-testid="invitation-count">
      <span aria-hidden>{count}</span>
      <span className="sr-only">{t('shareInvitations.count', { count })}</span>
    </span>
  )
}

function From({ invitation }: { invitation: ShareInvitation }) {
  const { t } = useTranslation()
  const people = usePeople()
  const { from } = invitation
  const account = 'folder' in from ? from.folder.ownerAccount : from.shared.sharerAccount
  if (!account) return null
  return (
    <>
      <span title={account}>{t('shareInvitations.from', { account: personOf(people.data, account).name })}</span>
      <IdentityWarningIcon account={account} claimed={'folder' in from ? folderOwnerClaim(from.folder) : from.shared.sharerClaim} />
    </>
  )
}

/**
 * What waits for your answer (docs/plans/drive-invitations.md), above what
 * is shared with you already: who it is from, what it is and what you could
 * do with it, with Accept and Decline. Nothing when none waits.
 */
export function ShareInvitations({ what }: { what: What }) {
  const { t } = useTranslation()
  const invitations = useShareInvitations()
  const accept = useAnswerInvitation()
  const decline = useAnswerInvitation()
  const [declining, setDeclining] = useState<ShareInvitation | null>(null)
  const waiting = (invitations.data ?? []).filter((i) => belongs(what, i))
  if (waiting.length === 0 && !declining) {
    // A failed load is said: otherwise an invitation would look like none.
    return invitations.isError ? (
      <div className="p-4">
        <Alert variant="error">{apiErrorMessage(invitations.error, t('shareInvitations.loadFailed'))}</Alert>
      </div>
    ) : null
  }
  const nameOf = (i: ShareInvitation) => i.name ?? t('shareInvitations.unreadable')
  return (
    <section aria-label={t('shareInvitations.title')} className="border-b border-border px-4 py-3 md:px-6" data-testid="share-invitations">
      <h2 className="mb-2 text-sm font-semibold">{t('shareInvitations.title')}</h2>
      <ul className="divide-y divide-border rounded-md border border-border">
        {waiting.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2" data-testid="share-invitation">
            {i.what === 'album' ? <BookImage className="size-6 shrink-0 text-muted-foreground" aria-hidden /> : <KindIcon kind={i.kind} className="size-6" />}
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-sm font-medium">{nameOf(i)}</p>
              <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <From invitation={i} />
                <span>· {i.canEdit ? t(i.what === 'file' ? 'shareInvitations.canEdit' : 'shareInvitations.canAdd') : t('shareInvitations.canView')}</span>
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" aria-label={t('shareInvitations.declineNamed', { name: nameOf(i) })} onClick={() => setDeclining(i)}>
                <X /> {t('shareInvitations.decline')}
              </Button>
              {i.name === null ? null : (
                <Button
                  size="sm"
                  aria-label={t('shareInvitations.acceptNamed', { name: nameOf(i) })}
                  disabled={accept.isPending}
                  onClick={() =>
                    accept.mutate(
                      { invitation: i, accept: true },
                      {
                        onSuccess: () => toast.success(t('shareInvitations.accepted', { name: nameOf(i) })),
                        onError: (error) => toast.error(apiErrorMessage(error, t('shareInvitations.failed'))),
                      },
                    )
                  }
                >
                  <Check /> {t('shareInvitations.accept')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDestructive
        open={declining !== null}
        onOpenChange={(open) => !open && (setDeclining(null), decline.reset())}
        title={t('shareInvitations.declineTitle')}
        description={t('shareInvitations.declineDescription', { name: declining ? nameOf(declining) : '' })}
        submit={t('shareInvitations.decline')}
        pending={decline.isPending}
        error={decline.error}
        errorFallback={t('shareInvitations.failed')}
        onConfirm={() => declining && decline.mutate({ invitation: declining, accept: false }, { onSuccess: () => setDeclining(null) })}
      />
    </section>
  )
}
