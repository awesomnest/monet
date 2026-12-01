import type { Category } from '@/api/types'

export function categoryName(category: Pick<Category, 'nameEn' | 'nameSk'>, locale: string): string {
  return locale === 'sk' ? category.nameSk : category.nameEn
}

export function categoryPaths(categories: Category[], locale: string) {
  const byId = new Map(categories.map((category) => [category.id, category]))
  return categories.map((category) => {
    const path = [category]
    let parent = byId.get(category.parentId ?? '')
    while (parent && !path.includes(parent)) {
      path.unshift(parent)
      parent = byId.get(parent.parentId ?? '')
    }
    return {
      title: path.map((item) => categoryName(item, locale)).join(' › '),
      value: category.id,
      ancestors: path.slice(0, -1).map((item) => item.id),
      deleted: category.deleted,
    }
  })
}
