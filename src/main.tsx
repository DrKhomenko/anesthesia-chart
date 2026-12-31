import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import { installSharedTheme } from './ui/theme';
import { seed, requestPersist } from './db/db';
import { recoverVolumeDrafts } from './ui/volumeRecovery';
import './ui/styles.css';

installSharedTheme();
registerSW({ immediate: true });
void requestPersist();
void seed();
const render = () => createRoot(document.getElementById('root')!).render(<App />);
void recoverVolumeDrafts().then(render, render);
