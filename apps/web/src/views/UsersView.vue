<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { X, Plus, Pencil, KeyRound, Trash2 } from '@lucide/vue'
import { TabsList, TabsTrigger, TabsContent, TabsRoot } from 'reka-ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { ManagedUser, Person, Role } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const auth = useAuthStore()
const { t } = useI18n()
const ROLES: Role[] = ['ADMIN', 'ADULT', 'CHILD']
const LOCALES = [{ title: 'Slovenčina', value: 'sk' }, { title: 'English', value: 'en' }]
const props = defineProps<{ section?: 'users' | 'persons' }>()

const tab = ref<'users' | 'persons'>('users')
const visibleTab = computed(() => props.section ?? tab.value)
const users = ref<ManagedUser[]>([])
const persons = ref<Person[]>([])
const error = ref('')
const notice = ref('')

const userDialog = ref(false)
const personDialog = ref(false)
const editingUser = ref<ManagedUser | null>(null)
const editingPerson = ref<Person | null>(null)
const passwordTarget = ref<ManagedUser | null>(null)
const saving = ref(false)
const formError = ref('')

const userForm = ref({
  email: '', credential: '', role: 'ADULT' as Role, locale: 'sk', isActive: true,
  personId: null as string | null, personName: '',
})
const personName = ref('')
const personActive = ref(true)
const newCredential = ref('')

const freePersons = computed(() => persons.value.filter((p) => !p.userId && p.isActive))
const roleOptions = computed(() => ROLES.map((role) => ({ title: t(`roles.${role}`), value: role })))
const userValid = computed(() => Boolean(editingUser.value) ||
  (userForm.value.email.includes('@') && userForm.value.credential.length >= 12))

