import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

let requestConfirmation: ((message: string) => Promise<boolean>) | null = null

export function confirmAction(message: string): Promise<boolean> {
  return requestConfirmation ? requestConfirmation(message) : Promise.resolve(false)
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null)
  const settle = useRef<((accepted: boolean) => void) | null>(null)
  const ask = useCallback((text: string) => new Promise<boolean>(resolve => {
    settle.current = resolve
    setMessage(text)
  }), [])

  useEffect(() => {
    requestConfirmation = ask
    return () => { requestConfirmation = null; settle.current?.(false); settle.current = null }
  }, [ask])

  const finish = (accepted: boolean) => {
    settle.current?.(accepted)
    settle.current = null
    setMessage(null)
  }

  return <>{children}{message !== null && <div className="confirm-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) finish(false) }}>
    <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
      <span className="confirm-mark" aria-hidden="true">!</span>
      <div className="confirm-copy"><p id="confirm-title">操作确认</p><div id="confirm-message">{message}</div></div>
      <div className="confirm-actions"><button className="secondary-button" autoFocus onClick={() => finish(false)}>取消</button><button className="primary-button" onClick={() => finish(true)}>确认操作</button></div>
    </section>
  </div>}</>
}
