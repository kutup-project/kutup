import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { inspectMailAddressPublicKey, mailAliasSignerPublicKey, makeMailAliasKeys, verifyMailGroupKeyChain, type SealedMailKey } from '@kutup/crypto/mailKey'
import { openScopeRecord, scopeRecordId, sealScopeRecord, type MailAliasRecord } from '@kutup/crypto/scopeRecords'
import { accountHead, HeadBlockedError } from '@kutup/session/accountHead'
import api from '@kutup/session/client'
import { useRequiredSession, type Session } from '@kutup/session/store'
import { isAxiosError } from 'axios'

// Mail aliases (docs/plans/mail-aliases.md): addresses that reach this
// mailbox and tell nobody whose they are. The server knows the address and
// the account; what it is for (name, site, note) is a record of the
// `mailAliases` scope only this account opens, with the seed of the key that
// signs the alias's key lists: an alias sends only with keys that record
// vouches for, never ones the server put in their place.

const SCOPE = 'mailAliases'

/** An alias as the server lists it. */
export interface AliasRow {
  id: string
  address: string
  enabled: boolean
  trashedAt: string | null
  /** Stopped by an administrator. */
  stopped: boolean
  deleted: boolean
  received: number
  sent: number
  blocked: number
  lastUsedAt: string | null
  createdAt: string
  signerPublicKey: string
  keys: { fingerprint: string; publicKey: string; privateKeyEnvelope: string; primary: boolean }[]
  keyLists: { data: string; signature: string }[]
}

/** What an alias is for, as its owner wrote it. */
export interface AliasDetails {
  name: string
  site: string
  note: string
}

/** An alias as its owner sees it. */
export interface Alias extends Omit<AliasRow, 'keys' | 'keyLists' | 'signerPublicKey'>, AliasDetails {
  /** Its details opened; without them it only receives. */
  known: boolean
  /** Its primary key, once its own signer vouched for it: what it sends with. */
  key: { publicKey: string; sealed: SealedMailKey } | null
  /** Everything that opens the mail it received. */
  allKeys: SealedMailKey[]
}

export const aliasesKey = ['mail', 'aliases'] as const

/** Whether it takes and sends mail now. */
export const aliasIsOn = (alias: Pick<AliasRow, 'enabled' | 'trashedAt' | 'stopped' | 'deleted'>) =>
  alias.enabled && !alias.trashedAt && !alias.stopped && !alias.deleted

function recordId(session: Pick<Session, 'roots'>, address: string): Promise<string> {
  return scopeRecordId(session.roots.objectIdKey, SCOPE, new TextEncoder().encode(address.toLowerCase()))
}

/** The primary key of `row` that its own signer (from the record's seed) lists as such, or null. */
async function vouchedKey(row: AliasRow, record: MailAliasRecord) {
  try {
    const signer = await mailAliasSignerPublicKey(record.signer)
    const chain = await verifyMailGroupKeyChain(row.id, signer, row.keyLists, [])
    const listed = chain.newest.keys.find((key) => key.primary)
    const key = row.keys.find((k) => k.fingerprint === listed?.fingerprint)
    if (!key || chain.newest.address !== row.address) return null
    const inspected = await inspectMailAddressPublicKey(key.publicKey, row.address)
    return inspected.fingerprint === listed?.fingerprint && inspected.sha256Fingerprint === listed.sha256Fingerprint ? key : null
  } catch {
    return null
  }
}

/** Every alias of the account, the deleted ones' keys included; none on a server without aliases. */
export async function loadAliases(session: Session): Promise<Alias[]> {
  const { data: rows } = await api.get<AliasRow[]>('/mail/aliases', { params: { deleted: true } })
  if (!rows.length) return []
  let records: ReadonlyMap<string, { envelope: string; revision: number }> = new Map()
  try {
    records = (await (await accountHead(session)).records(SCOPE)).records
  } catch (error) {
    // Blocked on another history: aliases still open their mail.
    if (!(error instanceof HeadBlockedError)) throw error
  }
  return Promise.all(
    rows.map(async ({ keys, keyLists, signerPublicKey, ...row }): Promise<Alias> => {
      const sealed = (key: AliasRow['keys'][number]): SealedMailKey => ({
        masterKeys: session.masterKeys,
        binding: session.envelopeBinding,
        address: row.address,
        envelope: key.privateKeyEnvelope,
        fingerprint: key.fingerprint,
      })
      const id = await recordId(session, row.address)
      const stored = records.get(id)
      const record = stored
        ? await openScopeRecord<MailAliasRecord>(session.masterKeys, session.envelopeBinding, SCOPE, id, stored.envelope).then(
            (opened) => (opened.revision === stored.revision && opened.value.address === row.address ? opened.value : null),
            () => null,
          )
        : null
      const key = record ? await vouchedKey({ ...row, keys, keyLists, signerPublicKey }, record) : null
      return {
        ...row,
        name: record?.name ?? '',
        site: record?.site ?? '',
        note: record?.note ?? '',
        known: record !== null,
        key: key ? { publicKey: key.publicKey, sealed: sealed(key) } : null,
        allKeys: keys.map(sealed),
      }
    }),
  )
}

export interface AliasOptions {
  domain: string
  suffixes: { text: string; signed: string }[]
  randomPrefix: string
  used: number
  limit: number
}

