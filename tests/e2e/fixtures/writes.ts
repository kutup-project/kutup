import { expect, type Page } from '@playwright/test'

/**
 * Does `action`, which makes the page send one change, and waits until the
 * server took it. A test that reloads or leaves the page next must use this:
 * leaving cuts off a request on its way, and a "saved" notice may still be
 * the previous change's (docs/research/25-ci-browser-flakes.md).
 */
export async function saves(page: Page, method: 'PATCH' | 'POST' | 'PUT', path: RegExp, action: () => Promise<void>): Promise<void> {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname), { timeout: 30_000 }),
    action(),
  ])
  expect(response.ok(), `${method} ${new URL(response.url()).pathname}: ${response.status()}`).toBe(true)
}
