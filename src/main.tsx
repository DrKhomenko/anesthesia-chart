import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import { installSharedTheme } from './ui/theme';
import { seed, requestPersist } from './db/db';
import './ui/styles.css';

installSharedTheme();
registerSW({ immediate: true });
void requestPersist();
void seed();
createRoot(document.getElementById('root')!).render(<App />);
