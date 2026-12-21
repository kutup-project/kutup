// Playwright's `test` and `expect` for every spec, with one addition: each
// page's Content-Security-Policy violations (enforced or report-only, in the
// page and its frames) are recorded per test, through the browser's
// `securitypolicyviolation` event (docs/content-security-policy.md). With
// E2E_CSP_STRICT=1 a test that saw any fails; otherwise they are attached
// to the test's report and the test goes on. Specs import from here, not
// from '@playwright/test'.
//
// A second addition: when a test fails, the state of each page still open
// is printed as one line of counts (`E2E PAGE STATE`, numbers and hosts
// only, so it is safe in sanitized CI logs): open dialogs and menus,
// elements hidden from assistive technology, whether the body takes clicks,
// how many item buttons and busy markers there are. Failures that only
// happen on CI runners (docs/research/25-ci-browser-flakes.md) can then be
// told apart: a layer left open or hiding the page, a list not drawn, or
// data still loading.
import { test as base, type Browser, type BrowserContext } from '@playwright/test'

export * from '@playwright/test'

/** One violation, as the page reported it (no query strings). */
export interface CspViolation {
  page: string
  directive: string
  blocked: string
  disposition: string
}

const STRICT = process.env.E2E_CSP_STRICT === '1'
const BINDING = '__kutupCspViolation'

// The page side: report each violation once to the binding below.
const LISTENER = `(() => {
  const seen = new Set()
  const strip = (url) => { try { const u = new URL(url); return u.origin === 'null' ? u.protocol : u.origin + u.pathname } catch { return String(url || '') } }
  document.addEventListener('securitypolicyviolation', (event) => {
    const record = {
      page: strip(event.documentURI),
      directive: event.effectiveDirective || event.violatedDirective,
      blocked: strip(event.blockedURI),
      disposition: event.disposition,
    }
    const key = JSON.stringify(record)
    if (seen.has(key)) return
    seen.add(key)
    const send = globalThis['${BINDING}']
    if (typeof send === 'function') send(record).catch(() => {})
  }, true)
})()`

/** What the current test has seen; the worker runs one test at a time. */
let current: CspViolation[] = []
const watched = new WeakSet<BrowserContext>()
/** The contexts made during the current test, for the failure snapshot. */
let contexts: BrowserContext[] = []

async function watch(context: BrowserContext): Promise<void> {
  if (!contexts.includes(context)) contexts.push(context)
  if (watched.has(context)) return
  watched.add(context)
  await context.exposeBinding(BINDING, (_source, record: CspViolation) => {
    current.push(record)
  })
  await context.addInitScript({ content: LISTENER })
}

// Runs in the page: counts only, never names or text.
const PAGE_STATE = () => {
  const count = (selector: string) => document.querySelectorAll(selector).length
  return {
    dialogs: count('[role="dialog"],[role="alertdialog"]'),
    menus: count('[role="menu"],[role="listbox"]'),
    ariaHidden: count('[aria-hidden="true"]'),
    radixHidden: count('[data-aria-hidden]'),
    inert: count('[inert]'),
    bodyPointer: document.body?.style.pointerEvents || '-',
    itemButtons: count('button[aria-label^="Actions for"]'),
    busy: count('[aria-busy="true"],[data-loading="true"],.animate-pulse,.animate-spin'),
    alerts: count('[role="alert"]'),
    hiddenDoc: document.visibilityState,
  }
}

/** One line per open page of a failed test (see the header). */
async function printPageState(where: string): Promise<void> {
  for (const context of contexts) {
    for (const page of context.pages()) {
      if (page.isClosed()) continue
      let host = '-'
      try {
        host = new URL(page.url()).host || '-'
      } catch {
        // about:blank and the like
      }
      const state = await page.evaluate(PAGE_STATE).catch(() => null)
      const fields = state ? Object.entries(state).map(([k, v]) => `${k}=${v}`).join(' ') : 'unreadable'
      console.log(`E2E PAGE STATE at=${where} host=${host} ${fields}`)
    }
  }
}

export const test = base.extend<{ cspViolations: CspViolation[]; failureState: void }, { cspWatch: void }>({
  // The default context too, however Playwright makes it.
  context: async ({ context }, use) => {
    await watch(context)
    await use(context)
  },
  // Every context the worker's browser makes, by the `context` fixture or by
  // a spec's own browser.newContext(), is watched.
  cspWatch: [
    async ({ browser }: { browser: Browser }, use) => {
      const newContext = browser.newContext.bind(browser)
      browser.newContext = async (...args: Parameters<Browser['newContext']>) => {
        const context = await newContext(...args)
        await watch(context)
        return context
      }
      await use()
      browser.newContext = newContext
    },
    { scope: 'worker', auto: true },
  ],
  cspViolations: [
    async ({ cspWatch: _ }, use, testInfo) => {
      current = []
      const seen = current
      await use(seen)
      if (seen.length === 0) return
      await testInfo.attach('csp-violations', {
        body: JSON.stringify(seen, null, 2),
        contentType: 'application/json',
      })
      if (STRICT) {
        const list = seen.map((v) => `${v.disposition} ${v.directive} ${v.blocked} on ${v.page}`).join('\n')
        throw new Error(`Content-Security-Policy violations (E2E_CSP_STRICT=1):\n${list}`)
      }
    },
    { auto: true },
  ],
  // Set up after `context` (it depends on it), so torn down before it: the
  // pages are still open when a failure is described.
  failureState: [
    async ({ context }, use, testInfo) => {
      contexts = [context]
      await use()
      if (testInfo.status !== testInfo.expectedStatus) {
        const where = `${testInfo.file.split('/').pop()}:${testInfo.line}`
        await printPageState(where).catch(() => {})
      }
      contexts = []
    },
    { auto: true },
  ],
})
