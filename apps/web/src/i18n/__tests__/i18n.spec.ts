import { describe, expect, it } from 'vitest'
import { i18n } from '../index'
import en from '../en'
import sk from '../sk'

const keys = (o: Record<string, unknown>, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
  )

describe('i18n', () => {
  it('has the same keys in Slovak and English', () => {
    expect(keys(sk).sort()).toEqual(keys(en).sort())
  })

  it('localizes the shared table pagination in both languages', () => {
    const { t, locale } = i18n.global
    const saved = locale.value
    try {
      locale.value = 'sk'
      expect(t('transactions.pageOf', { page: 1, pages: 3 })).toMatch(/1.*3/)
      expect(t('transactions.nextPage')).toBe(sk.transactions.nextPage)
      locale.value = 'en'
      expect(t('transactions.pageOf', { page: 1, pages: 3 })).toBe('Page 1 of 3')
    } finally {
      locale.value = saved
    }
  })
})
