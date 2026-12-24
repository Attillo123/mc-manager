export type Enchantment = { id: string; name: string }
export type CustomItemDraft = {
  player: string
  amount: string
  name: string
  color: string
  rainbow: boolean
  bold: boolean
  italic: boolean
  underline: boolean
  strikethrough: boolean
  lore: string
  enchantments: Array<{ id: string; level: string }>
  unbreakable: boolean
  hideTooltip: boolean
}

export const initialDraft = (player: string, amount: string): CustomItemDraft => ({
  player, amount, name: '', color: '#ff5555', rainbow: false, bold: false, italic: false,
  underline: false, strikethrough: false, lore: '', enchantments: [], unbreakable: false, hideTooltip: false,
})

export const COMMAND_LIMIT_BYTES = 512

export const ENCHANTMENTS: Enchantment[] = [
  { id: 'minecraft:sharpness', name: '锋利' }, { id: 'minecraft:smite', name: '亡灵杀手' },
  { id: 'minecraft:bane_of_arthropods', name: '节肢杀手' }, { id: 'minecraft:knockback', name: '击退' },
  { id: 'minecraft:fire_aspect', name: '火焰附加' }, { id: 'minecraft:looting', name: '抢夺' },
  { id: 'minecraft:sweeping_edge', name: '横扫之刃' }, { id: 'minecraft:efficiency', name: '效率' },
  { id: 'minecraft:silk_touch', name: '精准采集' }, { id: 'minecraft:fortune', name: '时运' },
  { id: 'minecraft:unbreaking', name: '耐久' }, { id: 'minecraft:mending', name: '经验修补' },
  { id: 'minecraft:protection', name: '保护' }, { id: 'minecraft:fire_protection', name: '火焰保护' },
  { id: 'minecraft:blast_protection', name: '爆炸保护' }, { id: 'minecraft:projectile_protection', name: '弹射物保护' },
  { id: 'minecraft:feather_falling', name: '摔落保护' }, { id: 'minecraft:thorns', name: '荆棘' },
  { id: 'minecraft:respiration', name: '水下呼吸' }, { id: 'minecraft:aqua_affinity', name: '水下速掘' },
  { id: 'minecraft:depth_strider', name: '深海探索者' }, { id: 'minecraft:frost_walker', name: '冰霜行者' },
  { id: 'minecraft:swift_sneak', name: '迅捷潜行' }, { id: 'minecraft:soul_speed', name: '灵魂疾行' },
  { id: 'minecraft:power', name: '力量' }, { id: 'minecraft:punch', name: '冲击' },
  { id: 'minecraft:flame', name: '火矢' }, { id: 'minecraft:infinity', name: '无限' },
  { id: 'minecraft:multishot', name: '多重射击' }, { id: 'minecraft:piercing', name: '穿透' },
  { id: 'minecraft:quick_charge', name: '快速装填' }, { id: 'minecraft:loyalty', name: '忠诚' },
  { id: 'minecraft:lunge', name: '突进' },
  { id: 'minecraft:impaling', name: '穿刺' }, { id: 'minecraft:riptide', name: '激流' },
  { id: 'minecraft:channeling', name: '引雷' }, { id: 'minecraft:luck_of_the_sea', name: '海之眷顾' },
  { id: 'minecraft:lure', name: '饵钓' }, { id: 'minecraft:density', name: '致密' },
  { id: 'minecraft:breach', name: '破甲' }, { id: 'minecraft:wind_burst', name: '风爆' },
  { id: 'minecraft:binding_curse', name: '绑定诅咒' }, { id: 'minecraft:vanishing_curse', name: '消失诅咒' },
]

export const NAME_COLORS = [
  ['白色', '#ffffff'], ['浅灰', '#aaaaaa'], ['灰色', '#555555'], ['黑色', '#000000'],
  ['红色', '#ff5555'], ['深红', '#aa0000'], ['黄色', '#ffff55'], ['金色', '#ffaa00'],
  ['绿色', '#55ff55'], ['深绿', '#00aa00'], ['青色', '#55ffff'], ['深青', '#00aaaa'],
  ['蓝色', '#5555ff'], ['深蓝', '#0000aa'], ['紫色', '#aa00aa'], ['粉色', '#ff55ff'],
] as const
export const RAINBOW_COLORS = ['#ff5555', '#ffaa00', '#ffff55', '#55ff55', '#55ffff', '#5555ff', '#ff55ff'] as const
const ID_PATTERN = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/
const quote = (value: string) => JSON.stringify(value)
const controls = /[\u0000-\u001f\u007f]/

