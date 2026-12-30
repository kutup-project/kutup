import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { createOwnedCollectionV1, openOwnedCollectionV1, openSharedCollectionV1 } from '@kutup/crypto'
import api from '@kutup/session/client'
import type { CollectionRow } from '@kutup/session/api-types'
import { openFoldersBelow } from './foldersBelow'
import { askRemoteBelow, followRemoteBelow, withRemoteBelow } from './remoteBelow'
import { useDriveIdentity, type DriveIdentity } from './identity'
import { getList, LIVE_MS } from './listings'
import { ROOT_NAME, type Folder } from './model'
import { atTopLevel, nameFieldsIn } from './names'

export const foldersKey = ['folders'] as const

export interface CollectionRowWithTimes extends CollectionRow {
  createdAt: string
  updatedAt: string
}

export interface IncomingShare {
  id: string
  remoteDomain: string
  remoteCollectionId: string
  namedShareEnvelope: string
  nameEnvelope: string
  keyEpoch: number
  nameRevision: number
  epochStatement: string
  epochStatementHash: string
  ownerAccountId: string
  ownerAccount: string
  ownerIncarnationId: string
  ownerSigningPublicKey: string
  ownerAuthorityPublicKey: string
  canUpload: boolean
  canDelete: boolean
  uploadQuotaBytes: number | null
  /** `folder` or `album`: Drive lists folders, Photos albums. */
  collectionKind: 'folder' | 'album'
  createdAt: string
}

/**
 * Decryption is the slow part of listing (an envelope, a verified epoch
 * statement, a name). Results are cached per exact envelope set, so a refetch
 * after any mutation only decrypts what changed. A failure is not cached: the
 * next listing opens the row again.
 */
const opened = new Map<string, Promise<{ collectionKey: Uint8Array; name: string } | null>>()

function openOnce(cacheKey: string, open: () => Promise<{ collectionKey: Uint8Array; name: string }>) {
  let pending = opened.get(cacheKey)
  if (!pending) {
    pending = open().catch(() => {
      // Not kept, as for files: the next listing tries again.
      if (opened.get(cacheKey) === pending) opened.delete(cacheKey)
      return null
    })
    opened.set(cacheKey, pending)
  }
  return pending
}

/** A collection as this account opens it: its own, or one shared with it. */
export async function openRow(row: CollectionRowWithTimes, me: DriveIdentity): Promise<Folder> {
  const owned = row.ownerAccountId === me.accountId
  const result = owned
    ? await openOnce(`o:${row.ownerKeyEnvelope}:${row.nameEnvelope}`, () =>
        openOwnedCollectionV1(row, me),
      )
    : await openOnce(`s:${row.namedShareEnvelope}:${row.nameEnvelope}`, () =>
        openSharedCollectionV1(
          {
            ...row,
            namedShareEnvelope: row.namedShareEnvelope ?? '',
            ownerServer: row.ownerServer ?? '',
            ownerIncarnationId: row.ownerIncarnationId ?? '',
            ownerDriveSigningPublicKey: row.ownerDriveSigningPublicKey ?? '',
            ownerAuthorityPublicKey: row.ownerAuthorityPublicKey ?? '',
          },
          me.privateKey,
          me.accountRef,
          me.incarnationId,
        ),
      )
  return {
    source: owned ? 'owned' : 'shared',
    ...(row.shareId ? { shareId: row.shareId } : {}),
    id: row.id,
    parentId: row.parentCollectionId ?? null,
    name: result?.name ?? null,
    key: result?.collectionKey ?? null,
    keyEpoch: row.keyEpoch,
    ownerAccountId: row.ownerAccountId,
    ownerAuthorityPublicKey: owned ? me.authorityPublicKey : (row.ownerAuthorityPublicKey ?? ''),
    epochStatementHash: row.epochStatementHash,
    nameRevision: row.nameRevision,
    color: row.color ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ownerAccount: owned ? null : (row.ownerAccount ?? null),
    ...(owned ? {} : { ownerSigningPublicKey: row.ownerDriveSigningPublicKey ?? '', ownerIncarnationId: row.ownerIncarnationId ?? '' }),
    canUpload: owned || row.canUpload === true,
    canDelete: owned || row.canDelete === true,
    canManage: owned,
    isRoot: owned && !row.parentCollectionId && result?.name === ROOT_NAME,
    nameHash: row.nameHash ?? null,
    parentKeyEpoch: row.parentKeyEpoch ?? null,
    rekeyDue: row.rekeyDue === true,
  }
}

