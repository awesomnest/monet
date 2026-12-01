<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus } from '@lucide/vue'
import { api } from '@/api/client'
import {
  ACCOUNT_ACCESS, ACCOUNT_TYPES, CURRENCIES, type Account, type AccountAccess, type AccountLabel,
  type AccountType, type Currency, type Person,
} from '@/api/types'
import AccountBalanceDialog from '@/components/AccountBalanceDialog.vue'
import AccountIncomeSources from '@/components/AccountIncomeSources.vue'
import AccountPaymentInstruments from '@/components/AccountPaymentInstruments.vue'
import CreditCardPaymentDialog from '@/components/CreditCardPaymentDialog.vue'
import LoanPaymentDialog from '@/components/LoanPaymentDialog.vue'
import StatementImportDialog from '@/components/StatementImportDialog.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiMultiPicker from '@/components/ui/UiMultiPicker.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'
import { formatMoney, moneyCents, todayIso, toApiAmount, toApiSignedAmount } from '@/utils/money'

defineProps<{ embedded?: boolean }>()
const auth = useAuthStore()
const { t, locale } = useI18n()
type Owner = Pick<Person, 'id' | 'name' | 'userId'>
type Recovery = { id: string; name?: string; othersAccess: AccountAccess; archivedAt: string | null; updatedAt: string }

const accounts = ref<(Account | AccountLabel)[]>([])
const people = ref<Person[]>([])
const owners = ref<Owner[]>([])
const recovery = ref<Recovery[]>([])
const showArchived = ref(false)
const loading = ref(false)
let loadRequest = 0
const error = ref('')
const dialog = ref(false)
const saving = ref(false)
const archiving = ref<string | null>(null)
const formError = ref('')
const reconciling = ref<Account | null>(null)
const payingStatement = ref<Account | null>(null)
const payingLoan = ref<Account | null>(null)
const importingAccount = ref<Account | null>(null)
const editing = ref<Account | null>(null)
const recovering = ref<Recovery | null>(null)
const recoveryOwner = ref<string | null>(null)
const readableAccounts = computed(() => accounts.value.filter((item): item is Account => item.access !== 'SEE'))

function creditCardStatus(account: Account): string {
  if (account.balance.startsWith('-')) {
    return t('accounts.creditCard.amountOwed', { amount: formatMoney(account.balance.slice(1), account.currency, locale.value) })
  }
  if (/^0+(?:\.0+)?$/.test(account.balance)) {
    return t('accounts.creditCard.settled')
  }
  return t('accounts.creditCard.cardCredit', { amount: formatMoney(account.balance, account.currency, locale.value) })
}

function loanStatus(account: Account): string {
  if (account.balance.startsWith('-')) {
    return t('accounts.loan.remainingPrincipal', { amount: formatMoney(account.balance.slice(1), account.currency, locale.value) })
  }
  return t('accounts.loan.paidOff')
}

function loanProgressPct(account: Account): number | null {
  const original = account.loan?.originalPrincipal ? moneyCents(account.loan.originalPrincipal) : null
  if (!original || original <= 0n) return null
  const remaining = account.balance.startsWith('-') ? (moneyCents(account.balance.slice(1)) ?? 0n) : 0n
  const paid = original > remaining ? original - remaining : 0n
  return Number((paid * 100n) / original)
}

function loanMeta(account: Account): string {
  const loan = account.loan
  if (!loan) return ''
  return [
    loan.lenderName,
    loan.interestRatePct ? `${loan.interestRatePct}%` : null,
    loan.maturityDate ? t('accounts.loan.untilDate', { date: loan.maturityDate }) : null,
  ].filter(Boolean).join(' · ')
}

function blank() {
  const owner = owners.value.find(({ userId }) => userId === auth.user?.id)
  return {
    name: '', type: 'BANK' as AccountType, currency: 'EUR' as Currency, openingBalance: '0', openingDate: todayIso(),
    ownerPersonIds: owner ? [owner.id] : [], othersAccess: 'WRITE' as AccountAccess, transferLabel: '', defaultAffectsBalance: true,
    lenderName: '', originalPrincipal: '', interestRatePct: '', maturityDate: '', monthlyPayment: '',
  }
}
const form = ref(blank())
const ownerOptions = computed(() => [
  ...owners.value,
  ...people.value.filter((person) => form.value.ownerPersonIds.includes(person.id) && !owners.value.some(({ id }) => id === person.id)),
])
const canSave = computed(() => Boolean(
  form.value.name?.trim() && toApiSignedAmount(form.value.openingBalance ?? '') !== null && form.value.openingDate &&
  form.value.ownerPersonIds.some((id) => owners.value.some((owner) => owner.id === id)),
))
const impactChoices = computed(() => [{ title: t('common.yes'), value: true }, { title: t('balance.recordOnly'), value: false }])

