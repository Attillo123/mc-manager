type CatalogItem = {
  id: string
  name_zh?: string | null
  name_en?: string | null
  aliases?: readonly string[] | null
}

export const itemName = (item: CatalogItem) => item.name_zh || item.name_en || item.id
export const canGive = (item: CatalogItem) => item.id !== 'minecraft:air'

export function searchItems<T extends CatalogItem>(items: readonly T[], search: string, selected = '') {
  const query = search.trim().toLowerCase()
  const exact: T[] = [], rest: T[] = []
  for (const item of items) {
    if (!canGive(item)) continue
    if (!query) {
      if (item.id === selected) exact.push(item)
      else rest.push(item)
      continue
    }
    const fields = [item.id, item.id.split(':')[1], item.name_zh, item.name_en, ...(item.aliases ?? [])].map(s => s?.toLowerCase())
    if (fields.includes(query)) exact.push(item)
    else if (fields.some(s => s?.includes(query))) rest.push(item)
  }
  return exact.concat(rest)
}
