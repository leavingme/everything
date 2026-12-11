import { t } from '../i18n/index.js';
/**
 * Variant families, in three small sheets:
 *
 *   openMakeFamilyForm(product)  — turn a product into the first variant
 *                                  of a family (conversion, not
 *                                  migration: same id, same stock, same
 *                                  history).
 *   openVariantForm(family)      — add a variant, seeded from the shared
 *                                  half so a second size is two fields.
 *   openFamilyForm(family)       — edit the shared half once instead of
 *                                  four times, or split the family up.
 *
 * Everything else in the app goes on treating a variant as the ordinary
 * product it is.
 */

import { el, clear, CODE_FIELD } from './dom.js';
import { icon } from './icons.js';
import { openModal, confirmDialog } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';
import { MAX_AXES, normalizeAxes, variantName, variantLabel } from '../lib/variants.js';
import { normalizeUnit, unitInputLabel, unitFromInput, roundQty, isCountUnit, formatQtyIn, unitLabel } from '../lib/units.js';

/** Axis names people actually use, offered as a starting point. */
const AXIS_SUGGESTIONS = ['size', 'colour', 'flavour', 'grind', 'length', 'pack']
  .map((axis) => t(`familyform.axis.${axis}`));
const SIZE = AXIS_SUGGESTIONS[0];

/* ---------- Make a family out of a product ---------- */

export function openMakeFamilyForm(product, { onSaved } = {}) {
  if (!product || product.familyId) return;

  const nameInput = el('input.input', {
    maxLength: 120,
    value: product.name,
    'aria-label': t("familyform.familyName"),
    placeholder: t("familyform.egCottonShirt"),
    oninput: syncPreview,
  });

  /* Up to two axes: a family with an "Add variant" row covers what a
     small shop keeps, and stops this becoming a merchandising system. */
  const axisInputs = [axisInput(SIZE), axisInput('')];
  function axisInput(value) {
    return el('input.input', {
      ...CODE_FIELD,
      maxLength: 24,
      value,
      list: 'family-axes',
      placeholder: t("familyform.egSize"),
      'aria-label': t("familyform.axisName"),
      oninput: () => { renderValues(); syncPreview(); },
    });
  }

  const valuesWrap = el('div.field-grid');
  const valueInputs = new Map();
  function renderValues() {
    const axes = axes_();
    clear(valuesWrap);
    for (const axis of axes) {
      const existing = valueInputs.get(axis);
      const input = existing || el('input.input', {
        maxLength: 40,
        placeholder: (axis === SIZE || axis === 'Size') ? t("familyform.egM") : t("familyform.egNavy"),
        'aria-label': t("familyform.ofThisOne", { axis: axis }),
        oninput: syncPreview,
      });
      valueInputs.set(axis, input);
      valuesWrap.append(el('div.field', {}, el('label', {}, t("familyform.thisOnes", { axis: axis.toLowerCase() })), input));
    }
  }

  const axes_ = () => normalizeAxes(axisInputs.map((i) => i.value));
  const values_ = () => {
    const out = {};
    for (const axis of axes_()) out[axis] = valueInputs.get(axis)?.value || '';
    return out;
  };

  const preview = el('p.hint', { 'aria-live': 'polite' });
  function syncPreview() {
    const axes = axes_();
    const family = { name: nameInput.value.trim() || product.name, axes };
    const label = variantLabel(values_(), axes);
    preview.textContent = axes.length
      ? t("familyform.thisProductBecomes", { name: variantName(family, values_()), hint: label ? '' : t("familyform.giveItAValueToTellIt") })
      : t("familyform.nameAtLeastOneAxisWhatMakes");
    submit.disabled = !axes.length;
  }

  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, t("familyform.makeItAFamily"));
  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const family = await store.createFamily(product.id, {
          name: nameInput.value,
          axes: axes_(),
          values: values_(),
        });
        modal.close();
        onSaved?.(family);
        toast(t("familyform.familyCreatedAddTheNextVariant"), {
          icon: 'boxes',
          action: { label: t("familyform.addVariant"), onClick: () => openVariantForm(family) },
        });
      } catch (err) {
        console.error(err);
        submit.disabled = false;
        toast(err?.message || t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
      }
    },
  },
    el('datalist', { id: 'family-axes' }, AXIS_SUGGESTIONS.map((a) => el('option', { value: a }))),
    el('p.confirm-message', { style: { marginBottom: '14px' } },
      el('strong', {}, product.name),
      t("familyform.keepsItsStockItsHistoryAndIts")
      + t("familyform.andTheDetailsItsVariantsShareMove")),
    el('div.field', {}, el('label', {}, t("familyform.familyName")), nameInput),
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, t("familyform.firstAxis")), axisInputs[0]),
      el('div.field', {}, el('label', {}, t("familyform.secondAxisOptionalMax", { max: MAX_AXES })), axisInputs[1])
    ),
    valuesWrap,
    preview,
    submit
  );

  renderValues();
  syncPreview();
  const modal = openModal({ title: t("familyform.makeThisAFamily"), content: form });
}

