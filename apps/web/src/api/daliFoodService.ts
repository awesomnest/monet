import { api } from './client'

export interface FoodPrincipal {
  id: string
  name: string
  scope: 'food.read'
  createdAt: string
  rotatedAt: string | null
  revokedAt: string | null
}

interface IssuedFoodPrincipal extends FoodPrincipal {
  token: string
}

export interface FoodCategory {
  id: string
  nameEn: string
  nameSk: string
  parentId: string | null
  approved: boolean
}

const base = '/admin/service-principals/food'

export async function isFoodServiceEnabled(): Promise<boolean> {
  const settings = await api<{ daliFoodServiceEnabled: boolean }>('GET', '/settings')
  return settings.daliFoodServiceEnabled === true
}

export const listFoodPrincipals = () => api<FoodPrincipal[]>('GET', base)
export const issueFoodPrincipal = (name: string) => api<IssuedFoodPrincipal>('POST', base, { name })
export const rotateFoodPrincipal = (id: string) => api<IssuedFoodPrincipal>('POST', `${base}/${encodeURIComponent(id)}/rotate`)
export const revokeFoodPrincipal = (id: string) => api('DELETE', `${base}/${encodeURIComponent(id)}`)
export const listFoodCategories = () => api<FoodCategory[]>('GET', `${base}/categories`)
export const setFoodCategoryApproval = (id: string, approved: boolean) =>
  api('PUT', `${base}/categories/${encodeURIComponent(id)}`, { approved })
