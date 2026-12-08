import { createRouter, createWebHistory } from 'vue-router'
import { setSessionLostHandler } from '@/api/client'
import { useAuthStore } from '@/stores/auth'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    { path: '/bootstrap', name: 'bootstrap', component: () => import('@/views/BootstrapView.vue') },
    { path: '/password', name: 'password', component: () => import('@/views/PasswordView.vue') },
    { path: '/', name: 'home', component: () => import('@/views/HomeView.vue') },
    { path: '/reports', name: 'reports', component: () => import('@/components/reporting/ReportingPage.vue'), meta: { money: true } },
    { path: '/budgets', name: 'budgets', component: () => import('@/views/BudgetsView.vue'), meta: { money: true } },
    { path: '/transactions', name: 'transactions', component: () => import('@/views/TransactionsView.vue'), meta: { money: true } },
    {
      path: '/receipts',
      name: 'receipts',
      redirect: (to) => ({ name: 'transactions', query: { ...to.query, tab: 'unbooked' } }),
      meta: { money: true },
    },
    { path: '/receipts/batch/:jobId?', name: 'receipt-batch', component: () => import('@/views/ReceiptBatchView.vue'), props: true, meta: { money: true } },
    { path: '/accounts', name: 'accounts', redirect: { name: 'settings-accounts' } },
    { path: '/receipts/:id', name: 'receipt', component: () => import('@/views/ReceiptDetailView.vue'), meta: { money: true } },
    { path: '/inbox', name: 'inbox', component: () => import('@/views/InboxView.vue'), meta: { money: true } },
    { path: '/mapping', name: 'mapping', component: () => import('@/views/MappingView.vue'), meta: { money: true } },
    // Open to every role, including CHILD: uploading and requesting items on active shopping lists.
    { path: '/upload', name: 'upload', component: () => import('@/views/UploadView.vue'), meta: { upload: true } },
    { path: '/shopping', name: 'shopping', component: () => import('@/views/ShoppingListsView.vue') },
    { path: '/pocket-money', name: 'pocket-money', component: () => import('@/views/PocketMoneyView.vue') },
    // Open to every role: CHILD and other non-money users manage their own alerts here.
    { path: '/notifications', name: 'notifications', component: () => import('@/components/NotificationsPanel.vue'), props: { standalone: true } },
    { path: '/products', name: 'products', redirect: { name: 'settings-catalogue' } },
    { path: '/products/:id/prices', name: 'product-prices', component: () => import('@/views/ProductPricesView.vue'), props: true, meta: { money: true } },
    { path: '/events', name: 'events', component: () => import('@/views/EventsView.vue'), meta: { money: true } },
    { path: '/tags', name: 'tags', component: () => import('@/views/TagsView.vue'), meta: { money: true } },
    { path: '/warranties', name: 'warranties', component: () => import('@/views/WarrantiesView.vue'), meta: { money: true } },
    { path: '/users', name: 'users', component: () => import('@/views/UsersView.vue'), meta: { admin: true } },
    {
      path: '/settings',
      component: () => import('@/views/SettingsView.vue'),
      meta: { money: true },
      children: [
        { path: '', redirect: { name: 'settings-accounts' } },
        { path: 'users', name: 'settings-users', component: () => import('@/views/UsersView.vue'), props: { section: 'users' }, meta: { admin: true } },
        { path: 'persons', name: 'settings-persons', component: () => import('@/views/UsersView.vue'), props: { section: 'persons' } },
        { path: 'accounts', name: 'settings-accounts', component: () => import('@/views/AccountsView.vue'), props: { embedded: true } },
        { path: 'categories', name: 'settings-categories', component: () => import('@/components/CategoriesPanel.vue') },
        { path: 'transaction-rules', name: 'settings-transaction-rules', component: () => import('@/components/TransactionRulesPanel.vue') },
        { path: 'recurring', name: 'settings-recurring', component: () => import('@/components/RecurringRulesPanel.vue') },
        { path: 'savings-goals', name: 'settings-savings-goals', component: () => import('@/components/SavingsGoalsPanel.vue') },
        { path: 'catalogue', name: 'settings-catalogue', component: () => import('@/views/ProductsView.vue'), props: { embedded: true } },
        { path: 'notifications', name: 'settings-notifications', component: () => import('@/components/NotificationsPanel.vue') },
        { path: 'password', name: 'settings-password', component: () => import('@/views/PasswordView.vue'), props: { embedded: true } },
        { path: 'currencies', name: 'settings-currencies', component: () => import('@/components/SettingsSection.vue'), props: { section: 'currencies' }, meta: { admin: true } },
        { path: 'ai', name: 'settings-ai', component: () => import('@/components/AiSettings.vue'), meta: { admin: true } },
        { path: 'price-warnings', name: 'settings-price-warnings', component: () => import('@/components/PriceWarningSettings.vue'), meta: { admin: true } },
        { path: 'backup', name: 'settings-backup', component: () => import('@/components/BackupSettings.vue'), meta: { admin: true } },
        { path: 'system', name: 'settings-system', component: () => import('@/components/SettingsSection.vue'), props: { section: 'system' }, meta: { admin: true } },
        { path: 'audit-logs', name: 'settings-audit-logs', component: () => import('@/views/AuditLogView.vue'), meta: { admin: true } },
        { path: 'dali', name: 'settings-dali', component: () => import('@/components/DaliFoodServicePanel.vue'), meta: { admin: true } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()
  await auth.init()

  if (!auth.user) return to.meta.public ? true : {
    name: 'login', query: to.name === 'upload' ? { upload: '1', ...to.query } : {},
  }
  if (auth.offlineMode) {
    return to.name === 'upload' ? true : { name: 'upload', query: to.name === 'home' ? {} : to.query }
  }
  if (to.meta.public) return { name: 'home' }
  // Bootstrap sessions can only reach the bootstrap setup page.
  if (auth.user.bootstrap) return to.name === 'bootstrap' ? true : { name: 'bootstrap' }
  // A temporary password must be replaced before anything else.
  if (auth.user.mustChangePassword && to.name !== 'password') return { name: 'password' }
  if (to.name === 'password' && auth.canUseMoney && !auth.user.mustChangePassword) return { name: 'settings-password' }
  if (to.name === 'notifications' && auth.canUseMoney) return { name: 'settings-notifications' }
  if (auth.user.role === 'CHILD' && to.name === 'home') return { name: 'upload' }
  if (to.meta.admin && !auth.isAdmin) return { name: 'home' }
  if (to.meta.money && !auth.canUseMoney) return { name: 'home' }
  return true
})

// When the session cannot be renewed any more, drop the user state and go to the login screen.
setSessionLostHandler(() => {
  useAuthStore().clear()
  void router.push({ name: 'login' })
})

export default router
