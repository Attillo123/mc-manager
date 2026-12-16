import { useEffect, useState } from 'react'
import { ApiError, listNativeFiles, readNativeFile, writeNativeFile, type NativeFileContent, type NativeFileEntry } from './api/client'

export function NativeFiles({ id, canEdit }: { id: string; canEdit: boolean }) {
  const [directory, setDirectory] = useState('')
  const [entries, setEntries] = useState<NativeFileEntry[] | null>(null)
  const [selected, setSelected] = useState<NativeFileContent | null>(null)
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function openDirectory(next: string) {
    setBusy(true); setError(''); setSelected(null); setContent('')
    try { setEntries(await listNativeFiles(id, next)); setDirectory(next) }
    catch (failure) { setError(failure instanceof ApiError ? failure.message : '无法读取目录。') }
    finally { setBusy(false) }
  }
  async function openFile(entry: NativeFileEntry) {
    if (entry.directory) { await openDirectory(entry.path); return }
    setBusy(true); setError(''); setNotice('')
    try { const value = await readNativeFile(id, entry.path); setSelected(value); setContent(value.content) }
    catch (failure) { setError(failure instanceof ApiError ? failure.message : '无法读取文件。') }
    finally { setBusy(false) }
  }
  async function save() {
    if (!selected || !canEdit) return
    setBusy(true); setError(''); setNotice('')
    try { await writeNativeFile(id, selected.path, content, selected.revision); setNotice('文件已安全写入。'); const saved = await readNativeFile(id, selected.path); setSelected(saved); setContent(saved.content) }
    catch (failure) { setError(failure instanceof ApiError ? failure.message : '保存失败。') }
    finally { setBusy(false) }
  }
  useEffect(() => { setDirectory(''); setEntries(null); setSelected(null); setContent(''); setNotice(''); void openDirectory('') }, [id])
  const crumbs = directory ? directory.split('/') : []
  const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`
  return <section className="detail-section native-files">
    <div className="runtime-section-heading"><div><h3>实例文件</h3><p className="field-help">限制在此实例目录内；仅支持查看和编辑 1 MiB 以内的普通文本文件。JAR 与 EULA 文件受保护。</p></div><button className="secondary-button" disabled={busy} onClick={() => void openDirectory(directory)}>刷新</button></div>
    {error && <p className="remote-warning" role="alert">{error}</p>}{notice && <p className="notice-banner" role="status">{notice}</p>}
    <div className="native-file-browser">
      <div className="native-file-list"><div className="native-file-crumbs"><button className="text-button" disabled={busy} onClick={() => void openDirectory('')}>实例根目录</button>{crumbs.map((part,index)=><span key={index}> / <button className="text-button" disabled={busy} onClick={() => void openDirectory(crumbs.slice(0,index+1).join('/'))}>{part}</button></span>)}</div>
        {directory && <button className="native-file-row" disabled={busy} onClick={() => void openDirectory(crumbs.slice(0,-1).join('/'))}>↰ <span>返回上级</span></button>}
        {entries?.map(entry=><button className={`native-file-row ${selected?.path===entry.path?'selected':''}`} key={entry.path} disabled={busy} onClick={() => void openFile(entry)}><span>{entry.directory?'▸':'▤'} {entry.name}</span>{!entry.directory&&<small>{size(entry.bytes)}</small>}</button>)}
        {entries?.length===0&&<p className="muted">此目录为空。</p>}
      </div>
      <div className="native-file-editor">{selected ? <><div className="runtime-section-heading"><strong>{selected.path}</strong><small>{size(new TextEncoder().encode(content).length)} · 保存前请确认文件格式</small></div><textarea aria-label="文件内容" spellCheck={false} value={content} readOnly={!canEdit} onChange={event=>setContent(event.target.value)} />{canEdit&&<div className="action-bar"><button className="primary-button" disabled={busy||content===selected.content} onClick={()=>void save()}>保存文件</button><button className="secondary-button" disabled={busy||content===selected.content} onClick={()=>setContent(selected.content)}>撤销更改</button></div>}</> : <p className="muted">选择一个文本文件进行查看{canEdit?'或编辑':''}。二进制文件和大文件不会打开。</p>}</div>
    </div>
  </section>
}
