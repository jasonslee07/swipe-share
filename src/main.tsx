import '@fontsource-variable/overpass/wght.css'
import './index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { refreshLocation } from './geo.ts'
import { registerWorker } from './push.ts'
import { start } from './store.ts'

start()
registerWorker()

// Location, if it's on, is only read while the app is in front of someone.
refreshLocation()
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshLocation()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
