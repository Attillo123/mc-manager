import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import '../../frontend/src/styles.css'
import './styles.css'
import { App } from './App'
import { ConfirmProvider } from './ConfirmDialog'

// No StrictMode mount replay: detail GET performs an existing cache write.
const router = createBrowserRouter([{ path: '*', element: <App /> }], { basename: '/react' })
createRoot(document.getElementById('root')!).render(<ConfirmProvider><RouterProvider router={router} /></ConfirmProvider>)
