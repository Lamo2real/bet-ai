import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import './components/ui/ui.css';
import { App } from './app/App';
import { setApiBaseUrl } from './api/client';
import { loadRuntimeConfig } from './auth/config';
import { captureInstallPrompt } from './lib/installPrompt';
import { watchPhoneApp } from './pages/getapp/phoneApp';
import { installSoundFeedback } from './lib/soundFeedback';

// Before anything else: Chrome and Edge offer "install this app" once, early (Get the app page).
captureInstallPrompt();
// Once the app is on this phone, nothing offers it any more.
watchPhoneApp();

// Click and fail sounds for every control in the app. It only listens.
installSoundFeedback();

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
