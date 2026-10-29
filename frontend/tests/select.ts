import { flushPromises, type VueWrapper } from '@vue/test-utils'

export async function selectValue(wrapper: VueWrapper, selector: string, value: string | number) {
  const root = wrapper.find(selector)
  if (!root.exists()) throw new Error(`Select not found: ${selector}`)
  await root.find('[role=combobox]').trigger('keydown', { key: 'ArrowDown' })
  await flushPromises()
  const option = root.findAll('[role=option]').find(item => item.attributes('data-value') === String(value))
  if (!option) throw new Error(`Option not found in ${selector}: ${value}`)
  await option.trigger('click')
  await flushPromises()
}