async function load(): Promise<void> {
  const request = ++loadRequest
  loading.value = true
  error.value = ''
  try {
    const [list, persons, eligible, orphaned] = await Promise.all([
      api<(Account | AccountLabel)[]>('GET', `/accounts${showArchived.value ? '?includeArchived=true' : ''}`),
      api<Person[]>('GET', '/persons'),
      api<Owner[]>('GET', '/accounts/owner-options'),
      auth.isAdmin ? api<Recovery[]>('GET', '/accounts/recovery') : Promise.resolve([]),
    ])
    if (request !== loadRequest) return
    accounts.value = list
    people.value = persons
    owners.value = eligible
    recovery.value = orphaned
  } catch (e) {
    if (request === loadRequest) error.value = errorText(e, t)
  } finally {
    if (request === loadRequest) loading.value = false
  }
}

function edit(account: Account | null = null): void {
  editing.value = account
  form.value = account ? {
    name: account.name, type: account.type, currency: account.currency, openingBalance: account.openingBalance,
    openingDate: account.openingDate, ownerPersonIds: account.ownerPersonIds ?? [], othersAccess: account.othersAccess ?? 'WRITE',
    transferLabel: account.transferLabel ?? '', defaultAffectsBalance: account.defaultAffectsBalance ?? true,
    lenderName: account.loan?.lenderName ?? '',
    originalPrincipal: account.loan?.originalPrincipal ?? '',
    interestRatePct: account.loan?.interestRatePct ?? '',
    maturityDate: account.loan?.maturityDate ?? '',
    monthlyPayment: account.loan?.monthlyPayment ?? '',
  } : blank()
  formError.value = ''
  dialog.value = true
}