/* ---------- Add a variant ---------- */

export function openVariantForm(family, { onSaved } = {}) {
  if (!family) return;
  const unit = normalizeUnit(family.unit);
  const counted = isCountUnit(unit);

  const valueInputs = new Map();
  const valuesWrap = el('div.field-grid', {}, family.axes.map((axis) => {
    const input = el('input.input', {
      maxLength: 40,
      'aria-label': axis,
      placeholder: (axis === SIZE || axis === 'Size') ? t("familyform.egL") : t("familyform.egNavy"),
      oninput: syncPreview,
    });
    valueInputs.set(axis, input);
    return el('div.field', {}, el('label', {}, axis), input);
  }));

  const sku = el('input.input', { ...CODE_FIELD, maxLength: 60, placeholder: t("familyform.egShirtl") });
  const barcode = el('input.input', { ...CODE_FIELD, maxLength: 60, inputmode: 'numeric', placeholder: t("familyform.scanOrType") });
  const cost = el('input.input', { type: 'number', min: 0, step: '0.01', inputmode: 'decimal', placeholder: '0.00' });
  const quantity = el('input.input', {
    type: 'number', min: 0, step: counted ? 1 : 'any',
    inputmode: counted ? 'numeric' : 'decimal', value: '0',
  });

  const values_ = () => {
    const out = {};
    for (const axis of family.axes) out[axis] = valueInputs.get(axis)?.value || '';
    return out;
  };

  const preview = el('p.hint', { 'aria-live': 'polite' });
  const skuErr = el('p.field-error', { hidden: true });
  const barcodeErr = el('p.field-error', { hidden: true });
  function syncPreview() {
    const label = variantLabel(values_(), family.axes);
    preview.textContent = label
      ? t("familyform.addsSharingTheFamilysCategoryUnitSupplier", { name: variantName(family, values_()) })
      : t("familyform.giveItThatsWhatTellsItApart", { field: family.axes.length > 1 ? t("familyform.itsValues") : t("familyform.a", { axis: family.axes[0].toLowerCase() }) });
    submit.disabled = !label;
  }

  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, t("familyform.addVariant"));
  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const code = sku.value.trim();
      const clash = code ? store.productBySku(code) : null;
      skuErr.hidden = !clash;
      if (clash) {
        skuErr.textContent = t("familyform.alreadyUsesThisSku", { name: clash.name });
        sku.focus();
        return;
      }
      /* The same rule the product sheet applies: a barcode has to point
         at one product, and a scan resolves against barcodes and SKUs
         alike — so a code another product already answers to, under
         either name, would make one of them unfindable by the code
         printed on it. This sheet let it through. */
      const scanned = barcode.value.trim();
      const owner = scanned ? store.productByCode(scanned) : null;
      barcodeErr.hidden = !owner;
      if (owner) {
        const asBarcode = String(owner.barcode ?? '').trim().toLowerCase() === scanned.toLowerCase();
        barcodeErr.textContent = asBarcode
          ? t("productform.alreadyUsesThisBarcode", { name: owner.name })
          : t("productform.usesThisAsItsSkuAndA", { name: owner.name });
        barcode.focus();
        return;
      }
      submit.disabled = true;
      try {
        const created = await store.addVariant(family.id, {
          values: values_(),
          sku: code,
          barcode: barcode.value.trim(),
          cost: cost.value.trim() === '' ? undefined : Math.max(0, cost.valueAsNumber || 0),
          quantity: quantity.value.trim() === '' ? 0 : roundQty(quantity.valueAsNumber, unit),
        });
        toast(`${created.name} added`, { icon: 'boxes' });
        modal.close();
        onSaved?.(created);
      } catch (err) {
        console.error(err);
        submit.disabled = false;
        toast(err?.message || t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
      }
    },
  },
    el('p.confirm-message', { style: { marginBottom: '14px' } },
      t("familyform.aNewVariantOf"), el('strong', {}, family.name),
      t("familyform.onlyWhatDiffersIsAskedForThe")),
    valuesWrap,
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, 'SKU'), sku, skuErr),
      el('div.field', {}, el('label', {}, t("ui.barcode")), barcode, barcodeErr)
    ),
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, t("ui.purchase_cost_per_unit")), cost),
      el('div.field', {}, el('label', {}, t("ui.opening_stock")), quantity)
    ),
    preview,
    submit
  );

  syncPreview();
  const modal = openModal({
    title: t("products.addAVariant"),
    content: form,
    unsaved: () => [...valueInputs.values()].some((i) => i.value.trim() !== '')
      || sku.value.trim() !== '' || barcode.value.trim() !== ''
      || cost.value.trim() !== '' || quantity.value.trim() !== '0',
  });
}