function rootStyle(draft: CustomItemDraft): string {
  return [
    `italic:${draft.italic}`,
    ...(draft.bold ? ['bold:true'] : []),
    ...(draft.underline ? ['underlined:true'] : []),
    ...(draft.strikethrough ? ['strikethrough:true'] : []),
  ].join(',')
}

function nameComponent(text: string, draft: CustomItemDraft): string {
  const style = rootStyle(draft)
  if (draft.rainbow && text.length) {
    const extra = [...text].map((character, index) => `{text:${quote(character)},color:${quote(RAINBOW_COLORS[index % RAINBOW_COLORS.length])}}`).join(',')
    return `{text:"",${style},extra:[${extra}]}`
  }
  return `{text:${quote(text)},color:${quote(draft.color)},${style}}`
}

export function supportsDataComponents(version: string | undefined): boolean {
  if (!version) return false
  const modernRelease = version.match(/^1\.(\d+)\.(\d+)$/)
  if (modernRelease) {
    const minor = Number(modernRelease[1])
    const patch = Number(modernRelease[2])
    return minor > 21 || (minor === 21 && patch >= 5)
  }
  // The project catalog currently provides the post-1.x Java version scheme (for example 26.3).
  return /^26\.\d+(?:\.\d+)?$/.test(version)
}

export function buildCustomGiveCommand(itemId: string, draft: CustomItemDraft): string {
  if (itemId === 'minecraft:air' || !ID_PATTERN.test(itemId)) throw new Error('物品注册表 ID 无效。')
  if (!/^[A-Za-z0-9_]{3,16}$/.test(draft.player)) throw new Error('玩家名称需为 3–16 位字母、数字或下划线。')
  if (!/^\d+$/.test(draft.amount)) throw new Error('数量需为 1–64 的整数。')
  const amount = Number(draft.amount)
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 64) throw new Error('数量需为 1–64 的整数。')
  if ([...draft.name].length > 128 || controls.test(draft.name)) throw new Error('物品名称最多 128 个字符，且不能包含控制字符。')
  if (!NAME_COLORS.some(([, color]) => color === draft.color)) throw new Error('名称颜色无效。')

  const components: string[] = []
  if (draft.name) components.push(`custom_name=${nameComponent(draft.name, draft)}`)
  if (draft.lore.length) {
    const lore = draft.lore.replace(/\r\n?/g, '\n').split('\n')
    if (lore.length > 16 || lore.some(line => [...line].length > 256 || controls.test(line))) {
      throw new Error('描述最多 16 行，每行最多 256 字符，且不能包含控制字符。')
    }
    components.push(`lore=[${lore.map(line => `{text:${quote(line)},italic:false}`).join(',')}]`)
  }

  const ids = new Set<string>()
  const entries: string[] = []
  for (const entry of draft.enchantments) {
    if (!entry.id) throw new Error('请为每条附魔选择一种附魔。')
    const level = Number(entry.level)
    if (!ENCHANTMENTS.some(enchantment => enchantment.id === entry.id)) throw new Error('附魔不在可选列表中。')
    if (ids.has(entry.id)) throw new Error('不能重复添加同一种附魔。')
    if (!/^\d+$/.test(entry.level) || !Number.isSafeInteger(level) || level < 1 || level > 255) throw new Error('附魔等级需为 1–255 的整数。')
    ids.add(entry.id)
    entries.push(`${quote(entry.id)}:${level}`)
  }
  if (entries.length) components.push(`enchantments={${entries.join(',')}}`)
  if (draft.unbreakable) components.push('unbreakable={}')
  if (draft.hideTooltip) components.push('tooltip_display={hide_tooltip:true}')
  return `give ${draft.player} ${itemId}${components.length ? `[${components.join(',')}]` : ''} ${amount}`
}

export function commandByteLength(command: string): number { return new TextEncoder().encode(command).length }
