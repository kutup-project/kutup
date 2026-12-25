import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { basemapLanguage, MAP_ASSETS, pmtilesStyle } from './basemap'
import { styleOf } from './useKutupMap'

describe('a PMTiles map', () => {
  it('labels in the page language when Protomaps has it, else English', () => {
    expect(basemapLanguage('tr')).toBe('tr')
    expect(basemapLanguage('de-AT')).toBe('de')
    expect(basemapLanguage('xx')).toBe('en')
  })

  it('reads the file through the pmtiles protocol, fonts and icons from this origin', () => {
    const style = pmtilesStyle('https://maps.example.org/turkey.pmtiles', '© OpenStreetMap', 'dark', 'tr')
    expect(style.sources.protomaps).toEqual({
      type: 'vector',
      url: 'pmtiles://https://maps.example.org/turkey.pmtiles',
      attribution: '© OpenStreetMap',
    })
    expect(style.glyphs).toBe(`${MAP_ASSETS}/fonts/{fontstack}/{range}.pbf`)
    expect(style.sprite).toBe(`${MAP_ASSETS}/sprites/dark`)
    expect(style.layers.length).toBeGreaterThan(10)
    expect(style.layers.every((l) => !('source' in l) || l.source === 'protomaps')).toBe(true)
  })

  it('every font the layers name ships with the apps', () => {
    const shipped = new Set(readdirSync(join(__dirname, '../assets/basemap/fonts')))
    const style = pmtilesStyle('https://maps.example.org/a.pmtiles', '', 'light', 'en')
    const named = new Set(JSON.stringify(style.layers).match(/Noto Sans[A-Za-z0-9 ]*/g))
    expect(named.size).toBeGreaterThan(0)
    for (const font of named) expect(shipped.has(font)).toBe(true)
  })

  it('is what styleOf gives a pmtiles provider', () => {
    const provider = { id: 'custom', name: 'Turkey', kind: 'pmtiles', url: 'https://maps.example.org/t.pmtiles', proxyUrl: null, direct: true, attribution: 'OSM' } as const
    const style = styleOf({ provider, viaProxy: false, url: provider.url }, 'light', 'en')
    expect(typeof style).toBe('object')
    expect(JSON.stringify(style)).toContain('pmtiles://https://maps.example.org/t.pmtiles')
  })
})
