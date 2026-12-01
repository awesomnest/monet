import { expect, test, type Page } from '@playwright/test'

const BOOTSTRAP_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@monet.local'
const BOOTSTRAP_PASSWORD = process.env.ADMIN_PASSWORD ?? ''
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'smoke-admin@monet.local'
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'SmokeTestAdmin123!'

function trackErrors(page: Page) {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const serverErrors: string[] = []

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => {
    pageErrors.push(err.message)
  })
  page.on('response', (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`)
  })

  return {
    assertClean() {
      expect(pageErrors, `Page errors: ${pageErrors.join('\n')}`).toEqual([])
      expect(serverErrors, `Server 5xx errors: ${serverErrors.join('\n')}`).toEqual([])
      // Filter expected 401 refresh check on unauthenticated first visit
      const unexpectedConsole = consoleErrors.filter((line) => !line.includes('401'))
      expect(unexpectedConsole, `Console errors: ${unexpectedConsole.join('\n')}`).toEqual([])
    },
  }
}

async function ensureAdminLoggedIn(page: Page) {
  await page.goto('/login')
  await page.locator('input[name="email"]').fill(ADMIN_EMAIL)
  await page.locator('input[name="password"]').fill(ADMIN_PASSWORD)
  await page.locator('button[type="submit"]').click()

  // Wait briefly to see whether login succeeded or if the stack still needs bootstrap setup
  const navigated = await page
    .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 4_000 })
    .then(() => true)
    .catch(() => false)

  if (!navigated && BOOTSTRAP_PASSWORD) {
    // Fresh stack: sign in with bootstrap credentials and create the real admin account
    await page.locator('input[name="email"]').fill(BOOTSTRAP_EMAIL)
    await page.locator('input[name="password"]').fill(BOOTSTRAP_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL(/\/bootstrap/, { timeout: 10_000 })

    await page.locator('input[name="email"]').fill(ADMIN_EMAIL)
    await page.locator('input[name="password"]').fill(ADMIN_PASSWORD)
    await page.locator('input[name="repeat-password"]').fill(ADMIN_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL(/\/login\?created=1/, { timeout: 10_000 })

    await page.locator('input[name="email"]').fill(ADMIN_EMAIL)
    await page.locator('input[name="password"]').fill(ADMIN_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 10_000 })
  }

  await expect(page).not.toHaveURL(/\/login/)
}

test.describe('MONET Real-Browser Core Smoke Suite', () => {
  test('bootstraps/logs in cleanly and navigates core v0.4.0 financial, events, shopping, leaflets, and reporting views without errors', async ({
    page,
  }, testInfo) => {
    const errors = trackErrors(page)

    await ensureAdminLoggedIn(page)

    // 1. Dashboard / Home renders cleanly
    await page.goto('/')
    await expect(page.locator('main, .monet-workspace').first()).toBeVisible()

    // 2. Accounts & Transactions views render cleanly
    await page.goto('/settings/accounts')
    await expect(page.getByRole('heading').first()).toBeVisible()

    await page.goto('/transactions')
    await expect(page.getByRole('heading').first()).toBeVisible()

    // 3. Recurring Events & Seasonal Planning view
    await page.goto('/events')
    await expect(page.getByRole('heading').first()).toBeVisible()

    // 4. Smart Shopping Lists + Supermarket Leaflets ("Letáky") tabs
    await page.goto('/shopping')
    await expect(page.getByRole('heading').first()).toBeVisible()
    const tabs = page.getByRole('tab')
    if ((await tabs.count()) >= 2) {
      await tabs.nth(1).click()
      await expect(page.locator('section, main').first()).toBeVisible()
    }

    // 5. Reports view (Monthly / Net Worth / Inflation / Price Alerts / Predictions / Analytics)
    await page.goto('/reports')
    await expect(page.getByRole('heading').first()).toBeVisible()

    // 6. Verify mobile viewport doesn't overflow horizontally on /shopping
    if (testInfo.project.name === 'mobile-chromium') {
      await page.goto('/shopping')
      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflowPx).toBeLessThanOrEqual(4)
    }

    errors.assertClean()
  })
})
