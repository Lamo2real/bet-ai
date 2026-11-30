import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import './components/ui/ui.css';
import { App } from './app/App';
import { setApiBaseUrl } from './api/client';
import { loadRuntimeConfig } from './auth/config';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element in index.html');
const root = createRoot(rootEl);

// Read /config.json (written by Terraform in AWS) before the first screen. It never throws.
void loadRuntimeConfig().then((runtime) => {
  setApiBaseUrl(runtime.apiBaseUrl);
  root.render(
    <StrictMode>
      <App auth={runtime.auth} />
    </StrictMode>,
  );
});
