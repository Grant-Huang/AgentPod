import {createRoot} from 'react-dom/client';
import {SessionLoader} from './app/SessionLoader.tsx';
import {AuthGate} from './auth/AuthGate.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <AuthGate>
    <SessionLoader />
  </AuthGate>,
);
