import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Alert } from '@kutup/ui/components/alert'
import { Badge } from '@kutup/ui/components/badge'
import { Button } from '@kutup/ui/components/button'
import { Card } from '@kutup/ui/components/card'
import { Field } from '@kutup/ui/components/field'
import { Input } from '@kutup/ui/components/input'
import { ListSkeleton } from '@kutup/ui/components/skeleton'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'
import { formatInstant } from '@kutup/ui/lib/format'
import { useBlockedLinks, useFoundLink, useUnblockLink, type AdminPublicLink } from './api'
import { BlockLinkDialog } from './BlockLinkDialog'
import { linkToken, type PublicLinkName } from './linkToken'

/**
 * Blocking a link nobody reported, by its address (as a court order names
 * it), and the links blocked now.
 */
export function BlockedLinks() {
  const { t } = useTranslation()
  const [address, setAddress] = useState('')
  const [token, setToken] = useState<PublicLinkName | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [blocking, setBlocking] = useState<AdminPublicLink | null>(null)
  const found = useFoundLink(token)
  const blocked = useBlockedLinks()

  const find = (event: FormEvent) => {
    event.preventDefault()
    const next = linkToken(address)
    setInvalid(next === null)
    if (next !== null && next.kind === token?.kind && next.token === token.token) void found.refetch()
    setToken(next)
  }

  return (
    <div className="space-y-6">
      <form onSubmit={find} className="space-y-3">
        <Field label={t('admin.links.address')} description={t('admin.links.addressHint')} error={invalid ? t('admin.links.invalid') : undefined}>
          {(field) => <Input {...field} value={address} autoComplete="off" spellCheck={false} onChange={(e) => setAddress(e.target.value)} />}
        </Field>
        <Button type="submit" size="sm" loading={found.isFetching} disabled={!address.trim()}>
          {t('admin.links.find')}
        </Button>
      </form>
      {found.isError ? <Alert variant="error">{apiErrorMessage(found.error, t('common.tryAgain'))}</Alert> : null}
      {token && found.data === null ? <Alert variant="warn">{t('admin.links.notFound')}</Alert> : null}
      {token && found.data ? <LinkCard link={found.data} onBlock={() => setBlocking(found.data ?? null)} /> : null}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">{t('admin.links.blockedTitle')}</h2>
        {blocked.isPending ? <ListSkeleton label={t('common.loading')} /> : null}
        {blocked.isError ? <Alert variant="error">{apiErrorMessage(blocked.error, t('common.tryAgain'))}</Alert> : null}
        {blocked.data?.length === 0 ? <p className="text-sm text-muted-foreground">{t('admin.links.noneBlocked')}</p> : null}
        <ul className="space-y-3">
          {blocked.data?.map((link) => (
            <li key={`${link.shareType}/${link.shareId}`}>
              <LinkCard link={link} />
            </li>
          ))}
        </ul>
      </section>
      {blocking ? <BlockLinkDialog link={blocking} onClose={() => setBlocking(null)} /> : null}
    </div>
  )
}

const LABELS = {
  file: 'admin.reports.fileLink',
  collection: 'admin.reports.folderLink',
  calendar: 'admin.links.calendar',
  bookingPage: 'admin.links.bookingPage',
} as const

function LinkCard({ link, onBlock }: { link: AdminPublicLink; onBlock?: () => void }) {
  const { t, i18n } = useTranslation()
  const unblock = useUnblockLink()
  return (
    <Card className="space-y-3 p-4" data-testid={onBlock ? 'found-link' : 'blocked-link'}>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">{t('admin.reports.owner')}</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <Link to={`/admin/users/${link.ownerAccountId}`} className="truncate font-medium hover:underline">
            {link.ownerUsername}
          </Link>
          {link.ownerIsActive ? null : <Badge variant="neutral">{t('admin.users.disabled')}</Badge>}
        </dd>
        <dt className="text-muted-foreground">{t('admin.reports.link')}</dt>
        <dd>
          {t(LABELS[link.shareType], { date: formatInstant(link.createdAt, i18n.language) })}
          {link.removedAt ? ` · ${t('admin.reports.linkRemoved')}` : ''}
          {link.blockedReason ? ` · ${t(`admin.reports.blockedAs.${link.blockedReason}`)}` : ''}
        </dd>
        {link.blockedAt ? (
          <>
            <dt className="text-muted-foreground">{t('admin.links.blockedAt')}</dt>
            <dd>{formatInstant(link.blockedAt, i18n.language)}</dd>
          </>
        ) : null}
        {link.blockedReference ? (
          <>
            <dt className="text-muted-foreground">{t('admin.links.reference')}</dt>
            <dd className="break-words">{link.blockedReference}</dd>
          </>
        ) : null}
      </dl>
      {!link.blockedReason && link.targetBlockedReason ? <p className="text-sm text-muted-foreground">{t('admin.links.blockedByOther')}</p> : null}
      <div className="flex border-t border-border pt-3">
        {link.blockedReason ? (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            loading={unblock.isPending}
            onClick={() =>
              unblock.mutate(link, {
                onSuccess: () => toast.success(t('admin.reports.unblocked')),
                onError: (error) => toast.error(apiErrorMessage(error, t('admin.reports.actionFailed'))),
              })
            }
          >
            {t('admin.reports.unblock')}
          </Button>
        ) : onBlock ? (
          <Button size="sm" variant="destructive" className="ml-auto" onClick={onBlock}>
            {t('admin.reports.block')}
          </Button>
        ) : null}
      </div>
    </Card>
  )
}
