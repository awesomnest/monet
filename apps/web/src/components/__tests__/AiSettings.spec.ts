import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import AiSettings from '../AiSettings.vue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>() }))
vi.mock('@/api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/client')>(), api }))

beforeEach(() => {
  api.mockReset()
})

it('keeps the password field blank after saving and sends a removal only when selected', async () => {
  const settings = {
    aiProvider: 'OPENAI',
    aiModel: 'example-model',
    aiBatchSize: 100,
    aiRetryIntervalMinutes: 60,
    aiReady: true,
    updatedAt: 'revision',
  }
  const withKey = { ...settings, aiApiKeySource: 'saved' }
  api.mockResolvedValueOnce(settings).mockResolvedValueOnce(withKey).mockResolvedValueOnce(withKey)
    .mockResolvedValueOnce({ ...settings, aiReady: false })
  const wrapper = mount(AiSettings, {
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })] },
  })

  try {
    await flushPromises()
    const key = wrapper.get<HTMLInputElement>('input[type="password"]')
    const save = async () => {
      await wrapper.get('form').trigger('submit')
      await flushPromises()
    }
    expect(key.element.value).toBe('')
    await key.setValue('fixture-key')
    await save()
    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', expect.objectContaining({ aiApiKey: 'fixture-key' }))
    expect(key.element.value).toBe('')
    await save()
    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', {
      aiProvider: 'OPENAI',
      aiModel: 'example-model',
      aiEndpoint: null,
      aiBatchSize: 100,
      aiRetryIntervalMinutes: 60,
      updatedAt: 'revision',
    })
    await wrapper.get<HTMLInputElement>('input[type="checkbox"]').setValue(true)
    await save()
    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', expect.objectContaining({ aiApiKey: null }))
  } finally {
    wrapper.unmount()
  }
})

it('saves comma-separated models, batch size, disabled retry interval, displays per-model test results, and checks Inbox', async () => {
  const initial = {
    aiProvider: 'GEMINI',
    aiModel: 'gemini-2.5-flash, gemini-2.5-flash-lite',
    aiBatchSize: 50,
    aiRetryIntervalMinutes: 0,
    aiReady: true,
    updatedAt: 'rev-1',
  }
  api
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({
      ok: true,
      models: [
        { model: 'gemini-2.5-flash', ok: false, error: 'AI_PROVIDER_UNAVAILABLE' },
        { model: 'gemini-2.5-flash-lite', ok: true },
      ],
    })
    .mockResolvedValueOnce({ queued: 7 })
    .mockResolvedValueOnce({ ...initial, aiBatchSize: 80, aiRetryIntervalMinutes: 0, updatedAt: 'rev-2' })

  const wrapper = mount(AiSettings, {
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })] },
  })

  try {
    await flushPromises()
    const buttons = wrapper.findAll('button')
    const testButton = buttons.find((button) => button.text().includes('Test connection'))!
    await testButton.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('1 of 2 models succeeded.')
    expect(wrapper.text()).toContain('gemini-2.5-flash')
    expect(wrapper.text()).toContain('gemini-2.5-flash-lite')

    const checkButton = buttons.find((button) => button.text().includes('Check Inbox now'))!
    await checkButton.trigger('click')
    await flushPromises()
    expect(api).toHaveBeenCalledWith('POST', '/settings/ai/check-inbox')
    expect(wrapper.text()).toContain('Queued 7 unmapped items for AI suggestions.')

    const numberInputs = wrapper.findAll<HTMLInputElement>('input[inputmode="numeric"]')
    await numberInputs[0]!.setValue('80')
    await numberInputs[1]!.setValue('0')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', {
      aiProvider: 'GEMINI',
      aiModel: 'gemini-2.5-flash, gemini-2.5-flash-lite',
      aiEndpoint: null,
      aiBatchSize: 80,
      aiRetryIntervalMinutes: 0,
      updatedAt: 'rev-1',
    })
  } finally {
    wrapper.unmount()
  }
})

it('supports selecting and saving Groq without requiring an endpoint', async () => {
  api
    .mockResolvedValueOnce({ aiProvider: 'OFF', updatedAt: null })
    .mockResolvedValueOnce({
      aiProvider: 'GROQ',
      aiModel: 'llama-3.3-70b-versatile',
      aiBatchSize: 100,
      aiRetryIntervalMinutes: 60,
      aiApiKeySource: 'saved',
      aiReady: true,
      updatedAt: 'rev-groq',
    })

  const wrapper = mount(AiSettings, {
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })] },
  })

  try {
    await flushPromises()
    const select = wrapper.get<HTMLSelectElement>('select')
    expect(select.findAll('option').map((option) => option.element.value)).toContain('GROQ')
    await select.setValue('GROQ')
    await flushPromises()

    expect(wrapper.find('input[type="url"]').exists()).toBe(false)
    await wrapper.get<HTMLInputElement>('input[maxlength="500"]').setValue('llama-3.3-70b-versatile')
    await wrapper.get<HTMLInputElement>('input[type="password"]').setValue('gsk_test_key')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', {
      aiProvider: 'GROQ',
      aiModel: 'llama-3.3-70b-versatile',
      aiEndpoint: null,
      aiBatchSize: 100,
      aiRetryIntervalMinutes: 60,
      aiApiKey: 'gsk_test_key',
      updatedAt: null,
    })
  } finally {
    wrapper.unmount()
  }
})

it('sends non-default reasoning mode and catalogue language when changed', async () => {
  api
    .mockResolvedValueOnce({ aiProvider: 'OFF', updatedAt: null })
    .mockResolvedValueOnce({
      aiProvider: 'OPENAI',
      aiModel: 'gpt-4.1-mini',
      aiBatchSize: 100,
      aiRetryIntervalMinutes: 60,
      aiReasoningMode: 'FAST',
      aiCatalogueLanguage: 'EN',
      aiApiKeySource: 'saved',
      aiReady: true,
      updatedAt: 'rev-modes',
    })

  const wrapper = mount(AiSettings, {
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })] },
  })

  try {
    await flushPromises()
    const selects = wrapper.findAll('select')
    await selects[0]!.setValue('OPENAI')
    await flushPromises()

    const updatedSelects = wrapper.findAll('select')
    await updatedSelects[1]!.setValue('FAST')
    await updatedSelects[2]!.setValue('EN')
    await wrapper.get<HTMLInputElement>('input[maxlength="500"]').setValue('gpt-4.1-mini')
    await wrapper.get<HTMLInputElement>('input[type="password"]').setValue('sk-test')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api).toHaveBeenLastCalledWith('PUT', '/settings', {
      aiProvider: 'OPENAI',
      aiModel: 'gpt-4.1-mini',
      aiEndpoint: null,
      aiBatchSize: 100,
      aiRetryIntervalMinutes: 60,
      aiReasoningMode: 'FAST',
      aiCatalogueLanguage: 'EN',
      aiApiKey: 'sk-test',
      updatedAt: null,
    })
  } finally {
    wrapper.unmount()
  }
})

