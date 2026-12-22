import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import api from '@kutup/session/client'
import { Alert } from '@kutup/ui/components/alert'
import { Badge } from '@kutup/ui/components/badge'
import { Button } from '@kutup/ui/components/button'
import { Card } from '@kutup/ui/components/card'
import { Input } from '@kutup/ui/components/input'
import { Fact } from '@kutup/ui/components/page'
import { Skeleton } from '@kutup/ui/components/skeleton'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'
import { formatInstant } from '@kutup/ui/lib/format'
import { isAxiosError } from 'axios'
import { adminKey } from './api'

// Mail aliases for administrators (docs/plans/mail-aliases.md §7): whose a
// reported alias is, and stopping one or all of an account's. What an alias
// is for is encrypted: it can't be shown here.

interface TracedAlias {
  id: string
  address: string
  accountId: string
  username: string
  accountState: string
  enabled: boolean
  deleted: boolean
  stopped: boolean
  received: number
  sent: number
  createdAt: string
}

interface AccountAliases {
  aliases: number
  received: number
  sent: number
  stopped: boolean
}

/** Asks for a reported alias and says whose it is; every lookup is in the activity log. */
export function TraceAlias() {
  const { t, i18n } = useTranslation()
  const [address, setAddress] = useState('')
  const trace = useMutation({
    mutationFn: async (what: string): Promise<TracedAlias | null> => {
      try {
        return (await api.post<TracedAlias>('/admin/mail/aliases/trace', { address: what })).data
      } catch (error) {
        if (isAxiosError(error) && error.response?.status === 404) return null
        throw error
      }
    },
  })
  const stop = useMutation({
    mutationFn: async ({ id, stopped }: { id: string; stopped: boolean }) => api.put(`/admin/mail/aliases/${id}`, { stopped }),
    onSuccess: (_, { stopped }) => {
      toast.success(t(stopped ? 'admin.mailAliases.stopped' : 'admin.mailAliases.allowed'))
      if (trace.data) trace.mutate(trace.data.address)
    },
    onError: (e) => toast.error(apiErrorMessage(e, t('common.tryAgain'))),
  })
  const found = trace.data
  return (
    <section className="mb-6 space-y-3 rounded-lg border border-border p-4" aria-label={t('admin.mailAliases.traceTitle')} data-testid="alias-trace">
      <div>
        <h2 className="text-sm font-medium">{t('admin.mailAliases.traceTitle')}</h2>
        <p className="text-sm text-muted-foreground">{t('admin.mailAliases.traceHint')}</p>
      </div>
      <form
        className="flex max-w-lg gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          trace.mutate(address.trim())
        }}
      >
        <Input value={address} onChange={(e) => setAddress(e.target.value)} aria-label={t('admin.mailAliases.address')} placeholder={t('admin.mailAliases.address')} autoComplete="off" spellCheck={false} />
        <Button type="submit" variant="outline" disabled={!address.trim() || trace.isPending}>
          {t('admin.mailAliases.trace')}
        </Button>
      </form>
      {trace.isError ? <Alert variant="error">{apiErrorMessage(trace.error, t('common.tryAgain'))}</Alert> : null}
      {trace.isSuccess && !found ? <p className="text-sm text-muted-foreground">{t('admin.mailAliases.notFound')}</p> : null}
      {found ? (
        <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="alias-traced">
          <div className="min-w-0 flex-1">
            <p>
              <span className="break-all">{found.address}</span>{' '}
              <Link to={`/admin/users/${found.accountId}`} className="font-medium hover:underline">
                {t('admin.mailAliases.belongsTo', { name: found.username })}
              </Link>{' '}
              {found.stopped ? <Badge variant="danger">{t('admin.mailAliases.isStopped')}</Badge> : null}
              {found.deleted ? <Badge variant="neutral">{t('admin.mailAliases.isDeleted')}</Badge> : null}
            </p>
            <p className="text-xs tabular-nums text-muted-foreground">
              {t('admin.mailAliases.counts', { received: found.received, sent: found.sent, date: formatInstant(found.createdAt, i18n.language) ?? '' })}
            </p>
          </div>
          {found.deleted ? null : (
            <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate({ id: found.id, stopped: !found.stopped })}>
              {t(found.stopped ? 'admin.mailAliases.allow' : 'admin.mailAliases.stop')}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  )
}

/** One account's aliases: how many and their counts, and stopping them all (and new ones). */
export function MailAliasesCard({ accountId }: { accountId: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const key = [...adminKey, 'mail', 'aliases', accountId] as const
  const current = useQuery({ queryKey: key, queryFn: async () => (await api.get<AccountAliases>(`/admin/accounts/${accountId}/mail-aliases`)).data })
  const stop = useMutation({
    mutationFn: async (stopped: boolean) => api.put(`/admin/accounts/${accountId}/mail-aliases`, { stopped }),
    onSuccess: (_, stopped) => {
      queryClient.setQueryData<AccountAliases>(key, (old) => (old ? { ...old, stopped } : old))
      toast.success(t(stopped ? 'admin.mailAliases.allStopped' : 'admin.mailAliases.allAllowed'))
    },
    onError: (e) => toast.error(apiErrorMessage(e, t('common.tryAgain'))),
  })
  if (current.isPending) return <Skeleton className="h-24 w-full" />
  if (current.isError) return <p className="p-4 text-sm text-destructive">{apiErrorMessage(current.error, t('common.tryAgain'))}</p>
  const { aliases, received, sent, stopped } = current.data
  return (
    <Card className="flex flex-wrap items-center gap-6 p-4" data-testid="account-aliases">
      <Fact label={t('admin.mailAliases.count')}>{aliases}</Fact>
      <Fact label={t('admin.mailAliases.received')}>{received}</Fact>
      <Fact label={t('admin.mailAliases.sent')}>{sent}</Fact>
      <Button className="ml-auto" size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate(!stopped)}>
        {t(stopped ? 'admin.mailAliases.allowAll' : 'admin.mailAliases.stopAll')}
      </Button>
    </Card>
  )
}
