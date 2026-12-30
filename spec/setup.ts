// GET /v1/setup and what the setup screens send.
import type { Provider } from './api.ts';
import type { Profile } from './profile.ts';

export type IconStyle = 'studio' | 'comic' | 'clay';

export interface KeyState {
  provider: Provider;
  source: 'app' | 'server' | null; // typed in the app, a secret of the Worker, or none
  last4: string; // of a key typed in the app; a key itself never leaves the server
}

export interface IconState {
  state: 'none' | 'queued' | 'running' | 'ready' | 'failed';
  mediaId: string | null; // the finished icon, 1024x1024 PNG, GET /v1/media/:id
  style: IconStyle;
  error: string | null; // Czech, safe to show
  photos: boolean; // exercise pictures with the person's likeness, each one paid at OpenAI
}

export interface Setup {
  done: boolean; // false until the first PUT /v1/setup
  profile: Profile;
  keys: KeyState[];
  icon: IconState;
}

/** POST /v1/icon. The portrait is uploaded first with PUT /v1/media/:id and deleted when the icon is done. */
export interface IconRequest {
  mediaId: string;
  style: IconStyle;
  consent: true; // the person's own photo, 18 or older, may go to OpenAI
}
