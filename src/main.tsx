import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { startAutoUpdate } from './lib/autoUpdate';
import { startApp } from './lib/platform';
import './styles.css';

startApp();
startAutoUpdate();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
