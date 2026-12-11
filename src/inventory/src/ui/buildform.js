import { t } from '../i18n/index.js';
/**
 * Build a kit: how many to make, where they land, and what it takes out
 * of stock to do it — spelled out before anything moves, because a build
 * is several removals and a receipt in one action.
 */

import { el, clear } from './dom.js';
import { icon } from './icons.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';
import { componentRows, componentsFor, buildableQty, kitUnitCost, limitingComponent } from '../lib/kits.js';
import { isCountUnit, roundQty, formatQtyIn, unitLabel, qtyWithUnit } from '../lib/units.js';
import { formatMoney } from '../lib/util.js';
import { UNASSIGNED } from '../lib/stock.js';

export function openBuildForm(productId, { onSaved } = {}) {
  const product = store.productById(productId);
  if (!product) return;
  const unit = product.unit;
  const counted = isCountUnit(unit);
  const most = buildableQty(product, store.products);
  const limit = limitingComponent(product, store.products);

  const qtyInput = el('input.input', {
    type: 'number', min: 0,
    step: counted ? 1 : 'any',
    inputmode: counted ? 'numeric' : 'decimal',
    value: String(most > 0 ? 1 : 0),
    'aria-label': t("buildform.howManyToBuild"),
    'data-autofocus': '',
    oninput: update,
  });

  const locSelect = store.locations.length
    ? el('select.select', { 'aria-label': t("buildform.whereTheBuiltKitsLand") },
      [...store.locations.map((l) => ({ id: l.id, name: l.name })), { id: UNASSIGNED, name: t('stock.locationUnassigned') }]
        .map((o) => el('option', { value: o.id, selected: o.id === (product.locationId || UNASSIGNED) }, o.name)))
    : null;

  const noteInput = el('input.input', { maxLength: 120, placeholder: t("buildform.egSaturdayPrep") });
  const takes = el('div.item-list', { style: { marginTop: '8px' } });
  const summary = el('p.hint', { 'aria-live': 'polite' });
  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, t("buildform.build"));

  const wanted = () => {
    const n = qtyInput.valueAsNumber;
    if (!Number.isFinite(n) || n <= 0) return 0;
    return roundQty(n, unit);
  };

  function update() {
    const n = wanted();
    const parts = componentsFor(product, n || 1, store.products);
    const unitCost = kitUnitCost(product, store.products);
    clear(takes);
    for (const row of componentRows(product, store.products)) {
      const need = parts.find((x) => x.productId === row.productId)?.qty ?? 0;
      const short = row.product && need > row.onHand;
      takes.append(el('div.item-row.row-stacks', {},
        el('span.item-ic', { className: `item-ic${short || row.missing ? ' warn' : ''}`, html: icon(short || row.missing ? 'alert' : 'package', 17) }),
        el('div.grow', {},
          el('div.title', {}, row.product?.name || t("buildform.deletedProduct")),
          el('div.cell-sub', {}, row.missing
            ? t("buildform.noLongerInTheProductsListThe")
            : t("buildform.onHandPer", { onHand: formatQtyIn(row.onHand, row.product.unit), quantity: formatQtyIn(row.qty, row.product.unit), unit: unitLabel(unit, 1) }))
        ),
        el('strong', { style: short ? { color: 'var(--warn)' } : null },
          `${formatQtyIn(need, row.product?.unit)} ${unitLabel(row.product?.unit, need)}`)
      ));
    }
    const enough = n > 0 && n <= most;
    submit.disabled = !enough;
    summary.textContent = !most
      ? (limit?.missing
        ? t("buildform.aComponentIsMissingFromTheProducts")
        : t("buildform.notEnoughToBuildEvenOne", { component: limit?.product?.name || 'components' }))
      : n > most
        ? t("buildform.onlyCanBeBuiltWithWhatsOn", { count: formatQtyIn(most, unit), component: limit?.product?.name })
        : t("buildform.takesOfComponents", { cost: formatMoney(unitCost * (n || 0), store.settings.currency) })
          + t("buildform.andAddsAtEach", { quantity: qtyWithUnit(n, unit), cost: formatMoney(unitCost, store.settings.currency) });
  }

  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const n = wanted();
      if (!n) return;
      submit.disabled = true;
      try {
        await store.buildKit(product.id, {
          qty: n,
          locationId: locSelect ? locSelect.value : undefined,
          note: noteInput.value,
        });
        toast(`Built ${formatQtyIn(n, unit)} × ${product.name}`, { icon: 'boxes' });
        modal.close();
        onSaved?.();
      } catch (err) {
        console.error(err);
        submit.disabled = false;
        toast(err?.message || t("buildform.couldntBuildCheckYourConnection"), { icon: 'wifiOff' });
      }
    },
  },
    el('p.confirm-message', { style: { marginBottom: '12px' } },
      el('strong', {}, product.name),
      most > 0
        ? t("buildform.enoughComponentsFor", { quantity: formatQtyIn(most, unit) })
        : t("buildform.notEnoughComponentsToBuildAny")),
    el('div.field', {},
      el('label', { htmlFor: 'build-qty' }, t("buildform.howMany")),
      Object.assign(qtyInput, { id: 'build-qty' })
    ),
    locSelect
      ? el('div.field', {},
        el('label', { htmlFor: 'build-loc' }, t("buildform.whereTheyLand")),
        el('div.select-wrap', {}, Object.assign(locSelect, { id: 'build-loc' }))
      )
      : null,
    el('div.field', {},
      el('label', {}, t("buildform.takesOutOfStock")),
      takes
    ),
    el('div.field', {},
      el('label', { htmlFor: 'build-note' }, t("ui.note")),
      Object.assign(noteInput, { id: 'build-note' })
    ),
    summary,
    submit
  );

  update();
  const modal = openModal({
    title: t("buildform.build"),
    content: form,
    unsaved: () => noteInput.value.trim() !== '',
  });
}
