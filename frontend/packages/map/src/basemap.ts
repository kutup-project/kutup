import type { StyleSpecification } from 'maplibre-gl'
import { language_script_pairs, layers, namedFlavor } from '@protomaps/basemaps'

// A PMTiles provider's map (docs/plans/maps.md, "A PMTiles provider"): the
// operator's file holds Protomaps' vector basemap; the style is built here
// with Protomaps' layers, and its fonts and icons come from this origin
// (MAP_ASSETS, copied into the apps by @kutup/config's mapAssets), so
// drawing the map asks no other site for anything.

/** Where the apps serve Protomaps' fonts (`fonts/`) and icons (`sprites/`). */
export const MAP_ASSETS = '/map-assets'

export type BasemapTheme = 'light' | 'dark'

/** The labels' language: the page's, when Protomaps has names for it; else English. */
export function basemapLanguage(lang: string): string {
  const base = lang.split('-')[0].toLowerCase()
  return language_script_pairs.some((pair) => pair.lang === base) ? base : 'en'
}

/** The style for a `.pmtiles` file at `url`, in the app's theme and language. */
export function pmtilesStyle(url: string, attribution: string, theme: BasemapTheme, lang: string): StyleSpecification {
  return {
    version: 8,
    glyphs: `${MAP_ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${MAP_ASSETS}/sprites/${theme}`,
    sources: {
      protomaps: { type: 'vector', url: `pmtiles://${url}`, attribution },
    },
    layers: layers('protomaps', namedFlavor(theme), { lang: basemapLanguage(lang) }),
  }
}
