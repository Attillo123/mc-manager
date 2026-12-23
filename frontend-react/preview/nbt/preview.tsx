import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../frontend/src/styles.css'
import '../../src/styles.css'
import { CustomItemEditor, initialDraft } from '../../src/CustomItemEditor'
import { ConfirmProvider, confirmAction } from '../../src/ConfirmDialog'
import { PanelIcon, PanelNote } from '../../src/PanelNote'
import items from '../../../backend/app/data/minecraft/26.3/items.json'
import './preview.css'

const icons = import.meta.glob<string>('../../../backend/app/data/minecraft/26.3/icons/items/minecraft/*.png', {
  eager: true, query: '?url&no-inline', import: 'default',
})
const iconUrl = (version: string, icon: string) => icons[`../../../backend/app/data/minecraft/${version}/icons/${icon}`]
const sample = {
  ...initialDraft('Alex', '1'), name: '彩虹神剑', rainbow: true, bold: true,
  enchantments: [{ id: 'minecraft:sharpness', level: '255' }],
}

function Preview() {
  const [itemId, setItemId] = useState('minecraft:netherite_sword')
  const item = items.find(entry => entry.id === itemId)!
  const [open, setOpen] = useState(true)
  const [notice, setNotice] = useState('')
  async function simulate(command: string) {
    if (await confirmAction('模拟发放，不会向服务器发送以下命令：', command)) {
      setNotice('已模拟发放，未发送游戏命令。')
      document.querySelector('.nbt-toolbar')?.scrollIntoView({ block: 'nearest' })
    }
    return false // Keep the draft available for further editing.
  }
  return <main className="nbt-demo">
    <div className="nbt-toolbar">
      <span>本机预览</span>
      <a className="secondary-button button-link" href="/react/"><PanelIcon name="dashboard" />进入管理面板</a>
      <div role="status"><PanelNote>{notice || '使用示例玩家，确认发放不会发送游戏命令。'}</PanelNote></div>
    </div>
    {open ? <CustomItemEditor item={item} items={items} iconUrl={iconUrl} onPick={id => { setItemId(id); setNotice('') }} version="26.3" initial={sample} players={['Alex', 'Steve']} disabled={false}
      onRefreshPlayers={async () => setNotice('示例玩家：Alex、Steve。未连接游戏服务器。')}
      onCancel={() => setOpen(false)} onSubmit={simulate} /> :
      <button type="button" className="primary-button" onClick={() => setOpen(true)}>{item.name_zh} · 自定义发放</button>}
  </main>
}
createRoot(document.getElementById('root')!).render(<ConfirmProvider><Preview /></ConfirmProvider>)
