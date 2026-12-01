/** Maps an API or network failure to a translated message. The server only sends generic codes. */
export function errorText(e: unknown, t: (key: string, named?: Record<string, unknown>) => string): string {
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'network'
  const seconds =
    e && typeof e === 'object' && 'retryAfterSeconds' in e ? (e as { retryAfterSeconds?: number }).retryAfterSeconds : undefined
  const key = `errors.${code}`
  const text = t(key, { seconds: seconds ?? '' })
  return text === key ? t('errors.ERROR') : text
}
