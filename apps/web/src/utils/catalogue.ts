import type { Product } from '@/api/types'

export function productLabel(product: Pick<Product, 'name' | 'brand'>): string {
  return product.brand ? `${product.name} · ${product.brand.name}` : product.name
}
