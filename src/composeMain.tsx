import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ComposeWindow } from './components/compose/ComposeWindow';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ComposeWindow />
  </StrictMode>,
);
