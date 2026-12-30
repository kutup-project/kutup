import { ExternalLink, Link2, Link2Off, MoreHorizontal, Pencil } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { takePendingLink, type PendingLink } from '@kutup/drive-core/pendingLink'
import { useChangeSavedLinks, useSavedLinks, type SavedLink } from '@kutup/drive-core/savedLinks'
import { fileKind } from '@kutup/drive-source/kinds'
import { KindIcon } from '@kutup/drive-ui/KindIcon'
import { NameDialog } from '@kutup/drive-ui/NameDialog'
import { Alert } from '@kutup/ui/components/alert'
import { Button } from '@kutup/ui/components/button'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@kutup/ui/components/dropdown-menu'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'
import { copyText } from '@kutup/ui/lib/clipboard'

/** A name as a saved link may have it: one line, at most 255 characters. */
function tidy(name: string): string {
  return [...name.replace(/\p{Cc}+/gu, ' ').trim()].slice(0, 255).join('')
}

/**
 * The public links the account saved (docs/plans/drive-saved-links.md), under
 * what is shared with it: a bookmark each, opening the link's page. Asks
 * about the link a link's page just left here. `none`: what to show when
 * there are none; `open` goes to a link's page in this app.
 */
export function KutupSavedLinks({ none, open }: { none: ReactNode; open: (path: string) => void }) {
  const { t } = useTranslation()
  const saved = useSavedLinks()
  const change = useChangeSavedLinks()
  const [asking, setAsking] = useState<PendingLink | null>(null)
  const [renaming, setRenaming] = useState<SavedLink | null>(null)
  const [removing, setRemoving] = useState<SavedLink | null>(null)
  // Taken once, whatever renders twice: the storage gives it up.
  useEffect(() => {
    const left = takePendingLink()
    if (left) setAsking(left)
  }, [])

  const links = saved.data?.links ?? []
  const failed = (error: unknown) => apiErrorMessage(error, t('savedLinks.failed'))
  const copy = (link: SavedLink) =>
    void copyText(`${window.location.origin}${link.path}`).then(
      () => toast.success(t('savedLinks.copied')),
      () => toast.error(t('savedLinks.copyFailed')),
    )

  return (
    <>
      {saved.isError ? (
        <div className="p-4">
          <Alert variant="error">{apiErrorMessage(saved.error, t('savedLinks.loadFailed'))}</Alert>
        </div>
      ) : null}
      {links.length > 0 || saved.data?.unreadable ? (
        <section aria-label={t('savedLinks.title')} className="border-t border-border px-4 py-3 md:px-6" data-testid="saved-links">
          <h2 className="mb-2 text-sm font-semibold">{t('savedLinks.title')}</h2>
          <ul className="divide-y divide-border rounded-md border border-border">
            {links.map((link) => (
              <li key={link.id} className="flex items-center gap-3 px-3 py-2" data-testid="saved-link">
                <KindIcon kind={link.kind === 'file' ? fileKind(link.name, '') : 'folder'} className="size-6" />
                <div className="min-w-0 flex-1">
                  <button type="button" onClick={() => open(link.path)} className="block max-w-full truncate text-left text-sm font-medium hover:underline">{link.name}</button>
                  <p className="truncate text-xs text-muted-foreground">{t('savedLinks.from', { account: link.owner })}</p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" aria-label={t('savedLinks.actions', { name: link.name })}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => open(link.path)}><ExternalLink /> {t('savedLinks.open')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => copy(link)}><Link2 /> {t('savedLinks.copy')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setRenaming(link)}><Pencil /> {t('savedLinks.rename')}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setRemoving(link)}><Link2Off /> {t('savedLinks.remove')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
          {saved.data?.unreadable ? <p className="mt-2 text-xs text-muted-foreground">{t('savedLinks.unreadable', { count: saved.data.unreadable })}</p> : null}
        </section>
      ) : saved.isSuccess ? (
        none
      ) : null}

      <NameDialog
        open={asking !== null}
        title={t('savedLinks.saveTitle')}
        description={t('savedLinks.saveDescription', { account: asking?.owner ?? '' })}
        initial={asking ? tidy(asking.name ?? t('savedLinks.defaultName', { account: asking.owner })) : ''}
        submit={t('savedLinks.save')}
        pending={change.isPending}
        error={change.error}
        nameTaken={() => false}
        creating
        onClose={() => (setAsking(null), change.reset())}
        onSubmit={(name) =>
          asking &&
          change.mutate(
            { do: 'save', link: asking, name: tidy(name) },
            { onSuccess: () => (setAsking(null), toast.success(t('savedLinks.saved', { name: tidy(name) }))) },
          )
        }
      />
      <NameDialog
        open={renaming !== null}
        title={t('savedLinks.renameTitle')}
        initial={renaming?.name ?? ''}
        submit={t('savedLinks.rename')}
        pending={change.isPending}
        error={change.error}
        nameTaken={() => false}
        onClose={() => (setRenaming(null), change.reset())}
        onSubmit={(name) => renaming && change.mutate({ do: 'rename', id: renaming.id, name: tidy(name) }, { onSuccess: () => setRenaming(null) })}
      />
      <ConfirmDestructive
        open={removing !== null}
        onOpenChange={(open) => !open && (setRemoving(null), change.reset())}
        title={t('savedLinks.removeTitle')}
        description={t('savedLinks.removeDescription', { name: removing?.name ?? '' })}
        submit={t('savedLinks.remove')}
        pending={change.isPending}
        error={change.error}
        errorFallback={failed(change.error)}
        onConfirm={() => removing && change.mutate({ do: 'remove', id: removing.id }, { onSuccess: () => setRemoving(null) })}
      />
    </>
  )
}
