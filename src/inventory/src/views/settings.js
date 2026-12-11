import { signOutOfSharedInventory } from '../lib/feishu-session.js';
import { language, languages, saveLanguage, t } from '../i18n/index.js';
import { el, clear, append } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../lib/store.js';
import { sharedInventory } from '../lib/shared-api.js';
import { pendingWrites, releaseAccount } from '../lib/cloud.js';
import { applyTheme } from '../ui/theme.js';
import { toast } from '../ui/toast.js';
import { confirmDialog } from '../ui/modal.js';
import { openImporter } from '../ui/importer.js';
import { CURRENCIES } from '../lib/currencies.js';
import { sortProducts } from '../lib/inventory.js';
import { productsToCSV } from '../lib/csv.js';
import { buildBackup, backupFilename, validateBackup, describeBackup } from '../lib/backup.js';
import { downloadFile, formatQty, dateStamp, timeAgo } from '../lib/util.js';
import { DEFAULT_SAFETY_DAYS } from '../lib/demand.js';

const THEMES = [
  { key: 'system', label: t("ui.system"), icon: 'monitor' },
  { key: 'light', label: t("ui.light"), icon: 'sun' },
  { key: 'dark', label: t("ui.dark"), icon: 'moon' },
];

/**
 * Why an automatic snapshot was taken, for the restore row's subtitle.
 * One entry per reason the store passes to saveSnapshot — a missing one
 * reads as "saved automatically", which tells the user nothing about
 * what the snapshot sits in front of.
 */