async function load(): Promise<void> {
  error.value = ''
  try {
    const [u, p] = await Promise.all([auth.isAdmin ? api<ManagedUser[]>('GET', '/users') : Promise.resolve([]), api<Person[]>('GET', '/persons')])
    users.value = u
    persons.value = p
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function run(action: () => Promise<unknown>, close?: () => void): Promise<void> {
  if (saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await action()
    close?.()
    await load()
  } catch (e) {
    formError.value = errorText(e, t)
    error.value = formError.value
  } finally {
    saving.value = false
  }
}

function openUser(user: ManagedUser | null = null): void {
  editingUser.value = user
  userForm.value = {
    email: user?.email ?? '',
    credential: '',
    role: user?.role ?? 'ADULT',
    locale: user?.locale ?? 'sk',
    isActive: user?.isActive ?? true,
    personId: null,
    personName: '',
  }
  formError.value = ''
  userDialog.value = true
}

async function saveUser(): Promise<void> {
  if (!userValid.value) return
  const user = editingUser.value
  const { email, credential, role, locale, isActive, personId, personName } = userForm.value
  if (user) {
    const changes = {
      ...(role !== user.role ? { role } : {}),
      ...(locale !== user.locale ? { locale } : {}),
      ...(isActive !== user.isActive ? { isActive } : {}),
    }
    if (!Object.keys(changes).length) {
      userDialog.value = false
      return
    }
    await run(() => api('PUT', `/users/${user.id}`, changes), () => (userDialog.value = false))
  } else {
    await run(
      () => api('POST', '/users', {
        email: email.trim(), password: credential, role, locale,
        ...(personId ? { personId } : {}),
        ...(!personId && personName.trim() ? { personName: personName.trim() } : {}),
      }),
      () => {
        userDialog.value = false
        userForm.value.credential = ''
      },
    )
  }
}

function openPassword(u: ManagedUser): void {
  passwordTarget.value = u
  newCredential.value = ''
  formError.value = ''
}

const setPassword = (): Promise<void> =>
  run(
    async () => {
      await api('POST', `/users/${passwordTarget.value!.id}/password`, { password: newCredential.value })
      notice.value = t('users.passwordSet')
    },
    () => (passwordTarget.value = null),
  )

function openPerson(person: Person | null = null): void {
  editingPerson.value = person
  personName.value = person?.name ?? ''
  personActive.value = person?.isActive ?? true
  formError.value = ''
  personDialog.value = true
}

async function savePerson(): Promise<void> {
  const name = personName.value.trim()
  if (!name) return
  const person = editingPerson.value
  const isActive = personActive.value
  if (person) {
    const changes = {
      ...(name !== person.name ? { name } : {}),
      ...(isActive !== person.isActive ? { isActive } : {}),
    }
    if (!Object.keys(changes).length) {
      personDialog.value = false
      return
    }
    await run(() => api('PUT', `/persons/${person.id}`, changes), () => (personDialog.value = false))
  } else {
    await run(() => api('POST', '/persons', { name }), () => (personDialog.value = false))
  }
}

const deletePersonTarget = ref<Person | null>(null)
function openDeletePerson(person: Person): void {
  formError.value = ''
  deletePersonTarget.value = person
}

const deletePerson = (): Promise<void> =>
  run(
    () => api('DELETE', `/persons/${deletePersonTarget.value!.id}`),
    () => (deletePersonTarget.value = null),
  )

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <h1 v-if="!section" class="monet-after">{{ t('users.title') }}</h1>
    <div
      v-if="error"
      class="monet-after monet-notice monet-notice--error monet-notice--dismissible"
      role="alert"
    >
      {{ error }}
      <button
        type="button"
        class="monet-icon-button monet-button--quiet"
        :aria-label="t('common.close')"
        @click="error = ''"
      >
        <X :size="18" aria-hidden="true" />
      </button>
    </div>
    <div
      v-if="notice"
      class="monet-after monet-notice monet-notice--success monet-notice--dismissible"
      role="status"
    >
      {{ notice }}
      <button
        type="button"
        class="monet-icon-button monet-button--quiet"
        :aria-label="t('common.close')"
        @click="notice = ''"
      >
        <X :size="18" aria-hidden="true" />
      </button>
    </div>
    <TabsRoot
      :model-value="visibleTab"
      @update:model-value="tab = $event === 'users' ? 'users' : 'persons'"
      class="monet-stack"
    >
      <TabsList v-if="!section" class="monet-tabs" :aria-label="t('users.title')">
        <TabsTrigger value="users" class="monet-button monet-button--quiet">
          {{ t('users.usersTab') }}
        </TabsTrigger>
        <TabsTrigger value="persons" class="monet-button monet-button--quiet">
          {{ t('users.personsTab') }}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="users" class="monet-stack">
        <div class="monet-actions monet-after">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="openUser()" type="button" class="monet-button monet-button--primary">
            <Plus :size="18" aria-hidden="true" />
            {{ t('users.newUser') }}
          </button>
        </div>
        <div class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('users.title')">
          <table class="monet-table">
            <thead>
              <tr>
                <th>{{ t('users.email') }}</th>
                <th>{{ t('users.person') }}</th>
                <th>{{ t('users.role') }}</th>
                <th>{{ t('users.locale') }}</th>
                <th>{{ t('users.active') }}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in users" :key="u.id">
                <td>
                  {{ u.email }}
                  <span v-if="u.mustChangePassword" class="monet-inset-start monet-status">
                    {{ t('users.mustChange') }}
                  </span>
                </td>
                <td>{{ u.person?.name ?? t('common.none') }}</td>
                <td>{{ t(`roles.${u.role}`) }}</td>
                <td>{{ LOCALES.find((option) => option.value === u.locale)?.title }}</td>
                <td>{{ t(u.isActive ? 'users.active' : 'users.inactive') }}</td>
                <td class="monet-align-end">
                  <button
                    :title="t('common.edit')"
                    :aria-label="t('users.editUser', { email: u.email })"
                    @click="openUser(u)"
                    type="button"
                    class="monet-icon-button monet-button--quiet"
                  >
                    <Pencil :size="18" aria-hidden="true" />
                  </button>
                  <button
                    :title="t('users.setPassword')"
                    :aria-label="t('users.setPassword')"
                    @click="openPassword(u)"
                    type="button"
                    class="monet-icon-button monet-button--quiet"
                  >
                    <KeyRound :size="18" aria-hidden="true" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </TabsContent>
      <TabsContent value="persons" class="monet-stack">
        <div v-if="auth.isAdmin" class="monet-actions monet-after">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="openPerson()" type="button" class="monet-button monet-button--primary">
            <Plus :size="18" aria-hidden="true" />
            {{ t('users.newPerson') }}
          </button>
        </div>
        <div class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('users.title')">
          <table class="monet-table">
            <thead>
              <tr>
                <th>{{ t('users.name') }}</th>
                <th scope="col">{{ t('users.person') }}</th>
                <th scope="col">{{ t('users.active') }}</th>
                <th v-if="auth.isAdmin" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in persons" :key="p.id">
                <td>{{ p.name }}</td>
                <td>{{ p.userId ? t('users.linked') : t('common.none') }}</td>
                <td>{{ t(p.isActive ? 'users.active' : 'users.inactive') }}</td>
                <td v-if="auth.isAdmin" class="monet-align-end">
                  <button
                    :title="t('common.edit')"
                    :aria-label="t('users.editPerson', { name: p.name })"
                    @click="openPerson(p)"
                    type="button"
                    class="monet-icon-button monet-button--quiet"
                  >
                    <Pencil :size="18" aria-hidden="true" />
                  </button>
                  <button
                    :title="t('common.delete')"
                    :aria-label="t('common.delete')"
                    @click="openDeletePerson(p)"
                    type="button"
                    class="monet-icon-button monet-button--quiet monet-button--danger"
                  >
                    <Trash2 :size="18" aria-hidden="true" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </TabsContent>
    </TabsRoot>
    <UiDialog
      v-model="userDialog"
      :title="editingUser ? t('users.editUser', { email: editingUser.email }) : t('users.newUser')"
      placement="editor"
      :busy="saving"
    >
      <form @submit.prevent="saveUser" class="monet-form">
        <div class="monet-stack">
          <template v-if="!editingUser">
            <UiInput
              v-model="userForm.email"
              :label="t('users.email')"
              type="email"
              maxlength="254"
              autocomplete="off"
              autofocus
            />
            <UiInput
              v-model="userForm.credential"
              :label="t('users.credential')"
              type="password"
              maxlength="256"
              autocomplete="new-password"
            />
          </template>
          <UiSelect v-model="userForm.role" :label="t('users.role')" :items="roleOptions" />
          <UiSelect v-model="userForm.locale" :label="t('users.locale')" :items="LOCALES" />
          <label v-if="editingUser" class="monet-check">
            <input type="checkbox" v-model="userForm.isActive" />
            {{ t('users.active') }}
          </label>
          <template v-else>
            <UiSelect
              v-model="userForm.personId"
              :label="`${t('users.person')} (${t('common.optional')})`"
              :disabled="freePersons.length === 0"
              :hint="freePersons.length === 0 ? t('common.noFreePersons') : ''"
              :items="freePersons.map((p) => ({ title: p.name, value: p.id }))"
              :empty="t('common.none')"
            />
            <UiInput
              v-if="!userForm.personId"
              v-model="userForm.personName"
              :label="`${t('users.personName')} (${t('common.optional')})`"
              maxlength="100"
            />
          </template>
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="userDialog = false" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="!userValid || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
    <UiDialog
      :model-value="passwordTarget !== null"
      @update:model-value="passwordTarget = null"
      :title="t('users.setPassword')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <p class="monet-muted">{{ passwordTarget?.email }}</p>
        <div class="monet-stack">
          <UiInput
            v-model="newCredential"
            :label="t('users.credential')"
            type="password"
            autocomplete="new-password"
            autofocus
          />
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="passwordTarget = null" type="button" class="monet-button">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="setPassword"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="newCredential.length < 12 || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </div>
    </UiDialog>
    <UiDialog
      :model-value="deletePersonTarget !== null"
      @update:model-value="deletePersonTarget = null"
      :title="t('common.delete')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <p>{{ t('users.deletePersonConfirm', { name: deletePersonTarget?.name }) }}</p>
          <div v-if="formError" class="monet-before monet-notice monet-notice--error" role="alert">
            {{ formError }}
          </div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="deletePersonTarget = null" type="button" class="monet-button">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="deletePerson"
            type="button"
            class="monet-button monet-button--danger"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('common.delete') }}
          </button>
        </footer>
      </div>
    </UiDialog>
    <UiDialog
      v-model="personDialog"
      :title="editingPerson ? t('users.editPerson', { name: editingPerson.name }) : t('users.newPerson')"
      placement="editor"
      :busy="saving"
    >
      <form @submit.prevent="savePerson" class="monet-form">
        <div class="monet-stack">
          <UiInput v-model="personName" :label="t('users.name')" maxlength="100" autofocus />
          <label v-if="editingPerson" class="monet-check">
            <input type="checkbox" v-model="personActive" />
            {{ t('users.active') }}
          </label>
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="personDialog = false" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="personName.trim() === '' || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
  </section>
</template>
