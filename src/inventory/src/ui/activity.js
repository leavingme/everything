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
