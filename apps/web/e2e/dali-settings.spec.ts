import { expect, test, type Page } from '@playwright/test'
import en from '../src/i18n/en'
import sk from '../src/i18n/sk'

const servicePath = '/api/v1/admin/service-principals/food'
const credentialName = 'Synthetic DALI connection'
const firstToken = 'browser-fixture-issued-token'
const rotatedToken = 'browser-fixture-rotated-token'
const credentialId = '12340000-0000-4000-8000-000000000001'
const parentId = '12340000-0000-4000-8000-000000000002'
const childId = '12340000-0000-4000-8000-000000000003'
const timestamp = '2026-12-03T00:00:00.000Z'

function actionFor(template: string, action: string, name: string) {
  return template.replace('{action}', action).replace('{name}', name)
}

interface Credential {
  id: string
  name: string
  scope: 'food.read'
  createdAt: string
  rotatedAt: string | null
  revokedAt: string | null
}

async function mockSettingsApi(
  page: Page,
  options: { role: 'ADMIN' | 'ADULT'; locale: 'en' | 'sk'; enabled: boolean },
) {
  const { role, locale, enabled } = options
  const credentials: Credential[] = []
  const categories = [
    { id: parentId, parentId: null, nameEn: 'Groceries', nameSk: 'Potraviny', approved: false },
    { id: childId, parentId, nameEn: 'Fruit', nameSk: 'Ovocie', approved: false },
  ]
  const managementRequests: string[] = []
  const categoryWrites: { id: string; approved: boolean }[] = []

  await page.route('**/api/v1/**', async (route) => {
    const { pathname: path } = new URL(route.request().url())
    const method = route.request().method()
    if (path === '/api/v1/auth/refresh') {
      return route.fulfill({
        json: {
          accessToken: 'browser-fixture-session-token',
          user: { id: 'synthetic-user', role, locale, mustChangePassword: false },
        },
      })
    }

    if (path === servicePath || path.startsWith(`${servicePath}/`)) {
      managementRequests.push(`${method} ${path}`)
      expect(route.request().headers().authorization).toBe('Bearer browser-fixture-session-token')
      if (role !== 'ADMIN') return route.fulfill({ status: 403, json: { error: 'FORBIDDEN' } })
      if (!enabled) return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } })

      if (path === servicePath && method === 'GET') return route.fulfill({ json: credentials })
      if (path === servicePath && method === 'POST') {
        expect(route.request().postDataJSON()).toEqual({ name: credentialName })
        const credential: Credential = {
          id: credentialId,
          name: credentialName,
          scope: 'food.read',
          createdAt: timestamp,
          rotatedAt: null,
          revokedAt: null,
        }
        credentials.push(credential)
        return route.fulfill({ status: 201, json: { ...credential, token: firstToken } })
      }

      const credential = credentials[0]
      if (credential && path === `${servicePath}/${credential.id}/rotate` && method === 'POST') {
        credential.rotatedAt = timestamp
        return route.fulfill({ json: { ...credential, token: rotatedToken } })
      }
      if (credential && path === `${servicePath}/${credential.id}` && method === 'DELETE') {
        credential.revokedAt = timestamp
        return route.fulfill({ status: 204 })
      }
      if (path === `${servicePath}/categories` && method === 'GET')
        return route.fulfill({ json: categories })
      if (method === 'PUT') {
        const category = categories.find(({ id }) => path === `${servicePath}/categories/${id}`)
        if (category) {
          const { approved } = route.request().postDataJSON() as { approved: boolean }
          expect(typeof approved).toBe('boolean')
          category.approved = approved
          categoryWrites.push({ id: category.id, approved })
          return route.fulfill({ status: 204 })
        }
      }
      throw new Error(`Unexpected DALI browser request: ${method} ${path}`)
    }

    switch (path) {
      case '/api/v1/inbox/count':
      case '/api/v1/notifications/unread-count':
        return route.fulfill({ json: { total: 0, count: 0 } })
      case '/api/v1/settings':
        return route.fulfill({ json: { baseCurrency: 'EUR', version: '0.4.0' } })
      case '/api/v1/ready':
        return route.fulfill({ json: { status: 'ok' } })
      case '/api/v1/events/upcoming':
        return route.fulfill({ json: { items: [] } })
      default:
        return route.fulfill({ json: [] })
    }
  })

  return { managementRequests, categoryWrites }
}

