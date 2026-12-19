import type { Settings } from '../settings';
import type { Store } from './Store';
import { LocalStore } from './localStore';
import { GoogleStore } from './googleStore';

export type { Store } from './Store';
export { LocalStore } from './localStore';
export { GoogleStore } from './googleStore';

export function createStore(settings: Settings): Store {
  if (settings.mode === 'google' && settings.calendarId) return new GoogleStore(settings.calendarId);
  return new LocalStore();
}
