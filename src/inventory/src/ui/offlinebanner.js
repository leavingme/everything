import { t } from '../i18n/index.js';
import { el } from './dom.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { syncEvents, pendingWrites, lastSyncError, flushQueue } from '../lib/cloud.js';

export function setupOfflineBanner() {
  /* Registered once, before it has anything to say, and only ever
     hidden — the same rule the toast root follows: a live region
     inserted together with its first message is routinely not
     announced at all. role="status" reads the offline/syncing state
     to screen readers, which changes what saving actually means. */
  const message = el('span');
  const banner = el('div.offline-banner', { role: 'status', hidden: true, html: icon('wifiOff', 15, 2) }, message);
  const retry = el('button', { type: 'button', onclick: () => flushQueue().catch(() => {}) }, t("offlinebanner.retrySync"));
  banner.append(retry);
  document.body.append(banner);

  const bannerText = () => {
    const pending = pendingWrites();
    if (!navigator.onLine) {
      return pending
        ? t(pending === 1 ? 'offlinebanner.youreOfflineChangeSavedHereSyncingWhen_one' : 'offlinebanner.youreOfflineChangeSavedHereSyncingWhen_other', { count: pending })
        : t("offlinebanner.youreOfflineChangesAreSavedOnThis");
    }
    if (pending && lastSyncError()) return t(pending === 1 ? 'offlinebanner.changeCouldNotSyncChangesAreKept_one' : 'offlinebanner.changeCouldNotSyncChangesAreKept_other', { count: pending });
    return pending ? t(pending === 1 ? 'offlinebanner.syncingChange_one' : 'offlinebanner.syncingChange_other', { count: pending }) : null;
  };

  const update = () => {
    const text = bannerText();
    banner.hidden = !text;
    message.textContent = text || '';
    retry.hidden = !navigator.onLine || !pendingWrites();
  };

  const online = () => { update(); flushQueue().catch(() => {}); };
  window.addEventListener('online', online);
  window.addEventListener('offline', update);
  syncEvents.addEventListener('change', update);
  syncEvents.addEventListener('error', update);
  const flushed = () => {
    update();
    toast(t("offlinebanner.allChangesSynced"), { icon: 'cloud' });
  };
  syncEvents.addEventListener('flushed', flushed);
  update();
  return () => {
    window.removeEventListener('online', online);
    window.removeEventListener('offline', update);
    syncEvents.removeEventListener('change', update);
    syncEvents.removeEventListener('error', update);
    syncEvents.removeEventListener('flushed', flushed);
    banner.remove();
  };
}

