import { t } from '../i18n/index.js';
import { el } from './dom.js';
import { openModal, confirmDialog } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';

export function openSupplierForm(supplier = null, { onSaved } = {}) {
  const isEdit = !!supplier;
  let fieldN = 0;

  const f = {
    name: el('input.input', { required: true, maxLength: 120, value: supplier?.name || '', placeholder: t('suppliers.nameExample') }),
    contact: el('input.input', { maxLength: 120, value: supplier?.contact || '', placeholder: t('suppliers.contact') }),
    email: el('input.input', { type: 'email', maxLength: 120, value: supplier?.email || '', placeholder: 'orders@example.com' }),
    phone: el('input.input', { type: 'tel', maxLength: 40, value: supplier?.phone || '', placeholder: t('suppliers.phoneExample') }),
    website: el('input.input', { maxLength: 160, value: supplier?.website || '', placeholder: 'example.com' }),
    leadTimeDays: el('input.input', {
      type: 'number', min: 0, step: 1, inputmode: 'numeric',
      value: supplier?.leadTimeDays ?? '', placeholder: t('suppliers.leadTimeExample'),
    }),
    minOrder: el('input.input', {
      type: 'number', min: 0, step: '0.01', inputmode: 'decimal',
      value: supplier?.minOrder ?? '', placeholder: t('ui.optional'),
    }),
    notes: el('textarea.textarea', { maxLength: 500, value: supplier?.notes || '', placeholder: t('suppliers.notesExample') }),
  };

  /** A positive whole number of days / amount of money, or null. */
  const posIntOrNull = (v) => (Number.isFinite(v) && Math.round(v) > 0 ? Math.round(v) : null);
  const posMoneyOrNull = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null);

  const nameErr = el('p.field-error', { id: 'sup-name-error', hidden: true }, t('suppliers.nameRequired'));
  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, isEdit ? t('ui.save_changes') : t('suppliers.add'));

  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const name = f.name.value.trim();
      nameErr.hidden = !!name;
      f.name.setAttribute('aria-invalid', String(!name));
      if (!name) { f.name.focus(); return; }
      const data = {
        name,
        contact: f.contact.value.trim(),
        email: f.email.value.trim(),
        phone: f.phone.value.trim(),
        website: f.website.value.trim(),
        leadTimeDays: posIntOrNull(f.leadTimeDays.valueAsNumber),
        minOrder: posMoneyOrNull(f.minOrder.valueAsNumber),
        notes: f.notes.value.trim(),
      };
      submit.disabled = true;
      try {
        if (isEdit) await store.updateSupplier(supplier.id, data);
        else await store.addSupplier(data);
        toast(isEdit ? t('suppliers.saved') : t('suppliers.added'));
        modal.close();
        onSaved?.();
      } catch (err) {
        console.error(err);
        submit.disabled = false;
        toast(t('ui.couldnt_save_check_your_connection'), { icon: 'wifiOff' });
      }
    },
  },
    field(t('suppliers.name'), f.name, { error: nameErr, required: true }),
    el('div.field-grid', {},
      field(t('suppliers.contact'), f.contact),
      field(t('suppliers.phone'), f.phone),
      field(t('suppliers.email'), f.email),
      field(t('suppliers.website'), f.website)
    ),
    el('div.field-grid', {},
      field(t('suppliers.leadTimeField'), f.leadTimeDays, { hint: t('suppliers.leadTimeHint') }),
      field(t('suppliers.minimumOrder'), f.minOrder, { hint: t('suppliers.minimumHint', { currency: store.settings.currency }) })
    ),
    field(t('ui.notes'), f.notes),
    submit,
    isEdit && el('button.btn.btn-ghost.btn-block', {
      type: 'button',
      style: { color: 'var(--danger)', marginTop: '8px' },
      onclick: async () => {
        const count = store.products.filter((p) => p.supplierId === supplier.id).length;
        const ok = await confirmDialog({
          title: t('suppliers.deleteQuestion'),
          message: count
            ? t(count === 1 ? 'suppliers.deleteWithProducts_one' : 'suppliers.deleteWithProducts_other', {
              name: supplier.name, count,
            })
            : t('suppliers.deleteMessage', { name: supplier.name }),
        });
        if (!ok) return;
        try {
          await store.deleteSupplier(supplier.id);
          toast(t('suppliers.deleted'), { icon: 'trash' });
          modal.close();
          onSaved?.();
        } catch (err) {
          console.error(err);
          toast(t('ui.couldnt_delete_check_your_connection'), { icon: 'wifiOff' });
        }
      },
    }, t('suppliers.delete'))
  );

  /* Unsaved typing must survive a mistap on the scrim. */
  const state = () => JSON.stringify(Object.values(f).map((n) => n.value));
  const opened = state();

  const modal = openModal({
    title: isEdit ? t('suppliers.edit') : t('suppliers.new'),
    content: form,
    unsaved: () => state() !== opened,
  });

  function field(label, control, { error = null, hint = null, required = false } = {}) {
    const id = `sf-${++fieldN}`;
    control.id = id;
    // The hint is what the field means — "In USD; orders below it get
    // flagged" is the only statement of the currency, and of what the
    // number does. Next to the field it reached nobody who can't see it.
    const hintNode = hint ? el('p.hint', { id: `${id}-hint` }, hint) : null;
    const describedBy = [hintNode?.id, error?.id].filter(Boolean).join(' ');
    if (describedBy) control.setAttribute('aria-describedby', describedBy);
    if (required) control.setAttribute('aria-required', 'true');
    return el('div.field', {},
      el('label', { htmlFor: id }, label, required ? el('span', { 'aria-hidden': 'true' }, ' *') : null),
      control, hintNode, error);
  }
}
