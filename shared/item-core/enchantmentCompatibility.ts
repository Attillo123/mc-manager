import { ENCHANTMENTS } from './customItem'

export const hintLabels = { likely: '通常可触发', conditional: '需要条件', unlikely: '通常不触发' } as const
type Status = keyof typeof hintLabels
type Hint = { status: Status; detail: string }

// Java 1.21.5–26.3 原版 enchantment/exclusive_set。每行内两两互斥；忠诚与引雷可以共存。
const exclusiveGroups = [
  ['sharpness', 'smite', 'bane_of_arthropods', 'impaling', 'density', 'breach'],
  ['protection', 'fire_protection', 'blast_protection', 'projectile_protection'],
  ['frost_walker', 'depth_strider'],
  ['silk_touch', 'fortune'],
  ['infinity', 'mending'],
  ['multishot', 'piercing'],
  ['riptide', 'loyalty'],
  ['riptide', 'channeling'],
].map(group => new Set(group.map(id => 'minecraft:' + id)))

export function enchantmentsConflict(a: string, b: string): boolean {
  return a !== b && exclusiveGroups.some(group => group.has(a) && group.has(b))
}

// Java 版原版物品的常见行为，不是附魔台的 supported_items，也不参与命令校验。
function playerSlot(item: string) {
  if (/_helmet$|_head$|_skull$/.test(item) || item === 'carved_pumpkin') return '头部'
  if (item.endsWith('_chestplate') || item === 'elytra') return '胸部'
  if (item.endsWith('_leggings')) return '腿部'
  if (item.endsWith('_boots')) return '脚部'
}

function hasDurability(item: string) {
  return /_(sword|axe|pickaxe|shovel|hoe|spear|helmet|chestplate|leggings|boots)$/.test(item) ||
    ['bow', 'crossbow', 'brush', 'carrot_on_a_stick', 'warped_fungus_on_a_stick', 'elytra', 'fishing_rod',
      'flint_and_steel', 'mace', 'shears', 'shield', 'trident', 'wolf_armor'].includes(item)
}

