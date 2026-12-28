import { useQuery } from '@tanstack/react-query'
import { AtSign, Copy, MoreHorizontal, Plus, Shuffle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  aliasContacts,
  AliasRefused,
  aliasesKey,
  aliasIsOn,
  blockAliasContact,
  changeAlias,
  createAlias,
  deleteAlias,
  describeAlias,
  useAliases,
  useAliasMutation,
  useAliasOptions,
  type Alias,
  type AliasDetails,
  type AliasOptions,
} from '@kutup/mail-core/aliases'
import { useRequiredSession } from '@kutup/session/store'
import { Alert } from '@kutup/ui/components/alert'
import { Badge } from '@kutup/ui/components/badge'
import { Button } from '@kutup/ui/components/button'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@kutup/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@kutup/ui/components/dropdown-menu'
import { Field } from '@kutup/ui/components/field'
import { Input } from '@kutup/ui/components/input'
import { PageBody, PageHeader } from '@kutup/ui/components/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@kutup/ui/components/select'
import { ListSkeleton } from '@kutup/ui/components/skeleton'
import { EmptyState } from '@kutup/ui/components/states'
import { Tabs, TabsList, TabsTrigger } from '@kutup/ui/components/tabs'
import { Tooltip } from '@kutup/ui/components/tooltip'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'

type Translate = (key: string, options?: Record<string, unknown>) => string

const KNOWN = ['aliasTaken', 'aliasLimit', 'aliasPrefix', 'aliasSuffix', 'aliasStopped']

function errorText(error: unknown, t: Translate): string {
  if (error instanceof AliasRefused && KNOWN.includes(error.code)) return t(`aliases.errors.${error.code}`, { max: error.max ?? '' })
  return apiErrorMessage(error, t('aliases.errors.failed'))
}

/**
 * Settings → Aliases (docs/plans/mail-aliases.md): addresses that hide the
 * account's own, each with what it is for (encrypted), its counts, its
 * senders, and a trash it can be restored from.
 */
export function AliasesSettingsPage() {
  const { t } = useTranslation()
  const aliases = useAliases()
  const options = useAliasOptions()
  const [tab, setTab] = useState<'active' | 'trash'>('active')
  const [making, setMaking] = useState(false)
  const [editing, setEditing] = useState<Alias | null>(null)
  const [contactsOf, setContactsOf] = useState<Alias | null>(null)
  const [deleting, setDeleting] = useState<Alias | null>(null)
  const remove = useAliasMutation((alias: Alias) => deleteAlias(alias.id))

  if (aliases.isPending) return <ListSkeleton label={t('common.loading')} rows={4} />
  if (aliases.isError) return <Alert variant="error">{errorText(aliases.error, t)}</Alert>
  const list = aliases.data.filter((alias) => !alias.deleted && (alias.trashedAt !== null) === (tab === 'trash'))

  return (
    <PageBody>
      <PageHeader
        title={t('aliases.title')}
        description={t('aliases.description')}
        actions={
          options.data ? (
            <Button onClick={() => setMaking(true)} data-testid="alias-make">
              <Plus />
              {t('aliases.make')}
            </Button>
          ) : null
        }
      />
      {options.data ? <p className="text-sm text-muted-foreground">{t('aliases.used', { used: options.data.used, limit: options.data.limit })}</p> : null}
      <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
        <TabsList>
          <TabsTrigger value="active">{t('aliases.active')}</TabsTrigger>
          <TabsTrigger value="trash">{t('aliases.trash')}</TabsTrigger>
        </TabsList>
      </Tabs>
      {list.length === 0 ? (
        <EmptyState title={t(tab === 'trash' ? 'aliases.emptyTrash' : 'aliases.empty')} description={t(tab === 'trash' ? 'aliases.emptyTrashHint' : 'aliases.emptyHint')} />
      ) : (
        <ul className="rounded-lg border border-border" data-testid="alias-list">
          {list.map((alias) => (
            <AliasItem key={alias.id} alias={alias} onEdit={() => setEditing(alias)} onContacts={() => setContactsOf(alias)} onDelete={() => setDeleting(alias)} />
          ))}
        </ul>
      )}
      {making ? <MakeDialog onClose={() => setMaking(false)} /> : null}
      {editing ? <EditDialog alias={editing} onClose={() => setEditing(null)} /> : null}
      {contactsOf ? <ContactsDialog alias={contactsOf} onClose={() => setContactsOf(null)} /> : null}
      <ConfirmDestructive
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null)
            remove.reset()
          }
        }}
        title={t('aliases.deleteTitle')}
        description={t('aliases.deleteBody', { address: deleting?.address ?? '' })}
        submit={t('aliases.deleteForever')}
        pending={remove.isPending}
        error={remove.error}
        errorFallback={t('aliases.errors.failed')}
        onConfirm={() => {
          if (!deleting) return
          remove.mutate(deleting, {
            onSuccess: () => {
              setDeleting(null)
              toast.success(t('aliases.deleted'))
            },
          })
        }}
      />
    </PageBody>
  )
}