const SNAPSHOT_REASONS = {
  erase: t("settings.beforeErasingAllData"),
  import: t("settings.beforeACsvImport"),
  restore: t("settings.beforeRestoringABackup"),
  stocktake: t("settings.beforeApplyingAStocktake"),
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Persist a settings patch. Settings are applied optimistically, so a
 * write that doesn't land leaves the screen showing something the account
 * doesn't hold — reporting that is the difference between a preference
 * and a preference that survives a reload.
 */
async function saveSettings(patch, okMessage = '') {
  try {
    await store.updateSettings(patch);
    if (okMessage) toast(okMessage);
    return true;
  } catch (err) {
    console.error(err);
    toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
    return false;
  }
}

export async function confirmSignOut() {
  // Signing out clears this device's offline mirror and write queue;
  // changes that haven't reached the cloud yet would go with it.
  const unsynced = pendingWrites();
  const ok = await confirmDialog({
    title: t("ui.sign_out_question"),
    message: sharedInventory ? t('auth.sharedSignOut') : unsynced
      ? `${unsynced} change${unsynced === 1 ? ' hasn’t' : 's haven’t'} synced to your Puter account yet and will be lost if you sign out now. Everything already synced stays safe.`
      : 'Your inventory stays safe in your Puter account and will be here when you sign back in.',
    confirmLabel: t("ui.sign_out"),
    danger: unsynced > 0,
  });
  if (!ok) return;
  // Let sign-out finish before reloading, or the reload can cut off the
  // session teardown and come back still signed in.
  if (sharedInventory) {
    try {
      await signOutOfSharedInventory();
    } catch {
      toast(t('auth.incomplete'), { icon: 'wifiOff' });
      return;
    }
  } else {
    try { await puter.auth.signOut(); } catch {}
  }
  // The mirror and queue hold this account's data; the next person on
  // this browser must not browse it or replay it into their account.
  if (!sharedInventory) await releaseAccount().catch(() => {});
  location.reload();
}

export function settingsView() {
  const root = el('div.main-inner');
  renderInto(root);
  return root;
}

function renderInto(root) {
  clear(root);
  const s = store.settings;

  /* The export row and the snapshot row show live data; update them in
     place so the rest of the form never re-renders under the user (no
     focus loss). */
  const exportSubText = () => {
    const n = store.products.length;
    return t(n === 1 ? 'settings.productReimportable_one' : 'settings.productReimportable_other', { count: formatQty(n) });
  };
  const exportCount = el('span', {}, exportSubText());
  const backupList = el('div.settings-list');
  const onChange = () => {
    exportCount.textContent = exportSubText();
    renderBackupList();
  };
  store.addEventListener('change', onChange);
  root.destroy = () => store.removeEventListener('change', onChange);

  root.append(el('div.view-head', {},
    el('div', {},
      el('h1.view-title', {}, t("nav.settings")),
      el('p.view-sub', {}, t('settings.appearanceAccount'))
    )
  ));

  root.append(el('section', {},
    el('h2.section-title', {}, t("ui.help_resources")),
    el('div.row', {},
      el('a', { href: '/docs/', target: '_blank', rel: 'noopener' }, t("ui.documentation")),
      el('a', { href: '/guides/', target: '_blank', rel: 'noopener' }, t("ui.practical_guides"))
    )
  ));

  /* Appearance */
  const themeSeg = el('div.segmented', { role: 'group', 'aria-label': t("ui.theme") },
    THEMES.map((t) => el('button', {
      type: 'button',
      html: icon(t.icon, 14, 2),
      dataset: { theme: t.key },
      'aria-pressed': String((s.theme || 'system') === t.key),
      onclick: async () => {
        applyTheme(t.key);
        markTheme(t.key);
        // The theme is its own feedback; only a failure needs saying — and
        // then the screen goes back to the theme the account still holds.
        if (!await saveSettings({ theme: t.key })) {
          const held = store.settings.theme || 'system';
          applyTheme(held);
          markTheme(held);
        }
      },
    }, ` ${t.label}`))
  );

  function markTheme(key) {
    for (const b of themeSeg.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.theme === key));
    }
  }

  const currencyNames = new Intl.DisplayNames([language], { type: 'currency' });
  const currencySelect = el('select.select', {
    id: 'set-currency',
    'aria-label': t("ui.currency"),
    onchange: async () => {
      // Like the theme and threshold rows: a failed save goes back to
      // showing what the account actually holds, not what was picked.
      if (!await saveSettings({ currency: currencySelect.value }, t("settings.currencyUpdated"))) {
        currencySelect.value = store.settings.currency;
      }
    },
  }, CURRENCIES.map((c) => el('option', { value: c.code, selected: c.code === s.currency }, `${c.code} - ${language === 'en' ? c.name : currencyNames.of(c.code)}`)));

  const lowInput = el('input.input', {
    id: 'set-lowstock',
    type: 'number', min: 0, step: 1, inputmode: 'numeric',
    value: String(s.defaultLowStock),
    style: { maxWidth: '120px' },
    onchange: async () => {
      const n = lowInput.valueAsNumber;
      if (!Number.isFinite(n) || n < 0) { lowInput.value = String(store.settings.defaultLowStock); return; }
      const ok = await saveSettings({ defaultLowStock: Math.round(n) }, t("settings.defaultThresholdUpdated"));
      // Show what the account actually holds, not what was typed at it.
      if (!ok) lowInput.value = String(store.settings.defaultLowStock);
    },
  });

  /* --- Reorder planning ---
     Both feed suggestions only: a reorder point the form offers, and a
     quantity the reorder list proposes. Nothing here writes a threshold
     or places an order, which is why the defaults can be opinionated
     without changing what the account holds. */
  const safetyInput = el('input.input', {
    id: 'set-safety',
    type: 'number', min: 0, max: 365, step: 1, inputmode: 'numeric',
    value: String(s.safetyDays ?? DEFAULT_SAFETY_DAYS),
    style: { maxWidth: '120px' },
    onchange: async () => {
      const n = safetyInput.valueAsNumber;
      if (!Number.isFinite(n) || n < 0) { safetyInput.value = String(store.settings.safetyDays); return; }
      const ok = await saveSettings({ safetyDays: Math.min(365, Math.round(n)) }, t("settings.safetyDaysUpdated"));
      safetyInput.value = String(store.settings.safetyDays);
      if (!ok) return;
    },
  });

  const coverageInput = el('input.input', {
    id: 'set-coverage',
    type: 'number', min: 0, max: 365, step: 1, inputmode: 'numeric',
    value: String(s.coverageDays ?? 0),
    style: { maxWidth: '120px' },
    onchange: async () => {
      const n = coverageInput.valueAsNumber;
      if (!Number.isFinite(n) || n < 0) { coverageInput.value = String(store.settings.coverageDays); return; }
      const ok = await saveSettings({ coverageDays: Math.min(365, Math.round(n)) }, t("settings.coverageHorizonUpdated"));
      coverageInput.value = String(store.settings.coverageDays);
      if (!ok) return;
    },
  });

  const languageSelect = el('select.select', {
    id: 'set-language',
    onchange: () => {
      if (saveLanguage(languageSelect.value)) {
        location.reload();
        return;
      }
      languageSelect.value = language;
      toast(t('settings.languageSaveFailed'), { icon: 'circleAlert' });
    },
  }, languages.map(({ id, name }) => el('option', { value: id }, name)));
  languageSelect.value = language;

  root.append(
    el('h2.section-title', {}, t("ui.appearance")),
    el('div.settings-list', {},
      el('div.settings-row.row-stacks', {},
        el('div.grow', {},
          el('div.title', {}, t("ui.theme")),
          el('div.sub', {}, t('settings.systemTheme'))
        ),
        themeSeg
      ),
      el('div.settings-row.row-stacks', {},
        el('label.title.grow', { htmlFor: 'set-language' }, t('settings.language')),
        el('div.select-wrap.settings-control', {}, languageSelect)
      )
    ),

    el('h2.section-title', {}, t("nav.inventory")),
    el('div.settings-list', {},
      el('div.settings-row.row-stacks', {},
        el('div.grow', {},
          el('label.title', { htmlFor: 'set-currency' }, t("ui.currency")),
          el('div.sub', {}, t("settings.usedForCostsPricesAndStockValue"))
        ),
        el('div.select-wrap.settings-control', {}, currencySelect)
      ),
      el('div.settings-row.row-stacks', {},
        el('div.grow', {},
          el('label.title', { htmlFor: 'set-lowstock' }, t("settings.defaultLowstockThreshold")),
          el('div.sub', {}, t("settings.productsWithoutTheirOwnThresholdAlertAt"))
        ),
        lowInput
      )
    ),

    el('h2.section-title', {}, t("settings.reorderPlanning")),
    el('div.settings-list', {},
      el('div.settings-row.row-stacks', {},
        el('div.grow', {},
          el('label.title', { htmlFor: 'set-safety' }, t("settings.safetyDays")),
          el('div.sub', {}, t("settings.addedToTheSuppliersLeadTimeWhen"))
        ),
        safetyInput
      ),
      el('div.settings-row.row-stacks', {},
        el('div.grow', {},
          el('label.title', { htmlFor: 'set-coverage' }, t("settings.coverageHorizon")),
          el('div.sub', {}, t("settings.daysOfDemandASuggestedOrderAims"))
        ),
        coverageInput
      )
    ),

    el('h2.section-title', {}, t("ui.data")),
    el('div.settings-list', {},
      settingsButton('fileDown', t("ui.export_products_as_csv"), exportCount, () => {
        if (!store.products.length) {
          toast(t("ui.nothing_to_export_yet"), { icon: 'info' });
          return;
        }
        // Sorted by name like the products view's export, so the same
        // data always produces the same file wherever it's exported from.
        const csv = productsToCSV(sortProducts(store.products, 'name', 1), { locations: store.locations, suppliers: store.suppliers });
        downloadFile(`inventory-${dateStamp()}.csv`, csv);
        toast(t("ui.export_downloaded"), { icon: 'fileDown' });
      }),
      settingsButton('fileUp', t("ui.import_products_from_csv"), t("ui.match_by_sku_to_update_or_add_stock"), () => openImporter())
    ),

    el('h2.section-title', {}, t("ui.backup_restore")),
    backupList,
    el('p.small.muted', { style: { margin: '8px 4px 0' } },
      t("settings.aBackupHoldsEverythingACsvCant")),

    el('h2.section-title', {}, t("ui.danger_zone")),
    el('div.settings-list', {},
      settingsButton('trash', t("ui.erase_all_data"), t("settings.removesEveryProductLocationAndSupplier"), async () => {
        const ok = await confirmDialog({
          title: t("settings.eraseEverything"),
          message: t("settings.productsLocationsSuppliersAndHistoryAreCleared"),
          confirmLabel: t("ui.erase_all_data"),
        });
        if (!ok) return;
        try {
          await store.wipeAll();
          await store.updateSettings({ onboarded: false });
          toast(t("settings.allDataErased"), { icon: 'trash' });
          location.hash = '#/';
        } catch (err) {
          console.error(err);
          toast(err.message || t("settings.couldntEraseCheckYourConnection"), { icon: 'wifiOff' });
        }
      }, { danger: true })
    )
  );

  /* Backup & restore rows. Rebuilt on change so the snapshot row can
     appear (and age) as snapshots are taken. */
  const restoreInput = el('input', {
    type: 'file',
    accept: '.json,application/json',
    style: { display: 'none' },
    onchange: async () => {
      const file = restoreInput.files?.[0];
      // Reset first: picking the same file twice must fire change again.
      restoreInput.value = '';
      if (file) await restoreFromFile(file);
    },
  });

  function renderBackupList() {
    clear(backupList);
    const snap = store.latestSnapshot();
    const snapProducts = snap?.counts?.products || 0;
    append(backupList, [
      settingsButton('download', t("ui.download_backup"), t("settings.oneJsonFileWithEverythingInThis"), async () => {
        if (!store.hasData) {
          toast(t("settings.nothingToBackUpYet"), { icon: 'info' });
          return;
        }
        let archives;
        try {
          // A backup missing months it should hold is worse than no
          // backup: restoring it deletes those months for real.
          archives = await store.loadAllArchives();
        } catch (err) {
          console.error(err);
          toast(t("settings.couldntLoadOlderHistoryForTheBackup"), { icon: 'wifiOff' });
          return;
        }
        downloadFile(backupFilename(), JSON.stringify(buildBackup(store, Date.now(), archives), null, 2), 'application/json');
        toast(t("settings.backupDownloaded"), { icon: 'download' });
      }),
      settingsButton('upload', t("ui.restore_from_backup"), t("settings.replacesEverythingWithABackupFile"), () => restoreInput.click()),
      snap && settingsButton('rotateCcw', t("settings.restoreAutomaticSnapshot"),
        `${cap(timeAgo(snap.at))}, ${SNAPSHOT_REASONS[snap.reason] || t("settings.savedAutomatically")}`
          + t(snapProducts === 1 ? 'settings.product_one' : 'settings.product_other', { count: formatQty(snapProducts) }),
        () => restoreSnapshot(snap)),
    ]);
  }
  renderBackupList();
  root.append(restoreInput);

  async function restoreFromFile(file) {
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      toast(t("settings.thatFileIsntValidJson"), { icon: 'circleAlert' });
      return;
    }
    const res = validateBackup(parsed);
    if (!res.ok) {
      toast(res.error, { icon: 'circleAlert' });
      return;
    }
    const made = res.exportedAt ? t("settings.made", { date: new Date(res.exportedAt).toLocaleDateString(language, { month: 'short', day: 'numeric', year: 'numeric' }) }) : '';
    const ok = await confirmDialog({
      title: t("settings.restoreThisBackup"),
      message: t("settings.everythingCurrentlyInYourAccountIsReplaced", { summary: describeBackup(res.data), date: made }),
      confirmLabel: t("ui.restore"),
      danger: false,
    });
    if (!ok) return;
    await applyRestore(res.data);
  }

  async function restoreSnapshot(snap) {
    const data = await store.readSnapshot(snap.id);
    if (!data) {
      toast(t("settings.thatSnapshotIsNoLongerAvailable"), { icon: 'circleAlert' });
      return;
    }
    const ok = await confirmDialog({
      title: t("settings.restoreTheSnapshot"),
      message: t("settings.yourDataAsItWasEverythingCurrently", { time: timeAgo(snap.at), reason: SNAPSHOT_REASONS[snap.reason] || t("settings.savedAutomatically"), summary: describeBackup(data) }),
      confirmLabel: t("ui.restore"),
      danger: false,
    });
    if (!ok) return;
    await applyRestore(data);
  }

  async function applyRestore(data) {
    try {
      await store.restoreBackup(data);
      applyTheme(store.settings.theme || 'system');
      toast(t("settings.backupRestored"), { icon: 'rotateCcw' });
      location.hash = '#/';
    } catch (err) {
      console.error(err);
      toast(t("ui.couldnt_restore_check_your_connection"), { icon: 'wifiOff' });
    }
  }

  const displayName = store.user?.displayName || t("auth.employee");
  append(root, [
    el('h2.section-title', {}, t("ui.account")),
    el('div.settings-list', {},
      el('div.settings-row.row-stacks', {},
        el('span.user-avatar', {}, displayName.charAt(0).toUpperCase()),
        el('div.grow', {},
          el('div.title', {}, displayName),
          el('div.sub', {}, '使用飞书身份登录')
        ),
        el('button.btn.btn-secondary', { onclick: confirmSignOut }, t("ui.sign_out"))
      )
    ),
    !sharedInventory && el('p.small.muted', { style: { margin: '18px 4px' } },
      t("ui.inventory_stores_everything_in_your_own_puter_account_powered_by"),
      el('a', { href: 'https://developer.puter.com', target: '_blank', rel: 'noopener' }, 'Puter'), '.')
  ]);
}

function settingsButton(ic, title, sub, onclick, { danger = false } = {}) {
  return el(`button.settings-row${danger ? '.danger' : ''}`, { type: 'button', onclick },
    el('span.settings-ic', { html: icon(ic, 19, 1.8), style: danger ? { color: 'var(--danger)' } : null }),
    el('div.grow', {},
      el('div.title', {}, title),
      el('div.sub', {}, sub)
    ),
    el('span', { html: icon('chevR', 17), style: { color: 'var(--ink-3)' } })
  );
}
