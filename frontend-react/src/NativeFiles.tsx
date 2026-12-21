import { useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router-dom'
import { PanelIcon, PanelNote } from './PanelNote'
import { confirmAction } from './ConfirmDialog'
import { ApiError, listNativeFiles, readNativeFile, writeNativeFile, type NativeFileContent, type NativeFileEntry } from './api/client'

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`
const discard = (path: string) => confirmAction(`“${path}”有未保存的更改。确认放弃更改并离开？`)

function UnsavedFile({ path }: { path: string }) {
  useBeforeUnload(event => { event.preventDefault(); event.returnValue = true })
  const blocker = useBlocker(({ currentLocation, nextLocation }) => nextLocation.pathname !== '/login' &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    let live = true
    void discard(path).then(confirmed => {
      if (live) confirmed ? blocker.proceed() : blocker.reset()
    })
    return () => { live = false }
  }, [blocker, path])
  return null
}

export function NativeFiles({ id, canEdit }: { id: string; canEdit: boolean }) {
  const [directory, setDirectory] = useState('')
  const [entries, setEntries] = useState<NativeFileEntry[] | null>(null)
  const [selected, setSelected] = useState<NativeFileContent | null>(null)
  const [content, setContent] = useState('')
  const [operation, setOperation] = useState<'read' | 'save' | null>(null)
  const busy = operation !== null
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [split, setSplit] = useState(32)
  const browser = useRef<HTMLDivElement>(null)
  const editable = canEdit && selected !== null && !/(?:\.jar$|(?:^|\/)(?:eula\.txt$|\.mc-runtime-))/i.test(selected.path)
  const dirty = editable && selected.content !== content
  const bytes = new TextEncoder().encode(content).length
  const tooLarge = bytes > 1024 * 1024

  async function openDirectory(next: string) {
    if (dirty && !await discard(selected.path)) return
    setOperation('read'); setError(''); setNotice('')
    try {
      setEntries(await listNativeFiles(id, next))
      setDirectory(next); setSelected(null); setContent(''); setQuery('')
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : '无法读取目录。') }
    finally { setOperation(null) }
  }
  async function openFile(entry: NativeFileEntry) {
    if (entry.directory) return openDirectory(entry.path)
    if (selected?.path === entry.path || (dirty && !await discard(selected.path))) return
    setOperation('read'); setError(''); setNotice('')
    try {
      const value = await readNativeFile(id, entry.path)
      setSelected(value); setContent(value.content)
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : '无法读取文件。') }
    finally { setOperation(null) }
  }
  async function save() {
    if (!dirty || busy || tooLarge) return
    setOperation('save'); setError(''); setNotice('')
    try {
      const result = await writeNativeFile(id, selected.path, content, selected.revision)
      if (!result.success) { setError('未能确认文件保存结果。'); return }
      // A successful PUT returns no revision; verify the new version before discarding the draft.
      let saved: NativeFileContent
      try { saved = await readNativeFile(id, selected.path) }
      catch { setError('服务器已接收保存请求，但无法重新读取文件。请先复制草稿，再刷新核对。'); return }
      if (saved.content !== content) { setError('保存后文件又有变化。请先复制草稿，再刷新核对。'); return }
      setSelected(saved); setContent(saved.content)
      setEntries(rows => rows?.map(row => row.path === saved.path ? { ...row, bytes: saved.bytes } : row) ?? null)
      setNotice('已保存')
    } catch (failure) { setError(failure instanceof ApiError && failure.status === 409 ? '文件已被其他操作修改。请先复制草稿，再刷新核对。' : failure instanceof ApiError ? failure.message : '保存失败。') }
    finally { setOperation(null) }
  }
  useEffect(() => { void openDirectory('') }, [id])
  const crumbs = directory ? directory.split('/') : []
  const visible = entries?.filter(entry => entry.name.toLowerCase().includes(query.trim().toLowerCase()))
  const resize = (percent: number) => setSplit(Math.round(Math.max(25, Math.min(55, percent))))
  return <section className="detail-section native-files">
    {dirty && <UnsavedFile path={selected.path} />}
    <div className="runtime-section-heading"><h3>实例文件</h3><button className="secondary-button" disabled={busy} onClick={() => void openDirectory(directory)}>刷新</button></div>
    {error && <p className="remote-warning" role="alert">{error}</p>}
    <PanelNote>仅可访问实例目录内不超过 <code>1 MiB</code> 的普通文本文件。JAR 与 EULA 文件受保护。</PanelNote>
    <div className="native-file-browser" ref={browser} style={{ '--file-split': `${split}%` } as React.CSSProperties}>
      <div className="native-file-list">
        <div className="native-file-crumbs">
          <button className="text-button" disabled={busy} onClick={() => void openDirectory('')}>实例根目录</button>
          {crumbs.map((part, index) => <span key={index}> / <button className="text-button" disabled={busy} onClick={() => void openDirectory(crumbs.slice(0, index + 1).join('/'))}>{part}</button></span>)}
        </div>
        <input type="search" aria-label="筛选当前目录" placeholder="筛选当前目录" value={query} onChange={event => setQuery(event.target.value)} />
        {directory && <button className="native-file-row" disabled={busy} onClick={() => void openDirectory(crumbs.slice(0, -1).join('/'))}>↰ <span>返回上级</span></button>}
        {visible?.map(entry => <button className={`native-file-row${selected?.path === entry.path ? ' selected' : ''}`} key={entry.path}
          disabled={busy} onClick={() => void openFile(entry)}>
          <PanelIcon name={entry.directory ? 'folder' : 'file'} /><span>{entry.name}</span>{!entry.directory && <small>{size(entry.bytes)}</small>}
        </button>)}
        {!entries && busy && <p role="status">正在读取目录…</p>}
        {entries?.length === 0 && <p className="muted">此目录为空。</p>}
        {!!entries?.length && !visible?.length && <p className="muted">没有匹配项。<button className="text-button" onClick={() => setQuery('')}>清除筛选</button></p>}
      </div>
      <div className="file-divider" role="separator" aria-label="文件列表宽度" aria-orientation="vertical" tabIndex={0}
        aria-valuemin={25} aria-valuemax={55} aria-valuenow={split} aria-valuetext={`${split}%`}
        title="拖动或按左右键调整宽度，双击复位" onDoubleClick={() => setSplit(32)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            resize(split + (event.key === 'ArrowLeft' ? -2 : 2))
          }
        }}
        onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const bounds = browser.current!.getBoundingClientRect()
          resize(100 * (event.clientX - bounds.left - event.currentTarget.offsetWidth / 2) / bounds.width)
        }} />
      <div className="native-file-editor">{selected ? <>
        <div className="runtime-section-heading">
          <strong>{selected.path}</strong>
          <small>{size(bytes)} · {editable ? '文本编辑' : '只读'}</small>
        </div>
        <textarea aria-label="文件内容" spellCheck={false} value={content} readOnly={!editable || busy}
          onChange={event => { setContent(event.target.value); setNotice('') }}
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault(); void save()
            }
          }} />
        {dirty && <div className="file-save-bar">
          <span role="status">{operation === 'save' ? '正在保存…' : tooLarge ? '超过 1 MiB，无法保存' : '有未保存的更改'}</span>
          <button className="secondary-button" disabled={busy} onClick={() => { setContent(selected.content); setError('') }}>撤销更改</button>
          <button className="primary-button" disabled={busy || tooLarge} onClick={() => void save()} aria-keyshortcuts="Control+s Meta+s">保存文件</button>
        </div>}
        {notice && <div className="file-saved" role="status"><PanelIcon name="check" />{notice}</div>}
      </> : <div className="file-placeholder"><PanelIcon name="file" /><strong>选择文本文件</strong><span className="muted">从当前目录打开文件{canEdit ? '进行编辑' : '查看内容'}。</span></div>}</div>
    </div>
  </section>
}