function AliasItem({ alias, onEdit, onContacts, onDelete }: { alias: Alias; onEdit: () => void; onContacts: () => void; onDelete: () => void }) {
  const { t } = useTranslation()
  const change = useAliasMutation((what: { enabled?: boolean; trashed?: boolean }) => changeAlias(alias.id, what))
  const run = (what: { enabled?: boolean; trashed?: boolean }, done: string) =>
    change.mutate(what, { onSuccess: () => toast.success(t(done)), onError: (error) => toast.error(errorText(error, t)) })
  const trashed = alias.trashedAt !== null
  return (
    <li className="flex flex-wrap items-start gap-3 border-b border-border px-3 py-3 last:border-b-0" data-testid="alias-row" data-address={alias.address}>
      <AtSign className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="break-all">{alias.address}</span>
          <Tooltip label={t('aliases.copy')}>
            <Button
              variant="ghost"
              size="icon"
              className="size-6"
              aria-label={t('aliases.copy')}
              onClick={() =>
                void navigator.clipboard.writeText(alias.address).then(
                  () => toast.success(t('aliases.copied')),
                  () => toast.error(t('aliases.errors.failed')),
                )
              }
            >
              <Copy className="size-3.5" />
            </Button>
          </Tooltip>
          {alias.stopped ? <Badge variant="danger">{t('aliases.stopped')}</Badge> : !trashed && !aliasIsOn(alias) ? <Badge variant="neutral">{t('aliases.off')}</Badge> : null}
        </p>
        {[alias.name, alias.site, alias.note].filter(Boolean).map((line, i) => (
          <p key={i} className="break-words text-sm text-muted-foreground">
            {line}
          </p>
        ))}
        {alias.known ? null : <p className="text-sm text-muted-foreground">{t('aliases.unknown')}</p>}
        <p className="text-xs tabular-nums text-muted-foreground">{t('aliases.counts', { received: alias.received, sent: alias.sent, blocked: alias.blocked })}</p>
      </div>
      {trashed ? (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={change.isPending} onClick={() => run({ trashed: false }, 'aliases.restored')}>
            {t('aliases.restore')}
          </Button>
          <Button variant="outline" size="sm" onClick={onDelete}>
            {t('aliases.deleteForever')}
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          {alias.stopped ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={change.isPending}
              onClick={() => run({ enabled: !alias.enabled }, alias.enabled ? 'aliases.turnedOff' : 'aliases.turnedOn')}
            >
              {t(alias.enabled ? 'aliases.turnOff' : 'aliases.turnOn')}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label={t('aliases.more', { address: alias.address })}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {alias.known ? <DropdownMenuItem onSelect={onEdit}>{t('aliases.edit')}</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={onContacts}>{t('aliases.contacts')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => run({ trashed: true }, 'aliases.trashed')}>{t('aliases.toTrash')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </li>
  )
}

function DetailFields({ value, onChange }: { value: AliasDetails; onChange: (next: AliasDetails) => void }) {
  const { t } = useTranslation()
  return (
    <>
      <Field label={t('aliases.name')} description={t('aliases.nameHint')}>
        {(props) => <Input {...props} value={value.name} maxLength={100} autoComplete="off" onChange={(e) => onChange({ ...value, name: e.target.value })} />}
      </Field>
      <Field label={t('aliases.site')}>
        {(props) => <Input {...props} value={value.site} maxLength={200} autoComplete="off" onChange={(e) => onChange({ ...value, site: e.target.value })} />}
      </Field>
      <Field label={t('aliases.note')}>
        {(props) => <Input {...props} value={value.note} maxLength={500} autoComplete="off" onChange={(e) => onChange({ ...value, note: e.target.value })} />}
      </Field>
    </>
  )
}

function MakeDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const session = useRequiredSession()
  const options = useAliasOptions()
  const [prefix, setPrefix] = useState('')
  // The ending shown stays what is made: reading the options again (Random,
  // coming back to the tab) brings others, which must not replace it.
  const [suffix, setSuffix] = useState<AliasOptions['suffixes'][number] | null>(null)
  const [details, setDetails] = useState<AliasDetails>({ name: '', site: '', note: '' })
  const offered = options.data?.suffixes ?? []
  if (!suffix && offered[0]) setSuffix(offered[0])
  const endings = suffix && !offered.some((s) => s.text === suffix.text) ? [suffix, ...offered] : offered
  const make = useAliasMutation(async () => {
    if (!suffix) throw new Error('no suffix')
    return createAlias(session, prefix, suffix, details)
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    make.mutate(undefined, {
      onSuccess: (alias) => {
        toast.success(t('aliases.created', { address: alias.address }))
        onClose()
      },
      onError: (error) => {
        // It expired: a new one, shown before the next try.
        if (error instanceof AliasRefused && error.code === 'aliasSuffix') void options.refetch().then(({ data }) => setSuffix(data?.suffixes[0] ?? null))
      },
    })
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t('aliases.make')}</DialogTitle>
            <DialogDescription className="break-all" data-testid="alias-preview">
              {prefix.trim() && suffix ? `${prefix.trim().toLowerCase()}${suffix.text}` : t('aliases.prefixHint')}
            </DialogDescription>
          </DialogHeader>
          {make.error ? <Alert variant="error">{errorText(make.error, t)}</Alert> : null}
          <Field label={t('aliases.prefix')} required>
            {(props) => (
              <div className="flex gap-2">
                <Input {...props} value={prefix} maxLength={30} autoFocus autoComplete="off" spellCheck={false} onChange={(e) => setPrefix(e.target.value)} />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setPrefix(options.data?.randomPrefix ?? '')
                    // The next press gets another.
                    void options.refetch()
                  }}
                >
                  <Shuffle />
                  {t('aliases.random')}
                </Button>
              </div>
            )}
          </Field>
          <Field label={t('aliases.suffix')}>
            {(props) => (
              <Select value={suffix?.text ?? ''} onValueChange={(text) => setSuffix(endings.find((s) => s.text === text) ?? suffix)}>
                <SelectTrigger {...props}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {endings.map((s) => (
                    <SelectItem key={s.text} value={s.text}>
                      {s.text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <DetailFields value={details} onChange={setDetails} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!prefix.trim() || !suffix || make.isPending}>
              {t('aliases.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditDialog({ alias, onClose }: { alias: Alias; onClose: () => void }) {
  const { t } = useTranslation()
  const session = useRequiredSession()
  const [details, setDetails] = useState<AliasDetails>({ name: alias.name, site: alias.site, note: alias.note })
  const save = useAliasMutation(() => describeAlias(session, alias.address, details))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(undefined, {
              onSuccess: () => {
                toast.success(t('aliases.saved'))
                onClose()
              },
            })
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('aliases.edit')}</DialogTitle>
            <DialogDescription className="break-all">{alias.address}</DialogDescription>
          </DialogHeader>
          {save.error ? <Alert variant="error">{errorText(save.error, t)}</Alert> : null}
          <DetailFields value={details} onChange={setDetails} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {t('aliases.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ContactsDialog({ alias, onClose }: { alias: Alias; onClose: () => void }) {
  const { t } = useTranslation()
  const contacts = useQuery({ queryKey: [...aliasesKey, 'contacts', alias.id], queryFn: () => aliasContacts(alias.id) })
  const block = useAliasMutation(({ address, blocked }: { address: string; blocked: boolean }) => blockAliasContact(alias.id, address, blocked))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-all">{t('aliases.contactsTitle', { address: alias.address })}</DialogTitle>
          <DialogDescription>{t('aliases.contactsHint')}</DialogDescription>
        </DialogHeader>
        {contacts.isPending ? (
          <ListSkeleton label={t('common.loading')} rows={3} />
        ) : contacts.isError ? (
          <Alert variant="error">{errorText(contacts.error, t)}</Alert>
        ) : contacts.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('aliases.noContacts')}</p>
        ) : (
          <ul className="max-h-80 overflow-y-auto rounded-lg border border-border">
            {contacts.data.map((contact) => (
              <li key={contact.id} className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0" data-testid="alias-contact">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm">
                    <span className="truncate">{contact.address}</span>
                    {contact.isBlocked ? <Badge variant="danger">{t('aliases.blocked')}</Badge> : null}
                  </p>
                  <p className="text-xs tabular-nums text-muted-foreground">{t('aliases.counts', { received: contact.received, sent: contact.sent, blocked: contact.blocked })}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={block.isPending}
                  onClick={() => block.mutate({ address: contact.address, blocked: !contact.isBlocked }, { onError: (error) => toast.error(errorText(error, t)) })}
                >
                  {t(contact.isBlocked ? 'aliases.unblock' : 'aliases.block')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
