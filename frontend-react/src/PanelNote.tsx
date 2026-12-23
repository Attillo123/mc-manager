import type { ReactNode } from 'react'

const symbols = {
  dashboard: <path d="M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z" />,
  servers: <><rect x="3" y="3" width="18" height="7" rx="2" /><rect x="3" y="14" width="18" height="7" rx="2" /><path d="M7 6.5h1m-1 11h1" /></>,
  cube: <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10" />,
  players: <><circle cx="9" cy="8" r="4" /><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2m0-17a4 4 0 0 1 0 8m2 2a5 5 0 0 1 4 5v2" /></>,
  wand: <path d="m3 18 12-12 3 3L6 21zM12 9l3 3M6 2v6M3 5h6M19 13v6m-3-3h6M20 2v3m-1.5-1.5h3" />,
  tools: <path d="M21 7a6 6 0 0 1-8 7L6 21a2.5 2.5 0 0 1-3-3l7-7a6 6 0 0 1 7-8l-4 4 4 4z" />,
  rules: <path d="M3 6h4m4 0h10M3 18h10m4 0h4M7 3v6m10 6v6M3 12h9m4 0h5m-9-3v6" />,
  shield: <path d="m12 2 8 3v7c0 4-4 8-8 10-4-2-8-6-8-10V5zM8 12l3 3 5-6" />,
  archive: <path d="M3 4h18v5H3zM5 9v11h14V9m-9 4h4" />,
  book: <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14" />,
  nodes: <path d="M9 3h6v6H9zM3 15h6v6H3zm12 0h6v6h-6zm-3-6v3m-6 3v-3h12v3" />,
  terminal: <path d="m4 6 6 6-6 6m9 0h7" />,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16m7-11-3 3 3 3" /></>,
  exit: <path d="M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5" />,
  search: <><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></>,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  enter: <path d="M20 5v10H4m5-5-5 5 5 5" />,
  check: <path d="m4 12 5 5L20 6" />,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5V3H4v13h1" /></>,
  file: <path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-9v.3" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  folder: <path d="M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18" />,
  refresh: <path d="M20 10a8 8 0 1 0-1.3 7M20 4v6h-6" />,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" /></>,
}

export type IconName = keyof typeof symbols

export function PanelIcon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{symbols[name]}</svg>
}

export function PanelNote({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  return <div role="note" className={warning ? 'panel-note caution' : 'panel-note'}>
    <PanelIcon name="info" /><div>{children}</div>
  </div>
}
