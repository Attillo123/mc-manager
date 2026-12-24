import { panelTools } from './panel'
import { itemTools, type Delivery } from './items'
import type { Connect } from './profiles'

export function tools(connect: Connect, delivery?: Delivery) {
  return { ...panelTools(connect, !!delivery), ...itemTools(connect, delivery) }
}
export type Tools = ReturnType<typeof tools>
