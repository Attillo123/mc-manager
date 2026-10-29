import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import AppSelect from '../src/components/AppSelect.vue'

const options = [
  { value: 'minecraft:diamond', label: '钻石', description: 'minecraft:diamond', icon: '/diamond.png' },
  { value: 'minecraft:stone', label: '石头', description: 'minecraft:stone' },
]
let wrapper: ReturnType<typeof mount>
afterEach(() => wrapper?.unmount())

describe('统一下拉组件', () => {
  it('展开资源信息，选择后同步值并显示选中状态', async () => {
    wrapper = mount(AppSelect, { props: { options, modelValue: null } })
    await wrapper.find('[role=combobox]').trigger('click')
    expect(wrapper.find('[role=combobox]').attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[role=option] img').attributes('src')).toBe('/diamond.png')
    expect(wrapper.find('[role=option]').text()).toContain('minecraft:diamond')
    await wrapper.find('[role=option]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['minecraft:diamond'])
    expect(wrapper.find('[role=listbox]').exists()).toBe(false)
    expect(wrapper.find('[role=combobox]').text()).toContain('钻石')
  })

  it('支持上下键、回车和 Escape', async () => {
    wrapper = mount(AppSelect, { props: { options, modelValue: null } })
    const trigger = wrapper.find('[role=combobox]')
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['minecraft:stone'])
    await trigger.trigger('click')
    await trigger.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role=listbox]').exists()).toBe(false)
  })
})
