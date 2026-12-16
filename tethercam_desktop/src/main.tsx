import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/space-grotesk/300.css'
import '@fontsource/space-grotesk/400.css'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/600.css'
import '@fontsource/space-grotesk/700.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

const hideBootSplash = () => {
  document.getElementById('boot-splash')?.classList.add('is-hidden');
};
if (document.readyState === 'complete') hideBootSplash();
else window.addEventListener('load', hideBootSplash, { once: true });
window.setTimeout(hideBootSplash, 950);
