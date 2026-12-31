import type { UseQueryResult } from '@tanstack/react-query'
import { createContext, useContext } from 'react'
import type { MapConfig } from './config'

/** How requests to the server's map relay are signed. */
export interface MapRelay {
  /** The token relayed requests carry; null while there is none. */
  token: () => string | null
  /** Gets a new token after the relay answered 401. */
  refresh: () => Promise<unknown>
}

/**
 * Where the maps get their settings (docs/plans/photos-source.md, 5b): the
 * providers offered and the person's choices, how relayed requests are
 * signed, and where the person changes their choices. Kutup's is
 * `kutupSource.ts`; every app that draws a map passes one at its root.
 */
export interface MapSource {
  useMapConfig: () => UseQueryResult<MapConfig>
  /** Null for a source without a relay: its providers are all direct. */
  relay: MapRelay | null
  /** The person's map settings page; null when there is none. */
  settingsUrl: string | null
}

export const MapSourceContext = createContext<MapSource | null>(null)

export function useMapSource(): MapSource {
  const source = useContext(MapSourceContext)
  if (!source) throw new Error('useMapSource needs a MapSourceProvider')
  return source
}