/** A server refusal with its code (`aliasLimit`, `aliasTaken`, …) and `max` when it has one. */
export class AliasRefused extends Error {
  constructor(
    readonly code: string,
    readonly max: number | null,
  ) {
    super(`alias refused: ${code}`)
    this.name = 'AliasRefused'
  }
}

function refused(error: unknown): unknown {
  const body = isAxiosError(error) ? (error.response?.data as { code?: unknown; max?: unknown } | undefined) : undefined
  return typeof body?.code === 'string' ? new AliasRefused(body.code, typeof body.max === 'number' ? body.max : null) : error
}

/** What to offer when making one; null on a server without aliases. */
export async function aliasOptions(): Promise<AliasOptions | null> {
  try {
    return (await api.get<AliasOptions>('/mail/aliases/options')).data
  } catch (error) {
    const why = refused(error)
    if (why instanceof AliasRefused && why.code === 'aliasesOff') return null
    throw why
  }
}

/** Writes (`change` from the record as it is) or drops (null) the alias's record. */
async function writeRecord(session: Session, address: string, change: (now: MailAliasRecord | null) => MailAliasRecord | null): Promise<void> {
  const id = await recordId(session, address)
  await (await accountHead(session)).recordsWrite(SCOPE, async (copy) => {
    const stored = copy.records.get(id)
    const now = stored ? (await openScopeRecord<MailAliasRecord>(session.masterKeys, session.envelopeBinding, SCOPE, id, stored.envelope)).value : null
    const next = change(now)
    if (next && next === now) return null
    if (!next) return stored ? { puts: [], deletes: [id], done: undefined } : null
    const revision = (stored?.revision ?? 0) + 1
    const envelope = await sealScopeRecord(session.masterKeys, session.envelopeBinding, SCOPE, id, revision, next)
    return { puts: [{ id, revision, envelope }], deletes: [], done: undefined }
  })
}

/**
 * Makes `prefix` + `suffix` with keys of its own. Its record goes first: an
 * alias whose signer nobody kept could never send. A refused one's is taken
 * back.
 */
export async function createAlias(session: Session, prefix: string, suffix: AliasOptions['suffixes'][number], details: AliasDetails): Promise<AliasRow> {
  const address = `${prefix.trim().toLowerCase()}${suffix.text}`
  const keys = await makeMailAliasKeys(session.masterKeys, session.envelopeBinding, address)
  await writeRecord(session, address, (now) => {
    // One of ours already (made, though its answer was lost): its signer must stay.
    if (now) throw new AliasRefused('aliasTaken', null)
    return { address, ...trimmed(details), signer: keys.signer }
  })
  try {
    const { data } = await api.post<AliasRow>('/mail/aliases', {
      prefix: prefix.trim(),
      signedSuffix: suffix.signed,
      publicKey: keys.publicKey,
      privateKeyEnvelope: keys.envelope,
      signerPublicKey: keys.signerPublicKey,
      keyList: { data: keys.data, signature: keys.signature },
    })
    return data
  } catch (error) {
    // Only on an answer: with none, the alias may have been made.
    if (isAxiosError(error) && error.response) await writeRecord(session, address, (now) => (now?.signer === keys.signer ? null : now)).catch(() => undefined)
    throw refused(error)
  }
}

const trimmed = (details: AliasDetails): AliasDetails => ({ name: details.name.trim(), site: details.site.trim(), note: details.note.trim() })

/** Changes what an alias is for: encrypted, so the server is told nothing. */
export async function describeAlias(session: Session, address: string, details: AliasDetails): Promise<void> {
  await writeRecord(session, address, (now) => {
    if (!now) throw new Error('this alias has no record to change')
    return { ...now, ...trimmed(details) }
  })
}

export async function changeAlias(id: string, change: { enabled?: boolean; trashed?: boolean }): Promise<void> {
  await api.patch(`/mail/aliases/${encodeURIComponent(id)}`, change).catch((error: unknown) => {
    throw refused(error)
  })
}

/** Deletes an alias in the trash for good; its record stays, for the mail it received. */
export async function deleteAlias(id: string): Promise<void> {
  await api.delete(`/mail/aliases/${encodeURIComponent(id)}`)
}

export interface AliasContact {
  id: string
  address: string
  isBlocked: boolean
  received: number
  sent: number
  blocked: number
  lastSeenAt: string
}

export const aliasContacts = async (id: string) => (await api.get<AliasContact[]>(`/mail/aliases/${encodeURIComponent(id)}/contacts`)).data

export async function blockAliasContact(id: string, address: string, blocked: boolean): Promise<void> {
  await api.put(`/mail/aliases/${encodeURIComponent(id)}/contacts`, { address, blocked })
}

export function useAliases() {
  const session = useRequiredSession()
  return useQuery({ queryKey: [...aliasesKey, session.sessionId], queryFn: () => loadAliases(session), staleTime: 60_000 })
}

/** What to offer when making one; null on a server without aliases. */
export function useAliasOptions() {
  return useQuery({ queryKey: [...aliasesKey, 'options'], queryFn: aliasOptions, staleTime: 5 * 60_000 })
}

/** Runs `change`, then reads the aliases again, and the account: its senders and keys follow them. */
export function useAliasMutation<T, V>(change: (variables: V) => Promise<T>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: aliasesKey })
      await queryClient.invalidateQueries({ queryKey: ['mail', 'account'] })
    },
  })
}
