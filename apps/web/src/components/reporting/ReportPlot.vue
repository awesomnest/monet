<script setup lang="ts">
import { BarChart, LineChart, SankeyChart, type BarSeriesOption, type LineSeriesOption, type SankeySeriesOption } from 'echarts/charts'
import { GridComponent, type GridComponentOption } from 'echarts/components'
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

type PlotOption = ComposeOption<BarSeriesOption | LineSeriesOption | SankeySeriesOption | GridComponentOption>
const props = defineProps<{ options: PlotOption; height: number }>()
const emit = defineEmits<{ select: [index: number, name: string] }>()
const host = ref<HTMLDivElement>()
let chart: EChartsType | undefined
let resize: ResizeObserver | undefined

onMounted(() => {
  if (!host.value) return
  use([BarChart, LineChart, SankeyChart, GridComponent, SVGRenderer])
  resize = new ResizeObserver(() => {
    const container = host.value
    if (!container?.clientWidth) return
    if (chart) {
      chart.resize()
      return
    }
    chart = init(container, undefined, { renderer: 'svg' })
    chart.setOption({ ...props.options, animation: false })
    chart.on('click', (point) => {
      const target = point.dataType === 'edge' ? (point.data as { target?: string }).target : undefined
      emit('select', point.dataIndex, target ?? point.name)
    })
  })
  resize.observe(host.value)
})
watch(() => props.options, (options) => chart?.setOption({ ...options, animation: false }, true))
onBeforeUnmount(() => {
  resize?.disconnect()
  chart?.dispose()
})
</script>

<template>
  <div ref="host" class="report-plot" :style="{ height: `${height}px` }" aria-hidden="true"></div>
</template>

<style scoped>
.report-plot { width: 100%; min-width: 0; }
</style>
