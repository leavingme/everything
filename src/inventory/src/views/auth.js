import { language, t } from '../i18n/index.js';
import { el } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import landingHTML from './landing.html?raw';
import sharedLandingHTML from './shared-landing.html?raw';
import { sharedInventory } from '../lib/shared-api.js';
import { initPublicNavigation } from '../../site/client.js';

const signInErrors = new Map([
  ['popup_blocked', 'auth.popupBlocked'],
  ['auth_window_closed', 'auth.windowClosed'],
  ['auth_timeout', 'auth.timeout'],
]);

/** Public introduction, also enhanced while the SDK resolves the session. */
export function authView({ onSignedIn, signal, signIn = globalThis.puter?.auth?.signIn?.bind(globalThis.puter.auth) }) {
  const view = document.getElementById('landing-top') || el('div.landing', { id: 'landing-top', html: sharedInventory ? sharedLandingHTML : landingHTML });
  view.dataset.ready = 'true';
  for (const label of view.querySelectorAll('[data-auth-copy]')) {
    label.textContent = t(label.dataset.authCopy);
    label.lang = language;
  }
  for (const slot of view.querySelectorAll('[data-icon]')) {
    slot.innerHTML = icon(slot.dataset.icon, 20, 1.7);
  }
  const buttons = [...view.querySelectorAll('[data-sign-in]')];
  buttons.forEach((button) => {
    button.disabled = false;
    const label = button.firstChild;
    if (label?.nodeType === Node.TEXT_NODE) {
      label.textContent = t(button.dataset.signIn || 'auth.openInventory') + ' ';
      button.lang = language;
    }
  });
  const status = view.querySelector('[role="status"]');
  status.lang = language;
  let pending = false;

  const disposeNavigation = initPublicNavigation(view);
  signal?.addEventListener('abort', disposeNavigation, { once: true });

  view.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-sign-in]');
    if (!button || pending) return;
    if (!signIn) {
      status.textContent = t('auth.unavailable');
      status.focus();
      return;
    }
    pending = true;
    buttons.forEach((cta) => { cta.disabled = true; });
    status.textContent = t(sharedInventory ? 'auth.feishuPending' : 'auth.pending');
    try {
      if (await signIn() === false) return;
      disposeNavigation();
      await onSignedIn();
    } catch (error) {
      status.textContent = t(signInErrors.get(error?.error) || 'auth.incomplete');
      status.focus();
    } finally {
      pending = false;
      buttons.forEach((cta) => { cta.disabled = false; });
    }
  }, signal ? { signal } : undefined);
  return view;
}
