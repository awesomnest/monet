<script setup lang="ts">
import { ref } from 'vue'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import type { Product } from '@/api/types'
import CatalogueSyncPanel from '@/components/catalogue/CatalogueSyncPanel.vue'
import BrandsPanel from '@/components/catalogue/BrandsPanel.vue'
import ItemMappingsPanel from '@/components/catalogue/ItemMappingsPanel.vue'
import ProductsPanel from '@/components/catalogue/ProductsPanel.vue'
import VariantsPanel from '@/components/catalogue/VariantsPanel.vue'

defineProps<{ embedded?: boolean }>()
const { t } = useI18n()
const tab = ref('products')
const variantProduct = ref<Product | null>(null)

function openVariants(product: Product): void {
  variantProduct.value = product
  tab.value = 'variants'
}
</script>

<template>
  <section class="monet-workspace monet-stack">
    <h1 v-if="!embedded">{{ t('nav.products') }}</h1>
    <TabsRoot v-model="tab" class="monet-stack">
      <TabsList class="monet-tabs" :aria-label="t('shell.catalogue')">
        <TabsTrigger value="products" class="monet-button monet-button--quiet">
          {{ t('nav.products') }}
        </TabsTrigger>
        <TabsTrigger value="variants" class="monet-button monet-button--quiet">
          {{ t('catalogue.variants') }}
        </TabsTrigger>
        <TabsTrigger value="brands" class="monet-button monet-button--quiet">
          {{ t('catalogue.brands') }}
        </TabsTrigger>
        <TabsTrigger value="sync" class="monet-button monet-button--quiet">{{ t('sync.title') }}</TabsTrigger>
        <TabsTrigger value="mappings" class="monet-button monet-button--quiet">
          {{ t('catalogue.mappings') }}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="products">
        <ProductsPanel v-if="tab === 'products'" @variants="openVariants" />
      </TabsContent>
      <TabsContent value="variants">
        <VariantsPanel v-if="tab === 'variants'" v-model="variantProduct" />
      </TabsContent>
      <TabsContent value="brands"><BrandsPanel v-if="tab === 'brands'" /></TabsContent>
      <TabsContent value="sync"><CatalogueSyncPanel v-if="tab === 'sync'" /></TabsContent>
      <TabsContent value="mappings"><ItemMappingsPanel v-if="tab === 'mappings'" /></TabsContent>
    </TabsRoot>
  </section>
</template>
