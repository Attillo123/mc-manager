import type { NativeInstance, NativeLogPage, NativePlayers } from './api/client'
import { useEffect, useRef, useState } from 'react'

type Frame = { instance: NativeInstance; logs: NativeLogPage; players: NativePlayers | null; cpu_percent: number | null; rss_bytes: number | null }
export function NativeConsole({ id, initialLogs, onFrame, onExpired }: { id:string; initialLogs?:NativeLogPage|null; onFrame:(frame:Frame)=>void; onExpired:()=>void }) {
 const logElement=useRef<HTMLPreElement|null>(null)
 const [connected,setConnected]=useState(false),[paused,setPaused]=useState(false),[query,setQuery]=useState(''),[lines,setLines]=useState<{seq:number;text:string}[]>(()=>initialLogs?.lines??[]),[lost,setLost]=useState(false)
 const callbacks=useRef({onFrame,onExpired});callbacks.current={onFrame,onExpired}
 useEffect(()=>{if(initialLogs){cursor.current={epoch:initialLogs.epoch,after:initialLogs.next_cursor};buffer.current=initialLogs.lines;setLines(initialLogs.lines)}},[initialLogs])
 const socketRef=useRef<WebSocket|null>(null),cursor=useRef({epoch:initialLogs?.epoch??'',after:initialLogs?.next_cursor??0}),pausedRef=useRef(false),buffer=useRef<{seq:number;text:string}[]>(initialLogs?.lines??[]),timer=useRef<number|undefined>(undefined)
 useEffect(()=>{
  let live=true,attempt=0
  const connect=()=>{
   if(!live)return
   const protocol=location.protocol==='https:'?'wss:':'ws:'
   const q=new URLSearchParams({epoch:cursor.current.epoch,after:String(cursor.current.after)})
   const ws=new WebSocket(`${protocol}//${location.host}/api/v1/runtime/instances/${encodeURIComponent(id)}/console?${q}`);socketRef.current=ws
   ws.onopen=()=>{if(live){attempt=0;setConnected(true);setLost(false)}}
   ws.onmessage=event=>{try {const frame=JSON.parse(String(event.data)) as Frame
    callbacks.current.onFrame(frame)
    if(cursor.current.epoch && cursor.current.epoch!==frame.logs.epoch){cursor.current={epoch:frame.logs.epoch,after:0};setLines([])}
    cursor.current={epoch:frame.logs.epoch,after:frame.logs.next_cursor}
    if(frame.logs.truncated){setLost(true);setLines([])}
    if(frame.logs.lines.length){const merged=[...buffer.current,...frame.logs.lines].slice(-1000);buffer.current=merged;if(!pausedRef.current)setLines(merged)}
   }catch{/* discard malformed frames */}}
   ws.onclose=event=>{if(!live)return;setConnected(false);if(event.code===4401){callbacks.current.onExpired();return}const ms=Math.min(15000,500*2**Math.min(attempt++,5));timer.current=window.setTimeout(connect,ms)}
   ws.onerror=()=>ws.close()
  }
  connect();return()=>{live=false;window.clearTimeout(timer.current);socketRef.current?.close();socketRef.current=null}
 },[id])
 const toggle=()=>{pausedRef.current=!paused;setPaused(!paused);if(paused){setLines(buffer.current)}}
 useEffect(()=>{if(!paused) logElement.current?.scrollTo({top:logElement.current.scrollHeight,behavior:'auto'})},[lines,paused])
 const visible=lines.filter(line=>!query||line.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
 return <div className="native-console"><div className="console-toolbar"><span className={connected?'console-live':'console-offline'}>{connected?'● 实时连接':'○ 正在重连'}</span><span>{lines.length} 条日志</span><button className="secondary-button" onClick={toggle}>{paused?'继续跟随':'暂停跟随'}</button><label className="console-search">查找<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索日志" /></label></div>{lost&&<p className="muted" role="status">离线期间日志窗口已轮转，已从当前可用位置继续。</p>}<pre ref={logElement} className="runtime-logs" aria-live="off">{visible.length?visible.map(line=><span className={/\b(ERROR|SEVERE|FATAL)\b/i.test(line.text)?'console-error':/\bWARN(?:ING)?\b/i.test(line.text)?'console-warn':/\bINFO\b/i.test(line.text)?'console-info':''} key={line.seq}>{line.text+'\n'}</span>):'等待实例日志…'}</pre></div>
}
