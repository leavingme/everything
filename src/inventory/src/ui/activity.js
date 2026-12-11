import { t, language } from '../i18n/index.js';
import { activityLabel, kindLabel, reasonLabel } from '../lib/activity.js';
import { formatQtyIn, unitLabel } from '../lib/units.js';
import { UNASSIGNED_LABEL } from '../lib/stock.js';

export function displayKind(kind) {
  const label = kindLabel(kind);
  return label === 'Activity' ? t('activity.unknown') : t(`activity.kind.${kind}`);
}

export function displayReason(reason) {
  return reasonLabel(reason) ? t(`activity.reason.${reason}`) : '';
}

export function displayActivityTitle(entry) {
  if (language === 'en' || !entry.name || entry.productId) return entry.name || displayKind(entry.kind);

  if (entry.kind === 'import') {
    const counts = /^(\d+) added, (\d+) updated$/.exec(entry.name);
    if (counts) return t('activity.importSummary', { created: counts[1], updated: counts[2] });
  }

  const count = /^(\d+) products? (updated|archived|restored)$/.exec(entry.name);
  if (count && !entry.note?.startsWith('Family ') && count[2] === { bulk: 'updated', archive: 'archived', restore: 'restored' }[entry.kind]) {
    return t(`activity.batch.${count[2]}`, { count: count[1] });
  }
  return entry.name;
}

const systemActivityNotes = {
  order: [
    [/^(\d+) lines? ordered$/, 'activity.note.linesOrdered'],
    [/^Closed short; (\d+) lines? undelivered$/, 'activity.note.closedShort'],
    [/^Order cancelled$/, 'activity.note.orderCancelled'],
  ],
  bulk: [
    [/^Barcodes? assigned for labels$/, 'activity.note.labelsAssigned'],
    [/^Made a variant family \((.+)\)$/, 'activity.note.familyCreated'],
    [/^Family updated: (\d+) variants?$/, 'activity.note.familyUpdated'],
    [/^Family split into (\d+) standalone products?$/, 'activity.note.familySplit'],
  ],
  move: [
    [/^Location changed$/, 'activity.note.locationChanged'],
    [/^"(.+)" deleted$/, 'activity.note.locationDeleted'],
  ],
  recount: [
    [/^Now sold as a kit\. Its stock is its components’$/, 'activity.note.kitStock'],
    [/^Stocktake (\d{4}-\d{2}-\d{2}(?:: .+)?)$/, 'activity.note.stocktake'],
  ],
  add: [
    [/^Built (.+ × .+)$/, 'activity.note.built'],
  ],
  remove: [
    [/^Built (.+ × .+)$/, 'activity.note.built'],
    [/^Kit sold$/, 'activity.note.kitSold'],
    [/^Kit sold: (.+)$/, 'activity.note.kitSoldWithNote'],
    [/^Take-out (\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?:: .+)?)$/, 'activity.note.takeout'],
  ],
};

export function displayActivityNote(entry) {
  if (language === 'en' || !entry.note) return entry.note;
  for (const [pattern, key] of systemActivityNotes[entry.kind] || []) {
    const match = pattern.exec(entry.note);
    if (match) return t(key, { detail: match[1] });
  }
  return entry.note;
}

export function displayActivity(entry) {
  if (language === 'en') return activityLabel(entry);

  const quantity = (value) => {
    const count = formatQtyIn(value, entry.unit);
    const unit = unitLabel(entry.unit, value);
    return unit === 'unit' || unit === 'units' ? t('history.count_unit', { count }) : `${count} ${unit}`;
  };
  const locationName = entry.locationName;
  if (entry.kind === 'move') {
    return t('activity.transfer', {
      quantity: quantity(entry.moved),
      from: !locationName || locationName === UNASSIGNED_LABEL ? t('stock.locationUnassigned') : locationName,
      to: !entry.toLocationName || entry.toLocationName === UNASSIGNED_LABEL ? t('stock.locationUnassigned') : entry.toLocationName,
    });
  }
  if (['add', 'remove', 'recount'].includes(entry.kind)) {
    const location = locationName && locationName !== UNASSIGNED_LABEL ? t('activity.at', { location: locationName }) : '';
    const action = (entry.kind === 'remove' && displayReason(entry.reason)) || displayKind(entry.kind);
    return t('activity.balance', { action, location, quantity: quantity(entry.quantity) });
  }
  return displayKind(entry.kind);
}

const stockErrors = {
  'Product not found': 'ui.product_not_found',
  'Location not found': 'stock.locationMissing',
  'Nothing to move': 'stock.nothingToMove',
  'Sell-as kits hold component stock only. Receive or count their components instead.': 'stock.kitReceive',
};

export function stockErrorMessage(error, fallback) {
  const key = stockErrors[error?.message];
  return key ? t(key) : (language === 'en' && error?.message) || t(fallback);
}
