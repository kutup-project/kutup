import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { Protocol } from 'pmtiles'

// MapLibre's workers come from a file on this origin that the build emits,
// so the apps' policy needs no blob: workers and no eval
// (docs/content-security-policy.md). Left to itself MapLibre would look for
// its worker beside its own module, which the bundle does not keep.
maplibregl.setWorkerUrl(workerUrl)

// A PMTiles provider's file (`pmtiles://<url>`): MapLibre asks for tiles,
// and the protocol reads them from the file with Range requests.
maplibregl.addProtocol('pmtiles', new Protocol().tile)

export { maplibregl }
