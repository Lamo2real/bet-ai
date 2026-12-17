import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { resetSessionSeen } from '../lib/motion/sessionSeen';

afterEach(() => {
  cleanup();
  resetSessionSeen();
});
