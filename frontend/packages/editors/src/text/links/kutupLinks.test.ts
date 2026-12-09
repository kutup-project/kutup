import { describe, expect, it } from 'vitest'
import { hasKutupLinks, kutupHref, kutupLinkMarkdown, linkedIds, parseKutupHref } from './kutupLinks'

const ID = '3185a533-e57e-46f0-a684-424414a9954a'

describe('Kutup links', () => {
  it('reads file and folder links, and nothing else', () => {
    expect(parseKutupHref(`kutup:file/${ID}`)).toEqual({ type: 'file', id: ID })
    expect(parseKutupHref(`kutup:folder/${ID.toUpperCase()}`)).toEqual({ type: 'folder', id: ID })
    expect(parseKutupHref('kutup:asset/img-1')).toBeNull()
    expect(parseKutupHref(`kutup:file/${ID}/../x`)).toBeNull()
    expect(parseKutupHref('https://example.org')).toBeNull()
  })

  it('round-trips', () => {
    expect(parseKutupHref(kutupHref({ type: 'folder', id: ID }))).toEqual({ type: 'folder', id: ID })
  })

  it('writes Markdown with the name escaped', () => {
    expect(kutupLinkMarkdown('Trip [2026]', { type: 'file', id: ID })).toBe(`[Trip \\[2026\\]](kutup:file/${ID})`)
    expect(kutupLinkMarkdown('photo', { type: 'file', id: ID }, true)).toBe(`![photo](kutup:file/${ID})`)
  })

  it("takes any source's ids: letters, digits, - and _, up to 64", () => {
    expect(parseKutupHref('kutup:file/0f3a9c41b2d84e57a1c26b9e8d7f4a10')).toEqual({ type: 'file', id: '0f3a9c41b2d84e57a1c26b9e8d7f4a10' })
    expect(parseKutupHref(`kutup:file/${'a'.repeat(65)}`)).toBeNull()
    expect(parseKutupHref('kutup:file/a b')).toBeNull()
  })

  it('lists the ids a note links to, once each', () => {
    expect(linkedIds(`[a](kutup:file/${ID}) ![p](kutup:file/${ID.toUpperCase()}) [b](kutup:folder/abc_1) [c](https://x.y)`)).toEqual([ID, 'abc_1'])
  })

  it('spots links in a note', () => {
    expect(hasKutupLinks(`see [a](kutup:file/${ID})`)).toBe(true)
    expect(hasKutupLinks('see [a](https://x.y) and ![p](kutup:asset/img-1)')).toBe(false)
  })
})