test.describe('DALI Settings', () => {
  // Ensure the browser's network route fixture sees every API request.
  test.use({ serviceWorkers: 'block' })

  test('an administrator can issue, copy, dismiss, rotate and revoke a credential with a keyboard', async ({
    context,
    page,
  }) => {
    await mockSettingsApi(page, { role: 'ADMIN', locale: 'en', enabled: true })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/settings/system')

    const link = page.getByRole('link', { name: en.dali.title, exact: true })
    await link.press('Enter')
    await expect(page).toHaveURL(/\/settings\/dali$/)
    await expect(page.getByRole('heading', { name: en.dali.credentials })).toBeVisible()

    await page.getByRole('button', { name: en.dali.issue, exact: true }).press('Enter')
    const issue = page.getByRole('dialog', { name: en.dali.issue })
    const name = issue.getByRole('textbox', { name: en.dali.credentialName })
    await name.fill(credentialName)
    await name.press('Enter')

    const tokenDialog = page.getByRole('dialog', { name: en.dali.tokenTitle })
    const token = tokenDialog.getByRole('textbox', { name: en.dali.tokenLabel })
    await expect(token).toHaveValue(firstToken)
    await tokenDialog.getByRole('button', { name: en.dali.copyToken }).press('Enter')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(firstToken)
    await expect(tokenDialog.getByRole('status')).toContainText(en.dali.copied)
    await page.keyboard.press('Escape')
    await expect(token).toHaveCount(0)
    await expect(page.getByText(credentialName, { exact: true })).toBeVisible()

    const rotate = page.getByRole('button', {
      name: actionFor(en.dali.actionFor, en.dali.rotate, credentialName),
      exact: true,
    })
    await rotate.press('Enter')
    const rotation = page.getByRole('dialog', { name: en.dali.rotate })
    await expect(rotation).toContainText(en.dali.confirmRotate.replace('{name}', credentialName))
    await rotation.getByRole('button', { name: en.dali.rotate, exact: true }).press('Enter')
    await expect(token).toHaveValue(rotatedToken)
    await page.goBack()
    await expect(page).toHaveURL(/\/settings\/system$/)
    await link.press('Enter')
    await expect(page.getByText(credentialName, { exact: true })).toBeVisible()
    await expect(token).toHaveCount(0)

    const revoke = page.getByRole('button', {
      name: actionFor(en.dali.actionFor, en.dali.revoke, credentialName),
      exact: true,
    })
    await revoke.press('Enter')
    const revocation = page.getByRole('dialog', { name: en.dali.revoke })
    await expect(revocation).toContainText(en.dali.confirmRevoke.replace('{name}', credentialName))
    await expect(revocation.getByRole('button', { name: en.common.cancel })).toBeFocused()
    await revocation.getByRole('button', { name: en.dali.revoke, exact: true }).press('Enter')
    await expect(page.getByText(en.dali.revoked, { exact: true })).toBeVisible()
    await expect(rotate).toHaveCount(0)
    await expect(revoke).toHaveCount(0)

    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    expect(storage).not.toContain(firstToken)
    expect(storage).not.toContain(rotatedToken)
  })

  test('Slovak category controls approve and withdraw only the selected category', async ({
    page,
  }) => {
    const { categoryWrites } = await mockSettingsApi(page, {
      role: 'ADMIN',
      locale: 'sk',
      enabled: true,
    })
    await page.goto('/settings/dali')
    await expect(page.locator('html')).toHaveAttribute('lang', 'sk')
    await expect(page.getByRole('heading', { name: sk.dali.categories })).toBeVisible()
    const parent = page
      .getByRole('listitem')
      .filter({ has: page.getByText('Potraviny', { exact: true }) })
    const child = page
      .getByRole('listitem')
      .filter({ has: page.getByText('Potraviny / Ovocie', { exact: true }) })

    await parent
      .getByRole('button', {
        name: actionFor(sk.dali.actionFor, sk.dali.approve, 'Potraviny'),
        exact: true,
      })
      .click()
    const approval = page.getByRole('dialog', { name: sk.dali.approve })
    await expect(approval).toContainText(sk.dali.confirmApprove.replace('{name}', 'Potraviny'))
    await approval.getByRole('button', { name: sk.dali.approve, exact: true }).click()
    await expect(parent.getByText(sk.dali.approved, { exact: true })).toBeVisible()
    await expect(child.getByText(sk.dali.unapproved, { exact: true })).toBeVisible()

    await parent
      .getByRole('button', {
        name: actionFor(sk.dali.actionFor, sk.dali.withdraw, 'Potraviny'),
        exact: true,
      })
      .click()
    const withdrawal = page.getByRole('dialog', { name: sk.dali.withdraw })
    await withdrawal.getByRole('button', { name: sk.dali.withdraw, exact: true }).click()
    await expect(parent.getByText(sk.dali.unapproved, { exact: true })).toBeVisible()
    expect(categoryWrites).toEqual([
      { id: parentId, approved: true },
      { id: parentId, approved: false },
    ])
  })

  test('an adult cannot discover or enter the administrator settings', async ({ page }) => {
    const { managementRequests } = await mockSettingsApi(page, {
      role: 'ADULT',
      locale: 'en',
      enabled: true,
    })
    await page.goto('/settings/password')
    await expect(page.getByRole('heading', { name: en.nav.settings, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: en.dali.title, exact: true })).toHaveCount(0)
    await page.goto('/settings/dali')
    await expect(page).toHaveURL(new URL('/', page.url()).href)
    expect(managementRequests).toEqual([])
  })

  test('an administrator cannot discover or enter disabled DALI settings', async ({ page }) => {
    const { managementRequests } = await mockSettingsApi(page, {
      role: 'ADMIN',
      locale: 'en',
      enabled: false,
    })
    await page.goto('/settings/dali')
    await expect(page).toHaveURL(/\/settings\/system$/)
    await expect(page.getByRole('heading', { name: en.settings.failedJobs })).toBeVisible()
    await expect(page.getByRole('link', { name: en.dali.title, exact: true })).toHaveCount(0)
    expect(managementRequests).toContain(`GET ${servicePath}`)
    expect(managementRequests.every((request) => request === `GET ${servicePath}`)).toBe(true)
  })
})
