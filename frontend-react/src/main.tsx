import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { App } from './App'
import { ConfirmProvider } from './ConfirmDialog'
import '../../frontend/src/styles.css'
import './styles.css'

// No StrictMode mount replay: detail GET performs an existing cache write.
createRoot(document.getElementById('root')!).render(<BrowserRouter basename="/react"><ConfirmProvider><App /></ConfirmProvider></BrowserRouter>)