/** A share from another server, verified and opened; null when it does not verify. */
export async function openRemote(share: IncomingShare, me: DriveIdentity): Promise<Folder | null> {
  const result = await openOnce(`r:${share.id}:${share.namedShareEnvelope}:${share.nameEnvelope}`, () =>
    openSharedCollectionV1(
      {
        id: share.remoteCollectionId,
        ownerAccountId: share.ownerAccountId,
        nameEnvelope: share.nameEnvelope,
        namedShareEnvelope: share.namedShareEnvelope,
        keyEpoch: share.keyEpoch,
        nameRevision: share.nameRevision,
        epochStatement: share.epochStatement,
        epochStatementHash: share.epochStatementHash,
        ownerServer: share.remoteDomain,
        ownerIncarnationId: share.ownerIncarnationId,
        ownerDriveSigningPublicKey: share.ownerSigningPublicKey,
        ownerAuthorityPublicKey: share.ownerAuthorityPublicKey,
      },
      me.privateKey,
      me.accountRef,
      me.incarnationId,
    ),
  )
  // A share that does not verify is not shown: it cannot be opened, and
  // naming it "[encrypted]" would invite trusting an unverified sender.
  if (!result) return null
  return {
    source: 'remote',
    id: share.remoteCollectionId,
    remoteShareId: share.id,
    parentId: null,
    name: result.name,
    key: result.collectionKey,
    keyEpoch: share.keyEpoch,
    ownerAccountId: share.ownerAccountId,
    ownerAuthorityPublicKey: share.ownerAuthorityPublicKey,
    epochStatementHash: share.epochStatementHash,
    nameRevision: share.nameRevision,
    color: null,
    createdAt: share.createdAt,
    updatedAt: share.createdAt,
    ownerAccount: share.ownerAccount,
    ownerSigningPublicKey: share.ownerSigningPublicKey,
    ownerIncarnationId: share.ownerIncarnationId,
    canUpload: share.canUpload,
    canDelete: share.canDelete,
    canManage: false,
    isRoot: false,
  }
}

export interface FolderIndex {
  all: Folder[]
  byId: Map<string, Folder>
  root: Folder
  /** Owned top-level folders other than the root (restored from trash, made by the CLI). */
  looseTopLevel: Folder[]
  sharedWithMe: Folder[]
  childrenOf: (id: string) => Folder[]
  /** Another server has not listed its folders yet: one not found may still turn up. */
  pending?: boolean
}

function index(folders: Folder[]): FolderIndex {
  // Two tabs opening a brand-new account can each create a root; the oldest
  // wins everywhere, and any other shows up as an ordinary top-level folder.
  const roots = folders.filter((f) => f.isRoot).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const root = roots[0]
  if (!root) throw new Error('the root folder is missing')
  for (const extra of roots.slice(1)) extra.isRoot = false
  const byId = new Map(folders.map((f) => [f.id, f]))
  const children = new Map<string, Folder[]>()
  for (const f of folders) {
    if (!f.parentId) continue
    children.set(f.parentId, [...(children.get(f.parentId) ?? []), f])
  }
  return {
    all: folders,
    byId,
    root,
    looseTopLevel: folders.filter((f) => f.source === 'owned' && !f.parentId && !f.isRoot),
    // What was shared: a folder below one is found inside it.
    sharedWithMe: folders.filter((f) => f.source !== 'owned' && !f.fromAbove),
    childrenOf: (id) => children.get(id) ?? [],
  }
}

