import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useShareFolder } from '@kutup/drive-core/mutations'
import api from '@kutup/session/client'
import { albumsKey, useAlbums, type Album } from './albums'

// Joining an album from its link (docs/plans/photos-join-from-link.md): the
// server never makes anyone a member. People with the link ask; this
// account's Photos, while open, completes each request for its own albums
// with an ordinary signed share (viewer), exactly as Share does, and then
// removes the request. A person who can't be verified (their identity
// changed, their name moved) stays asked: the owner can share by name.

export interface JoinRequest {
  id: string
  albumId: string
  accountId: string
  /** `user@server`, as the share dialog names people. */
  account: string
  requestedAt: string
}

/** How often the open requests are read while Photos is open. */
const EVERY_MS = 60_000

export function listJoinRequests(): Promise<JoinRequest[]> {
  return api.get<JoinRequest[]>('/photos/join-requests').then((r) => r.data)
}

export function resolveJoinRequest(id: string): Promise<void> {
  return api.delete(`/photos/join-requests/${encodeURIComponent(id)}`).then(() => undefined)
}

/**
 * The requests this run completes: those for albums this account owns and
 * has open (its key in hand), not tried before in this tab.
 */
export function completable(requests: readonly JoinRequest[], albums: readonly Album[], tried: ReadonlySet<string>): { request: JoinRequest; album: Album }[] {
  const owned = new Map(albums.filter((a) => a.owned && a.folder.key).map((a) => [a.id, a]))
  return requests.flatMap((request) => {
    const album = owned.get(request.albumId)
    return album && !tried.has(request.id) ? [{ request, album }] : []
  })
}

/** Completes open join requests for this account's albums while Photos is open. */
export function useCompleteJoinRequests(): void {
  const albums = useAlbums()
  const share = useShareFolder()
  const queryClient = useQueryClient()
  const tried = useRef(new Set<string>())
  const running = useRef(false)
  const latest = useRef({ albums: albums.data, share, queryClient })
  latest.current = { albums: albums.data, share, queryClient }
  const ready = Boolean(albums.data)

  useEffect(() => {
    if (!ready) return
    let stopped = false
    const run = async () => {
      if (running.current || stopped) return
      running.current = true
      try {
        const { albums: list, share: sharing, queryClient: client } = latest.current
        const work = completable(await listJoinRequests(), list ?? [], tried.current)
        for (const { request, album } of work) {
          if (stopped) break
          tried.current.add(request.id)
          try {
            await sharing.mutateAsync({
              folder: album.folder,
              recipient: request.account,
              canUpload: false,
              canDelete: false,
              uploadQuotaBytes: null,
              viewOnlyAcrossServers: true,
              identityConfirmed: false,
            })
            await resolveJoinRequest(request.id)
            void client.invalidateQueries({ queryKey: ['folder-access', album.id] })
          } catch (error) {
            // Left asked: the owner shares by name when they have checked who it is.
            console.warn('photos: a join request was not completed', error)
          }
        }
        if (work.length) void client.invalidateQueries({ queryKey: albumsKey })
      } catch {
        // Read again on the next round.
      } finally {
        running.current = false
      }
    }
    void run()
    const timer = setInterval(() => void run(), EVERY_MS)
    const onFocus = () => void run()
    window.addEventListener('focus', onFocus)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [ready])
}
