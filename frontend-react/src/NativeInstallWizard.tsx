import { firstFreePort, portError } from './nativePorts'
import { useEffect, useState, type FormEvent } from 'react'
import { confirmAction } from './ConfirmDialog'
import { ApiError, beginNativeInstall, checkNativeVersion, getNativeVersions, listNativeInstalls,
  type NativeGameVersion, type NativeInstallJob, type NativeInstance, type NativeVersionCheck } from './api/client'

const stages = ['服务端', '版本', '配置', '确认', '安装']
const active = (job: NativeInstallJob) => !['completed', 'failed'].includes(job.state)
const size = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`
const failureText = (e: unknown) => e instanceof ApiError ? e.message : '请求失败，请稍后重试。'
const failures: Record<string, string> = {
  INSTALL_INTERRUPTED: '运行时重启，安装已中断。请重新创建。',
  UNSUPPORTED_JAVA_VERSION: '缺少所需的 Java 环境，请重新选择版本。',
  DOWNLOAD_FAILED: '下载中断，请检查运行主机到 Mojang 的网络连接。',
  SERVER_JAR_SIZE_MISMATCH: '下载的服务端文件大小不符。',
  SERVER_JAR_CHECKSUM_MISMATCH: '服务端文件校验失败，已停止安装。',
  SERVER_JAR_WRITE_FAILED: '写入服务端文件失败，请检查磁盘空间及目录权限。',
  VERSION_METADATA_CHECKSUM_MISMATCH: '官方版本信息校验失败。',
  INSTANCE_REGISTRATION_FAILED: '登记实例失败，请检查数据目录。',
  VERSION_NOT_AVAILABLE: '此版本已不可用，请重新选择。',
}

type Props = { instances: NativeInstance[]; onExpired?: () => void; onOpen: (id: string) => void }
export function NativeInstallWizard({ instances, onExpired, onOpen }: Props) {
  const [step, setStep] = useState(0)
  const [versions, setVersions] = useState<NativeGameVersion[]>([])
  const [version, setVersion] = useState('')
  const [check, setCheck] = useState<NativeVersionCheck | null>(null)
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [memory, setMemory] = useState('2048')
  const [port, setPort] = useState(() => firstFreePort(instances))
  const [eula, setEula] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [jobs, setJobs] = useState<NativeInstallJob[] | null>(null)
  const [readError, setReadError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [tracking, setTracking] = useState('')
  const running = jobs?.filter(active) ?? []
  const expired = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { onExpired?.(); return true }
    return false
  }

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    let attempts = 0
    async function read() {
      try {
        const list = await listNativeInstalls(ctrl.signal)
        if (ctrl.signal.aborted) return
        setReadError(''); setJobs(list); attempts = 0
        const job = tracking ? list.find(item => item.id === tracking) : list.find(active)
        if (job && !tracking) { setTracking(job.id); return }
        if (job && !active(job)) {
          setTracking(''); setBusy(false); setEula(false)
          if (job.state === 'completed') {
            setId(''); setName(''); setMemory('2048'); setPort(firstFreePort(instances)); setStep(0); setError('')
            onOpen(job.instance_id)
          } else {
            setStep(id ? 2 : 0)
            setError(failures[job.error ?? ''] ?? `安装失败（${job.error ?? job.message}）`)
          }
          return
        }
        if (list.some(active)) timer = window.setTimeout(read, 1000)
      } catch (e) {
        if (ctrl.signal.aborted || expired(e)) return
        setReadError(`无法同步安装任务。${failureText(e)}`)
        if (++attempts <= 3) timer = window.setTimeout(read, 1500 * attempts)
      }
    }
    void read()
    return () => { ctrl.abort(); window.clearTimeout(timer) }
  }, [tracking, refresh])

  useEffect(() => {
    if (step !== 1) return
    const ctrl = new AbortController()
    setCheck(null); setError('')
    async function load() {
      try {
        if (!versions.length) {
          const releases = await getNativeVersions(ctrl.signal)
          if (ctrl.signal.aborted) return
          if (!releases.length) { setError('暂时没有可用的正式版本。'); return }
          setVersions(releases); setVersion(releases[0].id)
        } else if (version) {
          const result = await checkNativeVersion(version, ctrl.signal)
          if (!ctrl.signal.aborted) setCheck(result)
        }
      } catch (e) { if (!ctrl.signal.aborted && !expired(e)) setError(failureText(e)) }
    }
    void load()
    return () => ctrl.abort()
  }, [step, version, retry])

  const duplicate = instances.some(item => item.id === id)
  const idError = !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) ? 'ID 需以小写字母或数字开头，仅支持小写字母、数字和短横线。'
    : duplicate ? '此实例 ID 已登记，请更换 ID。' : ''
  const verified = check?.id === version && check.supported
  const ready = jobs !== null && !readError && !running.length && !busy
  function move(next: number) { setError(''); setEula(false); setStep(next) }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready || (step > 0 && !verified)) return
    if (step >= 2 && (idError || !name.trim())) { setError(idError || '请填写显示名称。'); return }
    const invalidPort = portError(Number(port), instances)
    if (step >= 2 && invalidPort) { setError(invalidPort); return }
    if (step < 3) { move(step + 1); return }
    if (!eula) return
    setBusy(true); setError('')
    try {
      if (!await confirmAction(`确认下载 官方原版 ${version} 并创建“${name.trim()}”（${id}，游戏端口 ${port}）？系统会写入 eula=true，完成后保持停服。`)) return
      const job = await beginNativeInstall({ id, name: name.trim(), version, memory_mb: Number(memory), port: Number(port), eula_accepted: true })
      setJobs([job, ...(jobs ?? [])]); setTracking(job.id)
    } catch (e) {
      if (expired(e)) return
      setError(failureText(e)); setEula(false)
      if (e instanceof ApiError && (!e.status || e.status >= 500)) {
        setJobs(null); setRefresh(n => n + 1)
        setError('未取得可靠回执，正在核对任务。请勿重复提交。')
      }
    } finally { setBusy(false) }
  }

  const stage = running.length ? 4 : step
  return <section className="form-panel runtime-register install-wizard" aria-label="下载并创建原生实例">
    <header><div><p className="eyebrow">Java 版 · 官方原版</p><h3>下载并创建原生实例</h3></div>
      <span>0{stage + 1} / 05</span></header>
    <ol className="install-stages">{stages.map((title, i) => <li key={title} aria-current={i === stage ? 'step' : undefined} className={i <= stage ? 'reached' : ''}>{title}</li>)}</ol>
    {readError && <div role="alert" className="remote-warning">{readError} <button className="secondary-button" onClick={() => setRefresh(n => n + 1)}>重新同步</button></div>}
    {running.length ? running.map(job => <div className="install-progress" role="status" key={job.id}>
      <strong>{job.instance_id} · 官方原版 {job.version}</strong><span>{job.message} · {job.progress}%</span>
      <progress max={100} value={job.progress} aria-label="安装进度" />
      <small>{job.total_bytes ? `${size(job.downloaded_bytes)} / ${size(job.total_bytes)} · ${size(job.bytes_per_second)}/s` : '正在连接 Mojang…'} · 刷新页面后可继续查看</small>
    </div>) : <form onSubmit={submit}>
      {step === 0 && <div className="vanilla-choice"><svg viewBox="0 0 64 64" width="52" height="52" aria-hidden="true">
        <path fill="#c5eb91" d="M32 3 60 17 32 31 4 17Z"/><path fill="#729861" d="M4 20 30 33V61L4 48Z"/><path fill="#446951" d="M60 20 34 33V61L60 48Z"/>
        <path fill="#2b463c" d="M4 34 12 38V33L21 38V45L30 49V61L4 48ZM34 42 43 38V45L51 41V33L60 29V48L34 61Z"/></svg>
        <div><strong>官方原版</strong><p>从 Mojang 下载官方原版服务端，校验通过后自动登记。</p></div><span>✓ 已选择</span></div>}
      {step === 1 && <div className="runtime-register-fields">
        <label>Minecraft 正式版<select name="version" value={version} disabled={!versions.length} onChange={e => { setCheck(null); setVersion(e.target.value) }}>
          {!versions.length && <option value="">{error ? '版本清单不可用' : '正在读取版本…'}</option>}
          {versions.map(v => <option key={v.id} value={v.id}>{v.id}</option>)}</select></label>
        {check ? <div className="version-check" role="status"><strong>{check.supported ? `已匹配 Java ${check.java_major}` : `缺少 Java ${check.java_major}，请选择其他版本`}</strong>
          <span>可用 Java {check.available_java.join(' / ') || '无'} · 下载 {size(check.size)}</span></div> : !error && <p className="muted">正在核对官方版本信息…</p>}
      </div>}
      {step === 2 && <div className="runtime-register-fields">
        <label>原生实例 ID<input name="id" required maxLength={48} pattern="[a-z0-9][a-z0-9\-]{0,47}" placeholder="survival-east" value={id} onChange={e => { setId(e.target.value); setError('') }} />
          <small className={id && idError ? 'form-error' : undefined}>{id && idError ? idError : '最多 48 位，使用小写字母、数字和短横线。'}</small></label>
        <label>显示名称<input name="name" required maxLength={100} placeholder="生存服" value={name} onChange={e => setName(e.target.value)} /></label>
        <label>内存（MiB）<input name="memory_mb" type="number" required min={256} max={16384} step={1} value={memory} onChange={e => setMemory(e.target.value)} /></label>
        <label>游戏端口<input name="port" type="number" required min={25565} max={25664} step={1} value={port} onChange={e => { setPort(e.target.value); setError('') }} /><small>可用范围 <code>25565–25664</code>，每个实例使用独立端口。</small></label>
      </div>}
      {step === 3 && <><dl className="runtime-facts install-summary">
        <div><dt>实例名称</dt><dd>{name.trim()}</dd></div><div><dt>实例 ID</dt><dd><code className="meta-badge">{id}</code></dd></div>
        <div><dt>服务端</dt><dd>官方原版 {version}</dd></div><div><dt>运行环境</dt><dd>Java {check?.java_major} · {memory} MiB</dd></div><div><dt>游戏端口</dt><dd><code>{port}</code></dd></div></dl>
        <label className="runtime-eula"><input name="eula" type="checkbox" required checked={eula} disabled={busy} onChange={e => setEula(e.target.checked)} />
          <span>我已阅读并同意 <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">Minecraft EULA</a>，允许写入 eula=true。</span></label></>}
      {error && <div className="remote-warning" role="alert">{error} {step === 1 && <button type="button" className="secondary-button" onClick={() => setRetry(n => n + 1)}>重新读取</button>}</div>}
      <footer>{step > 0 && <button type="button" className="secondary-button" disabled={busy} onClick={() => move(step - 1)}>上一步</button>}
        <button className="primary-button" disabled={!ready || (step > 0 && !verified) || (step === 2 && !!idError) || (step === 3 && !eula)}>
          {busy ? '提交中…' : ['选择版本', '配置实例', '核对配置', '下载并创建实例'][step]}</button></footer>
    </form>}
    {jobs?.some(job => !active(job)) && <details className="install-history"><summary>最近安装记录</summary>
      {jobs.filter(job => !active(job)).map(job => <div key={job.id}><span>{job.instance_id} · {job.version} · {new Date(job.created_at).toLocaleString()}</span>
        {job.state === 'completed' ? <button className="secondary-button" onClick={() => onOpen(job.instance_id)}>查看实例</button> : <span>{failures[job.error ?? ''] ?? `安装失败（${job.error}）`}</span>}</div>)}</details>}
  </section>
}