import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'

// Kutup Maps' place lists and the map relay (docs/plans/maps.md). A list made
// from a file starts from content that every page seeds for itself, so two
// pages opening it together must hold each place once; what one adds reaches
// the other and is there after a reload. Relayed map requests carry the
// session's token, and one answered 401 is asked for again with a new one.

const PASSWORD = 'Deneme123*MapsPlaceListsPassword'

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Trip</name>
<Placemark><name>Galata Tower</name><Point><coordinates>28.9741,41.0256</coordinates></Point></Placemark>
<Placemark><name>Kiz Kulesi</name><Point><coordinates>29.0041,41.0211</coordinates></Point></Placemark>
</Document></kml>`

test('a list imported from a file opens the same on two pages, and an added place reaches both', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('mapslist', PASSWORD))
  const first = await context.newPage()
  await first.goto(appUrl('maps'))
  await expect(first.getByRole('button', { name: 'Import', exact: true })).toBeEnabled({ timeout: 120_000 })
  await first.getByTestId('import-file').setInputFiles({ name: 'trip.kml', mimeType: 'application/vnd.google-earth.kml+xml', buffer: Buffer.from(KML) })
  await expect(first.getByText('Imported 2 places')).toBeVisible({ timeout: 60_000 })
  await expect(first.getByTestId('list-status')).toHaveText('Live', { timeout: 60_000 })

  const second = await context.newPage()
  await Promise.all([first.reload(), second.goto(first.url())])
  const places = (page: typeof first) => page.getByRole('list', { name: 'Places', exact: true }).getByRole('listitem')
  for (const page of [first, second]) {
    await expect(page.getByTestId('list-status')).toHaveText('Live', { timeout: 60_000 })
    await expect(places(page)).toHaveCount(2)
  }

  await first.getByTitle('Add by name or coordinates').click()
  const dialog = first.getByRole('dialog')
  await dialog.getByLabel('Name').fill('Ankara Castle')
  await dialog.getByLabel('Latitude').fill('39.9411')
  await dialog.getByLabel('Longitude').fill('32.8644')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  for (const page of [first, second]) {
    await expect(places(page).filter({ hasText: 'Ankara Castle' })).toHaveCount(1, { timeout: 30_000 })
    await expect(places(page)).toHaveCount(3)
  }

  await second.reload()
  await expect(places(second)).toHaveCount(3, { timeout: 60_000 })
  await context.close()
})

test("relayed map tiles carry the session's token, and are asked for again with a new one after a 401", async ({ browser }) => {
  const context = await browser.newContext()
  await registerAccount(context, newAccount('mapsrelay', PASSWORD))
  // Maps on, through the relay; the relay itself is played here, so the
  // test needs no map provider.
  await context.route('**/api/v1/maps', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        proxy: 'enforced',
        providers: [
          {
            id: 'openstreetmap',
            name: 'OpenStreetMap',
            kind: 'raster',
            url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            proxyUrl: '/api/v1/maps/proxy/openstreetmap/{z}/{x}/{y}.png',
            direct: false,
            attribution: 'OpenStreetMap',
          },
        ],
        preferences: { enabled: true, provider: 'openstreetmap', viaProxy: true, saveFolderId: null },
      },
    }),
  )
  const tile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  // Each tile's answer, by its address; a token in `expired` is refused.
  const answered = new Map<string, number>()
  const tokens = new Set<string>()
  const expired = new Set<string>()
  await context.route('**/api/v1/maps/proxy/**', (route) => {
    const token = route.request().headers()['authorization'] ?? ''
    tokens.add(token)
    const status = expired.has(token) ? 401 : 200
    answered.set(route.request().url(), status)
    return status === 401 ? route.fulfill({ status, json: { error: 'unauthorized' } }) : route.fulfill({ contentType: 'image/png', body: tile })
  })
  const page = await context.newPage()
  await page.goto(appUrl('maps'))
  // The first view is in: no tile asked for in the last second.
  let before = -1
  await expect(async () => {
    const now = answered.size
    const settled = now > 0 && now === before
    before = now
    expect(settled).toBe(true)
  }).toPass({ timeout: 60_000, intervals: [1_000] })
  expect([...tokens].every((token) => /^Bearer .+/.test(token))).toBe(true)

  // The token runs out, by the page's clock too (a token with time left is
  // kept). The tiles refused then are the ones on screen: every one of them
  // is asked for again, without the person moving the map.
  await page.evaluate(() => {
    const now = Date.now.bind(Date)
    Date.now = () => now() + 60 * 60_000
  })
  for (const token of tokens) expired.add(token)
  answered.clear()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  // Only the zoom level now shown: tiles of the one left behind are not needed.
  const level = (url: string) => Number(/openstreetmap\/(\d+)\//.exec(url)?.[1])
  const refused = () => {
    const shown = Math.max(...[...answered.keys()].map(level))
    return [...answered].filter(([url, status]) => status === 401 && level(url) === shown).length
  }
  await expect.poll(() => tokens.size, { timeout: 30_000 }).toBeGreaterThan(expired.size)
  await expect.poll(refused, { timeout: 30_000 }).toBe(0)
  expect([...tokens].every((token) => /^Bearer .+/.test(token))).toBe(true)
  await context.close()
})
