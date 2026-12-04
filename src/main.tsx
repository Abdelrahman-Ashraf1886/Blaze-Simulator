import '@fontsource-variable/ibm-plex-sans'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './styles/globals.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { useAssembly } from './features/workshop/assembly-store'

window.addEventListener('blaze:flush-assembly', (event) => {
  const { detail } = event as CustomEvent<{ done?: Promise<void> }>
  detail.done = useAssembly.getState().flush()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
