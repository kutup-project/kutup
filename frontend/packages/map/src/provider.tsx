import type { ReactNode } from 'react'
import { MapSourceContext, type MapSource } from './source'

export function MapSourceProvider({ source, children }: { source: MapSource; children: ReactNode }) {
  return <MapSourceContext.Provider value={source}>{children}</MapSourceContext.Provider>
}