/* ---------- Edit the family ---------- */

export function openFamilyForm(family, { onSaved } = {}) {
  if (!family) return;
  const variants = store.variantsOf(family.id);

  const f = {
    name: el('input.input', { maxLength: 120, value: family.name, required: true }),
    category: el('input.input', { maxLength: 60, value: family.category || '', placeholder: t("familyform.egClothing") }),
    unit: el('input.input', { ...CODE_FIELD, maxLength: 12, value: unitInputLabel(family.unit), placeholder: unitInputLabel() }),
    price: el('input.input', {
      type: 'number', min: 0, step: '0.01', inputmode: 'decimal',
      value: family.price ?? '', placeholder: t("ui.optional"),
    }),
    lowStock: el('input.input', {
      type: 'number', min: 0, step: 1, inputmode: 'numeric',
      value: family.lowStock ?? '', placeholder: t("productform.default", { threshold: store.settings.defaultLowStock }),
    }),
    supplier: el('select.select', {}),
    notes: el('textarea.textarea', { maxLength: 500, value: family.notes || '' }),
  };
  f.supplier.append(el('option', { value: '' }, t("bulkform.noSupplier")));
  for (const s of store.suppliers) {
    f.supplier.append(el('option', { value: s.id, selected: s.id === family.supplierId }, s.name));
  }

  const axisInputs = [0, 1].map((i) => el('input.input', {
    ...CODE_FIELD, maxLength: 24, value: family.axes[i] || '',
    list: 'family-axes-edit', placeholder: i ? t("ui.optional") : t("familyform.egSize"),
    'aria-label': t("familyform.axis", { number: i + 1 }),
  }));

  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, t(variants.length === 1 ? 'familyform.saveVariant_one' : 'familyform.saveVariant_other', { count: variants.length }));
  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const name = f.name.value.trim();
      if (!name) { f.name.focus(); return; }
      submit.disabled = true;
      try {
        await store.updateFamily(family.id, {
          name,
          axes: normalizeAxes(axisInputs.map((i) => i.value)),
          category: f.category.value.trim(),
          unit: unitFromInput(f.unit.value, family.unit),
          supplierId: f.supplier.value || null,
          price: f.price.value.trim() === '' ? null : Math.max(0, f.price.valueAsNumber || 0),
          lowStock: f.lowStock.value.trim() === '' ? null : Math.max(0, f.lowStock.valueAsNumber || 0),
          notes: f.notes.value.trim(),
        });
        toast(t("familyform.familySavedEveryVariantUpdated"), { icon: 'boxes' });
        modal.close();
        onSaved?.();
      } catch (err) {
        console.error(err);
        submit.disabled = false;
        toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
      }
    },
  },
    el('datalist', { id: 'family-axes-edit' }, AXIS_SUGGESTIONS.map((a) => el('option', { value: a }))),
    el('p.confirm-message', { style: { marginBottom: '14px' } },
      t("familyform.theseAreTheDetailsEveryVariantShares"),
      el('strong', {}, t(variants.length === 1 ? 'product.variant_one' : 'product.variant_other', { count: variants.length })),
      t("familyform.atOnce")),
    el('div.field', {}, el('label', {}, t("familyform.familyName")), f.name),
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, t("familyform.firstAxis")), axisInputs[0]),
      el('div.field', {}, el('label', {}, t("familyform.secondAxis")), axisInputs[1])
    ),
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, t("ui.category")), f.category),
      el('div.field', {}, el('label', {}, t("ui.unit_of_measure")), f.unit)
    ),
    el('div.field-grid', {},
      el('div.field', {}, el('label', {}, t("familyform.sellingPrice")), f.price),
      el('div.field', {}, el('label', {}, t("bulkform.lowStockAlertAt")), f.lowStock)
    ),
    el('div.field', {}, el('label', {}, t("ui.supplier")), el('div.select-wrap', {}, f.supplier)),
    el('div.field', {}, el('label', {}, t("ui.notes")), f.notes),
    variantList(),
    submit,
    el('div.form-actions', {},
      el('button.btn.btn-secondary', {
        type: 'button', html: icon('plus', 16, 2.2),
        onclick: () => { modal.close(); openVariantForm(family, { onSaved }); },
      }, t("productform.addVariant")),
      el('button.btn.btn-secondary', {
        type: 'button', html: icon('move', 16, 2),
        onclick: dissolve,
      }, t("familyform.splitUp"))
    )
  );

  /** What's in the family now, read-only: the edit is per variant. */
  function variantList() {
    if (!variants.length) return null;
    return el('div.field', {},
      el('label', {}, t("productform.variants")),
      el('div.stock-split', {}, variants.map((p) => el('div', {},
        el('span.grow', {}, variantLabel(p.axes, family.axes) || p.name,
          p.sku ? el('span.small.muted.mono', {}, ` ${p.sku}`) : null),
        el('strong', {}, `${formatQtyIn(p.quantity, p.unit)} ${unitLabel(p.unit, p.quantity)}`)
      )))
    );
  }

  async function dissolve() {
    const ok = await confirmDialog({
      title: t("familyform.splitThisFamilyUp"),
      message: t(variants.length === 1 ? 'familyform.itsVariantStayAsStandaloneProductsWith_one' : 'familyform.itsVariantStayAsStandaloneProductsWith_other', { count: variants.length }),
      confirmLabel: t("familyform.splitUp2"),
      danger: false,
    });
    if (!ok) return;
    try {
      const n = await store.dissolveFamily(family.id);
      toast(t(n === 1 ? 'familyform.splitIntoProduct_one' : 'familyform.splitIntoProduct_other', { count: n }), { icon: 'boxes' });
      modal.close();
      onSaved?.();
    } catch (err) {
      console.error(err);
      toast(t("familyform.couldntSplitCheckYourConnection"), { icon: 'wifiOff' });
    }
  }

  const state = () => JSON.stringify([
    f.name.value, f.category.value, f.unit.value, f.price.value, f.lowStock.value,
    f.supplier.value, f.notes.value, axisInputs.map((i) => i.value),
  ]);
  const opened = state();
  const modal = openModal({
    title: t("familyform.editFamily"),
    content: form,
    unsaved: () => state() !== opened,
  });
}
