<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'

export interface SelectOption {
  value: string | number | null
  label: string
  description?: string
  icon?: string | null
  disabled?: boolean
}

const props = withDefaults(defineProps<{
  options: SelectOption[]
  placeholder?: string
  disabled?: boolean
  required?: boolean
  id?: string
  ariaLabel?: string
}>(), { placeholder: '请选择', disabled: false, required: false })
const model = defineModel<string | number | null>({ default: null })

const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const list = ref<HTMLElement | null>(null)
const open = ref(false)
const activeIndex = ref(-1)
const listId = `app-select-${Math.random().toString(36).slice(2, 10)}`
const selectedIndex = computed(() => props.options.findIndex(option => option.value === model.value))
const selected = computed(() => props.options[selectedIndex.value])
const activeOption = computed(() => props.options[activeIndex.value])

function close(focus = false) {
  open.value = false
  activeIndex.value = -1
  if (focus) trigger.value?.focus()
}

async function revealActive() {
  await nextTick()
  const element = list.value?.children[activeIndex.value] as HTMLElement | undefined
  element?.scrollIntoView({ block: 'nearest' })
}

async function show() {
  if (props.disabled) return
  activeIndex.value = selectedIndex.value >= 0 ? selectedIndex.value : props.options.findIndex(option => !option.disabled)
  open.value = true
  await revealActive()
}

function toggle() {
  if (open.value) close()
  else void show()
}

function move(direction: 1 | -1) {
  if (!props.options.length) return
  let index = activeIndex.value
  for (let count = 0; count < props.options.length; count++) {
    index = (index + direction + props.options.length) % props.options.length
    if (!props.options[index]?.disabled) break
  }
  activeIndex.value = index
  void revealActive()
}

function choose(index: number) {
  const option = props.options[index]
  if (!option || option.disabled) return
  model.value = option.value
  close(true)
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled) return
  if (!open.value) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault()
      void show()
    }
    return
  }
  if (event.key === 'Escape') { event.preventDefault(); close(true) }
  else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
  else if (event.key === 'Home') { event.preventDefault(); activeIndex.value = -1; move(1) }
  else if (event.key === 'End') { event.preventDefault(); activeIndex.value = 0; move(-1) }
  else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(activeIndex.value) }
  else if (event.key === 'Tab') close()
}

function outside(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}

watch(() => props.disabled, disabled => { if (disabled) close() })
watch(() => props.options, () => { if (open.value) activeIndex.value = selectedIndex.value })
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
</script>

<template>
  <div ref="root" :class="['app-select', { open, disabled }]">
    <button
      :id="id"
      ref="trigger"
      type="button"
      class="app-select-trigger"
      role="combobox"
      :disabled="disabled"
      :aria-label="ariaLabel"
      :aria-expanded="open"
      :aria-controls="listId"
      :aria-activedescendant="open && activeOption ? `${listId}-${activeIndex}` : undefined"
      :aria-required="required || undefined"
      aria-haspopup="listbox"
      @click="toggle"
      @keydown="onKeydown"
    >
      <span class="app-select-value" :class="{ placeholder: !selected }">
        <img v-if="selected?.icon" :src="selected.icon" alt="" class="app-select-value-icon" />
        <span>{{ selected?.label || placeholder }}</span>
        <code v-if="selected?.description" class="app-select-value-description">{{ selected.description }}</code>
      </span>
      <AppIcon class="app-select-chevron" name="chevron" :size="16" />
    </button>
    <div v-if="open" class="app-select-menu">
      <div :id="listId" ref="list" class="app-select-options" role="listbox" :aria-label="ariaLabel">
        <button
          v-for="(option, index) in options"
          :id="`${listId}-${index}`"
          :key="`${index}-${option.value}`"
          type="button"
          role="option"
          :class="['app-select-option', { selected: option.value === model, active: index === activeIndex }]"
          :aria-selected="option.value === model"
          :data-value="String(option.value)"
          :disabled="option.disabled"
          tabindex="-1"
          @pointermove="activeIndex = index"
          @click="choose(index)"
        >
          <img v-if="option.icon" :src="option.icon" alt="" class="app-select-option-icon" />
          <span v-else-if="options.some(item => item.icon)" class="app-select-option-icon app-select-option-placeholder" aria-hidden="true">◆</span>
          <span class="app-select-option-copy">
            <span class="app-select-option-label">{{ option.label }}</span>
            <code v-if="option.description" class="app-select-option-description">{{ option.description }}</code>
          </span>
          <AppIcon v-if="option.value === model" class="app-select-check" name="check" :size="16" />
        </button>
        <p v-if="!options.length" class="app-select-empty">没有可选择的项目</p>
      </div>
    </div>
  </div>
</template>
