import { language, t } from '../i18n/index.js';
import { formatQtyIn, isCountUnit, unitLabel } from '../lib/units.js';
import { formatQty } from '../lib/util.js';

export function countedText(key, count, values = {}) {
  return t(count === 1 ? `${key}_one` : `${key}_other`, { ...values, count: formatQty(count) });
}

export function orderUnit(unit, quantity) {
  return language === 'zh-CN' && isCountUnit(unit) ? t('ui.count_unit_each') : unitLabel(unit, quantity);
}

export function orderQty(quantity, unit) {
  return `${formatQtyIn(quantity, unit)} ${orderUnit(unit, quantity)}`;
}