async function save(): Promise<void> {
  if (!canSave.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    const account = editing.value
    const {
      name, type, currency, openingBalance, openingDate, ownerPersonIds, othersAccess, transferLabel, defaultAffectsBalance,
      lenderName, originalPrincipal, interestRatePct, maturityDate, monthlyPayment,
    } = form.value
    const loan = type === 'LOAN'
      ? {
          lenderName: lenderName.trim() || null,
          originalPrincipal: originalPrincipal.trim() ? toApiAmount(originalPrincipal) : null,
          interestRatePct: interestRatePct.trim() ? interestRatePct.trim().replace(',', '.') : null,
          maturityDate: maturityDate.trim() || null,
          monthlyPayment: monthlyPayment.trim() ? toApiAmount(monthlyPayment) : null,
        }
      : undefined
    const settings = {
      name: name.trim(), ownerPersonIds, othersAccess, defaultAffectsBalance, transferLabel: transferLabel?.trim() || null,
      ...(loan ? { loan } : {}),
    }
    if (account) await api('PUT', `/accounts/${account.id}`, { ...settings, openingBalance: toApiSignedAmount(openingBalance), openingDate, updatedAt: account.updatedAt })
    else await api('POST', '/accounts', { ...settings, type, currency, openingBalance: toApiSignedAmount(openingBalance), openingDate })
    dialog.value = false
    await load()
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

async function archive(account: Account): Promise<void> {
  if (archiving.value) return
  archiving.value = account.id
  error.value = ''
  try {
    await api('PUT', `/accounts/${account.id}`, { archived: !account.archived, updatedAt: account.updatedAt })
    await load()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    archiving.value = null
  }
}

async function recover(action: 'SHARE' | 'ARCHIVE' | 'ASSIGN_OWNER'): Promise<void> {
  if (!recovering.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('POST', `/accounts/${recovering.value.id}/recover`, {
      action, updatedAt: recovering.value.updatedAt,
      ...(action === 'ASSIGN_OWNER' ? { ownerPersonId: recoveryOwner.value } : {}),
    })
    recovering.value = null
    await load()
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

const ownerNames = (account: Account) => account.ownerPersonIds?.flatMap((id) => people.value.filter((person) => person.id === id).map(({ name }) => name)).join(', ')
onMounted(load)
</script>

<template>
  <section class="monet-workspace accounts-screen">
    <header class="monet-toolbar">
      <component :is="embedded ? 'h2' : 'h1'">{{ t('accounts.title') }}</component>
      <div class="monet-actions">
        <label class="monet-check"><input v-model="showArchived" type="checkbox" @change="load" />{{ t('accounts.showArchived') }}</label>
        <button type="button" class="monet-button monet-button--primary" @click="edit()">
          <Plus :size="18" aria-hidden="true" />{{ t('accounts.new') }}
        </button>
      </div>
    </header>
    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
    <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>
    <p v-else-if="!accounts.length && !error" class="monet-notice">{{ t('common.empty') }}</p>

    <ul class="accounts-list" role="list" :aria-busy="loading">
      <li v-for="account in accounts" :key="account.id" class="account-card">
        <h3>{{ account.name }}</h3>
        <p class="monet-muted">{{ t('accounts.types.' + account.type) }}</p>
        <template v-if="account.access !== 'SEE'">
          <p class="account-balance monet-number">{{ formatMoney(account.balance, account.currency, locale) }}</p>
          <p v-if="account.type === 'CREDIT_CARD'" class="monet-muted monet-number">{{ creditCardStatus(account) }}</p>
          <p v-if="account.type === 'LOAN'" class="monet-muted monet-number">
            {{ loanStatus(account) }}
            <span v-if="loanProgressPct(account) !== null"> · {{ t('accounts.loan.paidProgress', { pct: loanProgressPct(account) }) }}</span>
          </p>
          <p v-if="account.type === 'LOAN' && loanMeta(account)" class="monet-muted">{{ loanMeta(account) }}</p>
          <p v-if="account.type === 'INVESTMENT' && account.investedAmount != null && account.unrealizedGain != null" class="monet-muted monet-number">
            {{ t('accounts.investment.invested', { amount: formatMoney(account.investedAmount, account.currency, locale) }) }} ·
            {{ t('accounts.investment.unrealizedGain', { amount: formatMoney(account.unrealizedGain, account.currency, locale) }) }}
          </p>
          <p v-if="ownerNames(account)">{{ ownerNames(account) }}</p>
          <p v-if="account.access || account.archived" class="monet-muted">
            {{ account.access ? t('accounts.access.' + account.access) : '' }}
            <span v-if="account.archived">{{ account.access ? ' · ' : '' }}{{ t('accounts.archived') }}</span>
          </p>
          <div class="monet-actions account-actions">
            <button
              v-if="account.type === 'CREDIT_CARD' && !account.archived && account.access === 'WRITE'"
              type="button"
              class="monet-button monet-button--primary"
              @click="payingStatement = account"
            >
              {{ t('accounts.creditCard.payStatement') }}
            </button>
            <button
              v-if="account.type === 'LOAN' && !account.archived && account.access === 'WRITE'"
              type="button"
              class="monet-button monet-button--primary"
              @click="payingLoan = account"
            >
              {{ t('accounts.loan.recordPayment') }}
            </button>
            <button type="button" class="monet-button" @click="reconciling = account">
              {{
                t(
                  account.access === 'WRITE'
                    ? (account.type === 'INVESTMENT' ? 'balance.updateValuation' : 'balance.set')
                    : (account.type === 'INVESTMENT' ? 'balance.valuationHistory' : 'balance.history'),
                )
              }}
            </button>
            <button
              v-if="account.access === 'WRITE' && !account.archived"
              type="button"
              class="monet-button"
              @click="importingAccount = account"
            >
              {{ t('statementImport.button') }}
            </button>
            <AccountIncomeSources v-if="account.canManage" :account="account" />
            <AccountPaymentInstruments
              v-if="account.canManage && (account.type === 'BANK' || account.type === 'CREDIT_CARD')"
              :account="account"
              :persons="people"
            />
            <button v-if="account.canManage" type="button" class="monet-button" @click="edit(account)">{{ t('common.edit') }}</button>
            <button v-if="account.canManage" type="button" class="monet-button" :disabled="Boolean(archiving)" :aria-busy="archiving === account.id"
              @click="archive(account)">{{ t(account.archived ? 'accounts.unarchive' : 'accounts.archive') }}</button>
          </div>
        </template>
        <p v-else class="monet-muted">{{ t('accounts.access.SEE') }}</p>
      </li>
    </ul>

    <section v-if="recovery.length" class="monet-stack">
      <h2>{{ t('accounts.recovery') }}</h2>
      <ul class="recovery-list" role="list">
        <li v-for="account in recovery" :key="account.id">
          <button type="button" class="monet-button" @click="recovering = account; recoveryOwner = null; formError = ''">
            {{ account.name ?? t('accounts.private', { id: account.id.slice(-6) }) }}
            <small class="monet-muted">{{ t('accounts.access.' + account.othersAccess) }}</small>
          </button>
        </li>
      </ul>
    </section>
  </section>

  <AccountBalanceDialog v-if="reconciling" :account="reconciling" @closed="reconciling = null" @updated="load" />
  <CreditCardPaymentDialog
    v-if="payingStatement"
    :account="payingStatement"
    :bank-accounts="readableAccounts"
    @closed="payingStatement = null"
    @updated="load"
  />
  <LoanPaymentDialog
    v-if="payingLoan"
    :account="payingLoan"
    :accounts="readableAccounts"
    @closed="payingLoan = null"
    @updated="load"
  />
  <StatementImportDialog
    v-if="importingAccount"
    :accounts="readableAccounts"
    :initial-account-id="importingAccount.id"
    @closed="importingAccount = null"
    @imported="load"
  />

  <UiDialog :model-value="Boolean(recovering)" :title="t('accounts.recovery')" placement="editor" :busy="saving"
    @update:model-value="recovering = null">
    <div v-if="recovering" class="monet-form">
      <p>{{ recovering.name ?? t('accounts.private', { id: recovering.id.slice(-6) }) }}</p>
      <UiPicker v-if="recovering.othersAccess === 'WRITE'" v-model="recoveryOwner"
        :items="owners.map(({ id, name }) => ({ value: id, title: name }))" :label="t('accounts.owner')" />
      <p v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="saving" @click="recovering = null">{{ t('common.cancel') }}</button>
        <button v-if="!recovering.archivedAt" type="button" class="monet-button" :disabled="saving" @click="recover('ARCHIVE')">
          {{ t('accounts.archive') }}
        </button>
        <button v-if="recovering.othersAccess !== 'WRITE'" type="button" class="monet-button monet-button--primary"
          :disabled="saving" :aria-busy="saving" @click="recover('SHARE')">{{ t('accounts.recoverWrite') }}</button>
        <button v-else type="button" class="monet-button monet-button--primary" :disabled="saving || !recoveryOwner"
          :aria-busy="saving" @click="recover('ASSIGN_OWNER')">{{ t('accounts.assignOwner') }}</button>
      </footer>
    </div>
  </UiDialog>

  <UiDialog v-model="dialog" :title="t(editing ? 'common.edit' : 'accounts.new')" placement="editor" :busy="saving">
    <form class="monet-form" @submit.prevent="save">
      <UiInput v-model="form.name" :label="t('accounts.name')" maxlength="100" autofocus />
      <div v-if="!editing" class="monet-form__grid">
        <UiSelect v-model="form.type" :items="ACCOUNT_TYPES.map((value) => ({ title: t('accounts.types.' + value), value }))" :label="t('accounts.type')" />
        <UiSelect v-model="form.currency" :items="CURRENCIES.map((value) => ({ title: value, value }))" :label="t('accounts.currency')" />
      </div>
      <div class="monet-form__grid">
        <UiInput
          v-model="form.openingBalance"
          :label="t('accounts.openingBalance')"
          :hint="form.type === 'CREDIT_CARD' ? t('accounts.creditCard.openingHint') : form.type === 'LOAN' ? t('accounts.loan.openingHint') : undefined"
          inputmode="decimal"
        />
        <UiInput v-model="form.openingDate" :label="t('accounts.openingDate')" type="date" />
      </div>
      <template v-if="form.type === 'LOAN'">
        <div class="monet-form__grid">
          <UiInput v-model="form.lenderName" :label="t('accounts.loan.lenderName')" maxlength="100" />
          <UiInput v-model="form.originalPrincipal" :label="t('accounts.loan.originalPrincipal')" inputmode="decimal" />
        </div>
        <div class="monet-form__grid">
          <UiInput v-model="form.interestRatePct" :label="t('accounts.loan.interestRatePct')" inputmode="decimal" />
          <UiInput v-model="form.monthlyPayment" :label="t('accounts.loan.monthlyPayment')" inputmode="decimal" />
        </div>
        <UiInput v-model="form.maturityDate" :label="t('accounts.loan.maturityDate')" type="date" />
      </template>
      <UiSelect v-model="form.defaultAffectsBalance" :label="t('balance.change')" :items="impactChoices" />
      <UiMultiPicker v-model="form.ownerPersonIds" :items="ownerOptions" :label="t('accounts.owners')" :hint="t('accounts.eligibleOwner')" />
      <UiSelect v-model="form.othersAccess" :items="ACCOUNT_ACCESS.map((value) => ({ title: t('accounts.access.' + value), value }))"
        :label="t('accounts.othersAccess')" />
      <UiInput v-model="form.transferLabel" :label="t('accounts.transferLabel')" maxlength="100" />
      <p v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="saving" @click="dialog = false">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving || !canSave" :aria-busy="saving">{{ t('common.save') }}</button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.accounts-screen { display: grid; gap: 1rem; }
.accounts-screen .monet-toolbar { margin: 0; }
.accounts-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 0.75rem; }
.account-card { display: grid; align-content: start; gap: 0.35rem; border: 1px solid var(--monet-divider); padding: 0.875rem; background: var(--monet-surface); }
.account-card h3 { font-size: 1.125rem; line-height: 1.3; }
.account-balance { font-size: 1.35rem; font-weight: 700; }
.account-actions { margin-block-start: 0.5rem; }
.recovery-list { display: grid; gap: 0.5rem; }
.recovery-list button { justify-content: space-between; flex-wrap: wrap; width: 100%; text-align: start; }
</style>