export function enchantmentHints(itemId: string, unbreakable: boolean, version?: string) {
  const vanilla = itemId.startsWith('minecraft:')
  const spearUnavailable = /^1\.21\.(?:[0-9]|10)$/.test(version ?? '')
  const item = itemId.slice('minecraft:'.length)
  const slot = playerSlot(item)
  const shoots = item === 'bow' || item === 'crossbow'
  const likely = (detail: string): Hint => ({ status: vanilla ? 'likely' : 'conditional', detail })
  const conditional = (detail: string): Hint => ({ status: 'conditional', detail })
  const unlikely = (detail: string): Hint => ({ status: 'unlikely', detail })
  function action(matches: boolean, detail: string, missing: string): Hint {
    if (!vanilla) return conditional(detail)
    return matches ? likely(detail) : unlikely(missing)
  }
  function armor(effect: string, required?: string): Hint {
    const detail = `穿戴在${required || '任一护甲槽'}时，${effect}。`
    return vanilla && (!slot || (required && required !== slot))
      ? conditional(`需装备到${required || '护甲槽'}才能${effect}，仅手持无效。`)
      : conditional(detail)
  }
  function durability(repair: boolean): Hint {
    if (unbreakable) return unlikely(repair ? '已开启不可破坏，新物品通常没有损耗可修复。' : '已开启不可破坏，通常不会消耗耐久。')
    if (vanilla && !hasDurability(item)) return conditional('需要物品具有耐久值；这件物品默认没有耐久值。')
    return conditional(repair ? '手持或穿戴受损物品时，拾取经验球可修复耐久。' : '物品消耗耐久时，有概率免除本次损耗。')
  }

  const rules: Record<string, Hint> = {
    sharpness: likely('主手近战命中时增加伤害，不要求物品是剑。'),
    knockback: likely('主手近战命中时增加击退距离。'),
    fire_aspect: likely('主手近战命中时可点燃目标。'),
    smite: conditional('攻击僵尸、骷髅等亡灵生物时增加伤害。'),
    bane_of_arthropods: conditional('攻击蜘蛛等节肢动物时增加伤害并施加缓慢。'),
    impaling: conditional('攻击守卫者等水生目标时增加伤害。'),
    looting: conditional('主手持有并击杀生物时，部分战利品掉落增加。'),
    sweeping_edge: action(item.endsWith('_sword'), '横扫攻击时增加对周围目标的伤害。', '需要横扫攻击，附魔本身不会赋予横扫能力。'),
    efficiency: conditional('仅在物品能加速挖掘对应方块时进一步提速。'),
    silk_touch: conditional('仅影响支持精准采集的方块，仍需满足采集条件。'),
    fortune: conditional('采集支持时运的方块时可增加掉落，不能替代所需工具。'),
    unbreaking: durability(false),
    mending: durability(true),
    protection: armor('减少多数伤害'),
    fire_protection: armor('减少火焰伤害'),
    blast_protection: armor('减少爆炸伤害'),
    projectile_protection: armor('减少弹射物伤害'),
    feather_falling: armor('减少摔落伤害'),
    binding_curse: armor('阻止生存模式下主动卸下该物品'),
    thorns: conditional('手持或穿戴时，受到攻击有概率反伤。'),
    respiration: armor('延长水下呼吸时间', '头部'),
    aqua_affinity: armor('减少水下挖掘的速度惩罚', '头部'),
    depth_strider: armor('提高水下移动速度', '脚部'),
    frost_walker: armor('在行走时冻结脚下的水面', '脚部'),
    soul_speed: armor('在灵魂沙或灵魂土上加速', '脚部'),
    swift_sneak: armor('提高潜行速度', '腿部'),
    power: action(shoots, '射出的箭命中时增加伤害。', '需要射出箭矢，不能增加普通近战伤害。'),
    punch: action(shoots, '射出的箭命中时增加击退。', '需要射出箭矢，近战击退可选「击退」。'),
    flame: action(shoots, '使射出的箭着火。', '需要发射弹射物，近战点燃可选「火焰附加」。'),
    infinity: action(shoots, '射击时不消耗普通箭，仍需携带至少一支。', '这件物品默认不能射箭，添加无限也不会获得射箭能力。'),
    multishot: action(shoots, '发射时增加弹射物数量。', '需要弓、弩等发射行为，附魔不会赋予发射能力。'),
    piercing: action(shoots, '射出的箭可穿透多个目标。', '需要射出箭矢，普通近战无法触发穿透。'),
    quick_charge: action(item === 'crossbow', '缩短弩的装填时间。', '需要弩的装填动作，不会加快拉弓或近战。'),
    loyalty: action(item === 'trident', '投出的三叉戟可自动返回。', '需要投出三叉戟，附魔不会让普通物品回到手中。'),
    riptide: action(item === 'trident', '在水中或雨中使用三叉戟时推进自身。', '需要三叉戟的蓄力动作，并处于水中或雨中。'),
    channeling: action(item === 'trident', '雷暴时，投出的三叉戟击中露天目标可引雷。', '需要在雷暴中投出三叉戟并击中露天目标。'),
    luck_of_the_sea: action(item === 'fishing_rod', '钓鱼时提高获得宝藏的概率。', '需要钓鱼竿的垂钓行为，不影响普通掉落。'),
    lure: action(item === 'fishing_rod', '垂钓时缩短等待咬钩的时间。', '需要钓鱼竿的垂钓行为。'),
    density: action(item === 'mace', '重锤下落猛击时按下落距离增加伤害。', '需要重锤的下落猛击，普通攻击不享受加成。'),
    breach: conditional('攻击有护甲的目标时，降低其护甲的减伤效果。'),
    wind_burst: conditional('下落足够距离后命中目标可产生风爆，平地攻击不触发。'),
    lunge: spearUnavailable
      ? unlikely('突进自 Java 版 1.21.11 加入，当前版本可能不识别此命令。')
      : action(item.endsWith('_spear'), '使用长矛进行戳刺攻击时向前突进。', '需要长矛的戳刺动作，普通近战不触发。'),
    vanishing_curse: conditional('死亡时物品消失；开启保留物品栏时例外。'),
  }
  const grouped: Record<Status, typeof ENCHANTMENTS> = { likely: [], conditional: [], unlikely: [] }
  const hints = new Map<string, Hint>()
  for (const enchantment of ENCHANTMENTS) {
    const hint = rules[enchantment.id.slice('minecraft:'.length)] ?? conditional('效果取决于服务器的附魔定义。')
    hints.set(enchantment.id, hint)
    grouped[hint.status].push(enchantment)
  }
  const groups = (Object.keys(hintLabels) as Status[]).map(status => ({ status, options: grouped[status] }))
  return { hints, groups }
}