const listFolders = () => getList<CollectionRowWithTimes>('/drive/collections', { below: true })
/** The rows the folder index in use was made from. */
let indexed: CollectionRowWithTimes[] | null = null

/** The folders, and `follow`: to call once they are in use, for what other servers answer after. */
async function loadFolders(me: DriveIdentity): Promise<{ folders: FolderIndex; follow: (onChange: () => void) => void }> {
  const fetchAll = async () => {
    const [rows, { data: shares }] = await Promise.all([
      listFolders(),
      api.get<IncomingShare[]>('/drive/federation/folder-shares'),
    ])
    indexed = rows
    // Owned and shared by themselves; then what is below those shared ones.
    const direct = rows.filter((row) => row.ownerAccountId === me.accountId || row.namedShareEnvelope)
    const local = await Promise.all(direct.map((row) => openRow(row, me)))
    const opened = new Set(direct.map((row) => row.id))
    const below = await openFoldersBelow(
      rows.filter((row) => !opened.has(row.id)),
      local.filter((f) => f.source === 'shared'),
    )
    const remote = (await Promise.all(shares.map((s) => openRemote(s, me)))).filter((f): f is Folder => f !== null)
    const shareIds = remote.map((f) => f.remoteShareId!)
    for (const shareId of shareIds) void askRemoteBelow(shareId)
    // Those here last: an id another server gives never stands for one of them.
    const here = [...local, ...below]
    const { folders, pending, drawn } = await withRemoteBelow(remote, here.map((f) => f.id))
    return { all: [...folders, ...here], pending, follow: (onChange: () => void) => followRemoteBelow(shareIds, drawn, onChange) }
  }
  let loaded = await fetchAll()
  if (!loaded.all.some((f) => f.isRoot)) {
    // First visit: every account keeps its top-level files in one root folder.
    const created = await createOwnedCollectionV1(me, me.accountId, ROOT_NAME, null)
    try {
      await api.post('/drive/collections', { ...created.payload, ...(await nameFieldsIn(atTopLevel(me.roots), ROOT_NAME)) })
    } catch (error) {
      // Another tab made it first: its name is taken at the top level.
      if (!(isAxiosError(error) && error.response?.status === 409)) throw error
    }
    loaded = await fetchAll()
  }
  return { folders: { ...index(loaded.all), pending: loaded.pending }, follow: loaded.follow }
}

/** Every folder the account can see — owned, shared with it, and federated — decrypted. */
/**
 * The folder index as last loaded. It is cached per account
 * (`[...foldersKey, userId]`), so it is found by prefix, not read by exact key.
 */
export function cachedFolderIndex(queryClient: QueryClient): FolderIndex | undefined {
  return queryClient
    .getQueriesData<FolderIndex>({ queryKey: foldersKey })
    .map(([, data]) => data)
    .find((data): data is FolderIndex => Boolean(data))
}

export function useFolders() {
  const identity = useDriveIdentity()
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: [...foldersKey, identity.data?.accountId],
    enabled: identity.isSuccess,
    queryFn: async () => {
      const { folders, follow } = await loadFolders(identity.data!)
      // After this result is the query's: invalidating a first load does nothing.
      setTimeout(() => follow(() => void queryClient.invalidateQueries({ queryKey: foldersKey })))
      return folders
    },
  })
}

/**
 * Keeps the folder tree current while the app is in view: folders others
 * made, renamed, moved, shared or took away. Asks the server for the list
 * again and, only when it changed, loads the tree anew
 * (docs/plans/drive-live-updates.md).
 */
export function useLiveFolders() {
  const identity = useDriveIdentity()
  const queryClient = useQueryClient()
  useQuery({
    queryKey: ['drive', 'folders-live', identity.data?.accountId],
    enabled: identity.isSuccess,
    refetchInterval: LIVE_MS,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // The first load is under way, or failed: nothing to keep current yet.
      if (!indexed) return 0
      const rows = await listFolders()
      if (rows !== indexed) await queryClient.invalidateQueries({ queryKey: foldersKey })
      return rows.length
    },
  })
}
