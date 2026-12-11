import { t } from '../i18n/index.js';
import { displayActivityNote } from '../ui/activity.js';
/**
 * Take out: a basket of stock leaving in one pass. Scan or search items
 * in, adjust the odd line, commit once — instead of one dialog per
 * product, which is the same work five times over at the busiest moment
 * of the day.
 *
 * Shaped like the count sheet on purpose: the same wedge scanning, the
 * same in-place row updates so typing survives a re-render, the same
 * resumable session behind it. Nothing new to learn, nothing new to
 * maintain.
 */

import { el, clear, append, CODE_FIELD } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../lib/store.js';
import {
  takeoutTotals, takeoutRef, lineReason, lineLocation, linePrice, lineAvailable,
} from '../lib/takeout.js';
import { REMOVAL_REASONS } from '../lib/activity.js';
import { displayReason } from '../ui/activity.js';
import { UNASSIGNED, stockAt } from '../lib/stock.js';
import { activeProducts } from '../lib/inventory.js';
import { kitMode, recipeSummary } from '../lib/kits.js';
import { searchRank } from '../lib/search.js';
import { isCountUnit, formatQtyIn, unitLabel, qtyWithUnit } from '../lib/units.js';
import { formatMoney, formatQty, timeAgo, debounce } from '../lib/util.js';
import { openScanner, listenForScans } from '../ui/scanner.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { openProductForm } from '../ui/productform.js';
import { toast } from '../ui/toast.js';

export function takeoutView() {
  const root = el('div.main-inner');

  /* Sheet-local state that survives re-renders. */
  const ui = { query: '', flashId: '' };

  /* Like the count sheet: the basket is built once and updated in place,
     because every change here is a quantity being typed into one of its
     rows — a rebuild would destroy the field under the cursor. */
  let sheet = null;
  let showing = '';

  const render = () => renderInto();
  store.addEventListener('change', render);

  /* A USB/Bluetooth scanner just types: while this view is open, a burst
     of keystrokes ending in Enter is an item joining the basket. */
  const stopWedge = listenForScans((code) => { handleScan(code); });

  root.destroy = () => {
    store.removeEventListener('change', render);
    stopWedge();
  };

  function renderInto() {
    const next = store.takeout ? 'basket' : 'start';
    if (next !== showing) {
      showing = next;
      sheet = null;
      clear(root);
      if (next === 'basket') buildSheet();
      else renderStart();
      return;
    }
    if (next === 'basket') refreshSheet();
  }

  /* ---------- Start screen ---------- */

  function renderStart() {
    let reason = 'sold';
    let locationId = null;

    const reasonChips = el('div.chips', { role: 'group', 'aria-label': t("ui.reason") },
      REMOVAL_REASONS.map((r) => el('button.chip', {
        type: 'button',
        dataset: { key: r.key },
        'aria-pressed': String(reason === r.key),
        onclick: () => {
          reason = r.key;
          for (const b of reasonChips.querySelectorAll('.chip')) {
            b.setAttribute('aria-pressed', String(b.dataset.key === r.key));
          }
        },
      }, displayReason(r.key)))
    );

    const locSelect = el('select.select', {
      id: 'to-loc',
      'aria-label': t("ui.where_the_stock_leaves_from"),
      onchange: () => { locationId = locSelect.value === '*' ? null : locSelect.value; },
    },
      el('option', { value: '*' }, t("ui.each_products_own_location")),
      store.locations.map((l) => el('option', { value: l.id }, l.name)),
      el('option', { value: UNASSIGNED }, t('stock.locationUnassigned'))
    );

    const noteInput = el('input.input', {
      id: 'to-note', maxLength: 120, placeholder: t("takeout.egSaturdayMarketJob204"),
    });

    const start = el('button.btn.btn-primary', { html: icon('packageMinus', 16, 2) }, t("takeout.startABasket"));
    start.onclick = async () => {
      start.disabled = true;
      try {
        await store.startTakeout({ reason, locationId, note: noteInput.value });
      } catch (err) {
        console.error(err);
        start.disabled = false;
        toast(t("ui.couldnt_start_check_your_connection"), { icon: 'wifiOff' });
      }
    };

    // append(), not root.append(): the last child is conditional, and a
    // raw append would print the word "null" where it isn't there.
    append(root, [
      el('div.view-head', {},
        el('div', {},
          el('h1.view-title', {}, t("stock.takeOut")),
          el('p.view-sub', {}, t("ui.scan_a_whole_basket_of_stock_out_in_one_pass"))
        )
      ),
      el('div.card', {},
        el('div.field', {}, el('label', {}, t("ui.reason")), reasonChips),
        el('div.field-grid', {},
          el('div.field', {},
            el('label', { htmlFor: 'to-loc' }, t("ui.from")),
            el('div.select-wrap', {}, locSelect)
          ),
          el('div.field', {},
            el('label', { htmlFor: 'to-note' }, t("ui.note")),
            noteInput
          )
        ),
        el('p.small.muted', {},
          t("takeout.theseApplyToTheWholeBasketAny")
          + t("takeout.scanOrSearchItemsInARepeat")
          + t("takeout.theBasketKeepsItselfSavedSoA")
          + t("takeout.andNothingLeavesStockUntilYouCommit")),
        el('div.row', { style: { marginTop: '12px' } }, el('div.grow'), start)
      ),
      !activeProducts(store.products).length
        ? el('div.card', {}, el('div.empty', {},
          el('div.empty-icon', { html: icon('package', 26) }),
          el('h3', {}, t("ui.nothing_to_take_out_yet")),
          el('p', {}, t("ui.add_or_import_some_products_first")),
          el('button.btn.btn-primary', { onclick: () => openProductForm() }, t("ui.add_product"))
        ))
        : null,
    ]);
  }

  /* ---------- Basket ---------- */

  /** Build the basket's lasting chrome; contents follow in refreshSheet. */
  function buildSheet() {
    const search = el('input.input', {
      // Codes are typed and scanned in here as often as names.
      ...CODE_FIELD,
      type: 'search',
      value: ui.query,
      placeholder: t("ui.scan_or_search_a_product_to_add"),
      'aria-label': t("ui.add_a_product_to_the_basket"),
      oninput: debounce(() => { ui.query = search.value; renderSuggestions(); }, 150),
      onkeydown: (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        // A wedge scanner types its code and presses Enter; so does
        // someone who typed a code by hand. Either way the first match
        // joins the basket and the box clears for the next one.
        const code = search.value.trim();
        if (!code) return;
        const exact = store.productByCode(code);
        if (exact) { addProduct(exact.id); clearSearch(); return; }
        const first = suggestionsFor(code)[0];
        if (first) { addProduct(first.id); clearSearch(); return; }
        toast(t('takeout.codeMissing', { code }), { icon: 'circleAlert' });
      },
    });

    const suggestions = el('div.takeout-suggestions', { hidden: true });
    const subLine = el('p.view-sub');
    const totalsLine = el('p.small.muted', { 'aria-live': 'polite', style: { margin: 0 } });
    const commitBtn = el('button.btn.btn-primary', {
      html: icon('check', 16, 2.2),
      onclick: () => openReview(),
    }, t("takeout.reviewTakeOut"));
    const listWrap = el('div');
    const defaultsBar = el('div.toolbar');

    root.append(
      el('div.view-head', {},
        el('div', {},
          el('h1.view-title', {}, t("stock.takeOut")),
          subLine
        ),
        el('div.view-actions', {},
          el('button.btn.btn-secondary.scan-btn', { html: icon('barcode', 16, 2), onclick: startScanning }, " " + t("ui.scan")),
          el('button.btn.btn-ghost', { onclick: cancelBasket }, t("ui.discard")),
          commitBtn
        )
      ),
      el('div.toolbar', {},
        el('div.searchbox', { html: icon('search', 16, 2) }, search),
        el('div.grow'),
        totalsLine
      ),
      suggestions,
      defaultsBar,
      listWrap
    );

    sheet = { search, suggestions, listWrap, subLine, totalsLine, commitBtn, defaultsBar, defaults: null, rows: new Map(), key: null };
    refreshSheet();
  }

  function clearSearch() {
    if (!sheet) return;
    sheet.search.value = '';
    ui.query = '';
    renderSuggestions();
    sheet.search.focus();
  }

  /** Products a typed query could mean, best first. */
  function suggestionsFor(query) {
    return searchRank(
      activeProducts(store.products),
      query,
      (p) => [p.name, p.sku, p.barcode],
      { limit: 6 }
    );
  }

  function renderSuggestions() {
    if (!sheet) return;
    const q = ui.query.trim();
    clear(sheet.suggestions);
    sheet.suggestions.hidden = !q;
    if (!q) return;
    const rows = suggestionsFor(q);
    if (!rows.length) {
      sheet.suggestions.append(el('p.small.muted', { style: { margin: '0 2px 8px' } },
        t("takeout.nothingMatches", { query: q })));
      return;
    }
    sheet.suggestions.append(el('div.item-list', {}, rows.map((p) => el('button.item-row', {
      type: 'button',
      onclick: () => { addProduct(p.id); clearSearch(); },
    },
      el('span.item-ic', { html: icon('package', 17) }),
      el('div.grow', {},
        el('div.title', {}, p.name),
        el('div.sub', {}, [
          t("takeout.onHand", { quantity: qtyWithUnit(p.quantity, p.unit) }),
          p.sku,
          p.price ? formatMoney(p.price, store.settings.currency) : null,
        ].filter(Boolean).join(' · '))
      ),
      el('span.small.muted', { html: icon('plus', 16, 2.2) })
    ))));
  }

  async function addProduct(productId) {
    try {
      const line = await store.addToTakeout(productId);
      if (line) ui.flashId = line.id;
      render();
      scrollToLine(ui.flashId);
    } catch (err) {
      console.error(err);
      toast(t("ui.couldnt_add_that_check_your_connection"), { icon: 'wifiOff' });
    }
  }

  function scrollToLine(lineId) {
    if (!lineId) return;
    requestAnimationFrame(() => {
      const node = root.querySelector(`[data-line="${CSS.escape(lineId)}"]`);
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      node?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    });
  }

  function refreshSheet() {
    if (!sheet) return;
    const session = store.takeout;
    const totals = takeoutTotals(session, store.products);
    const currency = store.settings.currency;
    sheet.subLine.textContent = t('takeout.started', { reason: displayReason(session.reason), time: timeAgo(session.startedAt) });
    sheet.totalsLine.textContent = totals.lines
      ? [
        t(totals.lines === 1 ? 'takeout.line_one' : 'takeout.line_other', { count: formatQty(totals.lines) }),
        totals.units ? `${formatQty(totals.units)} ${unitLabel('each', totals.units)}` : null,
        totals.revenue ? t("takeout.in", { amount: formatMoney(totals.revenue, currency) }) : null,
      ].filter(Boolean).join(' · ')
      : t("ui.nothing_in_the_basket_yet");
    sheet.commitBtn.disabled = !totals.lines;
    renderDefaults(session);
    renderRows(session);
  }

  /**
   * What the whole basket leaves under — changeable mid-basket, and so
   * built once and synced after, like the lines below it. Changing one
   * of these saves, which re-renders the sheet: rebuilding the bar here
   * destroyed the very select the user had just used, dropping keyboard
   * focus to the page.
   *
   * The options are only rebuilt when the location list itself changes,
   * which is the one thing that can make them stale.
   */
  function renderDefaults(session) {
    const locKey = store.locations.map((l) => `${l.id}\u0000${l.name}`).join('\n');
    if (sheet.defaults?.locKey === locKey) {
      syncDefaults(session);
      return;
    }

    const save = (patch) => store.setTakeoutDefaults(patch)
      .catch(() => toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' }));

    const reasonSelect = el('select.select', {
      'aria-label': t("ui.reason_for_the_whole_basket"),
      onchange: () => save({ reason: reasonSelect.value }),
    }, REMOVAL_REASONS.map((r) => el('option', { value: r.key }, displayReason(r.key))));

    const locSelect = el('select.select', {
      'aria-label': t("ui.where_the_whole_basket_leaves_from"),
      onchange: () => save({ locationId: locSelect.value === '*' ? null : locSelect.value }),
    },
      el('option', { value: '*' }, t("ui.each_products_own_location")),
      store.locations.map((l) => el('option', { value: l.id }, l.name)),
      el('option', { value: UNASSIGNED }, t('stock.locationUnassigned'))
    );

    const noteInput = el('input.input', {
      maxLength: 120,
      placeholder: t("ui.note_for_the_whole_basket"),
      'aria-label': t("ui.note_for_the_whole_basket"),
      onchange: () => save({ note: noteInput.value }),
    });

    sheet.defaults = { locKey, reasonSelect, locSelect, noteInput };
    clear(sheet.defaultsBar);
    sheet.defaultsBar.append(
      el('div.select-wrap', {}, reasonSelect),
      el('div.select-wrap', {}, locSelect),
      el('div.grow', { style: { minWidth: '160px' } }, noteInput)
    );
    syncDefaults(session);
  }

  /** Bring those controls up to date without replacing them. */
  function syncDefaults(session) {
    const { reasonSelect, locSelect, noteInput } = sheet.defaults;
    reasonSelect.value = session.reason;
    // A string — '' included — is a real bucket; null means "each
    // product's own", which the '*' option stands for.
    locSelect.value = typeof session.locationId === 'string' ? session.locationId : '*';
    // Never overwrite a note being typed: this runs on every keystroke
    // landing in a line's quantity.
    if (document.activeElement !== noteInput) noteInput.value = session.note || '';
  }

  /**
   * Reconcile the basket's rows. While the same lines are on screen —
   * which is every quantity typed — each row is updated in place, so the
   * field being typed into survives and Tab reaches the next one.
   */
  function renderRows(session) {
    const lines = session.lines;
    const key = lines.map((l) => l.id).join('\n');
    if (key === sheet.key) {
      for (const line of lines) syncRow(session, line);
      return;
    }
    sheet.key = key;
    sheet.rows.clear();
    clear(sheet.listWrap);

    if (!lines.length) {
      sheet.listWrap.append(el('div.card', {}, el('div.empty', {},
        el('div.empty-icon', { html: icon('barcode', 26) }),
        el('h3', {}, t("ui.scan_the_first_item")),
        el('p', {}, t("ui.point_a_scanner_at_it_or_search_for_it_above_each_scan"))
      )));
      return;
    }
    sheet.listWrap.append(el('div.item-list', {}, lines.map((l) => lineRow(session, l))));
  }

  function lineRow(session, line) {
    const product = store.productById(line.productId);
    const unit = product?.unit ?? line.unit;
    const whole = isCountUnit(unit);
    const currency = store.settings.currency;

    const qtyInput = el('input.input.order-qty', {
      type: 'number', min: 0,
      step: whole ? 1 : 'any',
      inputmode: whole ? 'numeric' : 'decimal',
      value: String(line.qty),
      'aria-label': t("takeout.quantityOf", { name: line.name }),
      onchange: () => {
        const v = qtyInput.valueAsNumber;
        if (!Number.isFinite(v) || v <= 0) {
          // A cleared or zero quantity is a line being taken out of the
          // basket, which is what the X does — say so rather than
          // committing a line that removes nothing.
          qtyInput.value = String(line.qty);
          toast(t("ui.use_the_to_take_a_line_out_of_the_basket"), { icon: 'info' });
          return;
        }
        store.setTakeoutLine(line.id, { qty: v })
          .catch(() => toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' }));
      },
    });

    const priceInput = el('input.input.order-qty', {
      type: 'number', min: 0, step: '0.01', inputmode: 'decimal',
      value: line.price === null || line.price === undefined ? '' : String(line.price),
      placeholder: t("ui.unpriced"),
      'aria-label': t("takeout.salePricePerOf", { unit: unitLabel(unit, 1), name: line.name }),
      onchange: () => {
        store.setTakeoutLine(line.id, { price: priceInput.value.trim() === '' ? null : priceInput.valueAsNumber })
          .catch(() => toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' }));
      },
    });

    const sub = el('div.sub');
    const mark = el('span.item-ic', { html: icon('packageMinus', 17) });
    const unitTag = el('span.small.muted', {}, unitLabel(unit, line.qty));

    const node = el('div.item-row.row-stacks', { dataset: { line: line.id } },
      mark,
      el('div.grow', {},
        el('div.title', {}, line.name),
        sub
      ),
      el('div.order-qty-wrap', {}, qtyInput, unitTag),
      el('div.order-qty-wrap.takeout-price', {}, priceInput, el('span.small.muted', {}, currencySymbol(currency))),
      // One group, so a narrow row wraps both buttons together instead
      // of stranding the ✕ on a line of its own.
      el('div.takeout-line-actions', {},
        el('button.icon-btn', {
          type: 'button',
          html: icon('more', 16),
          'aria-label': t("takeout.optionsFor", { name: line.name }),
          title: t("ui.reason_location_note"),
          onclick: () => openLineOptions(line.id),
        }),
        el('button.icon-btn', {
          type: 'button',
          html: icon('x', 16),
          'aria-label': t("takeout.takeOutOfTheBasket", { name: line.name }),
          title: t("ui.remove_line"),
          onclick: () => store.removeTakeoutLine(line.id)
            .catch(() => toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' })),
        })
      )
    );
    sheet.rows.set(line.id, { node, qtyInput, priceInput, sub, mark, unitTag });
    syncRow(session, line);
    if (ui.flashId === line.id) {
      node.classList.add('count-flash');
      ui.flashId = '';
    }
    return node;
  }

  /** Bring one already-rendered row up to date without replacing it. */
  function syncRow(session, line) {
    const parts = sheet.rows.get(line.id);
    if (!parts) return;
    const { node, qtyInput, priceInput, sub, mark, unitTag } = parts;
    const product = store.productById(line.productId);
    const unit = product?.unit ?? line.unit;
    // "2 units", not "2 unit": the quantity is edited in place, so the
    // word beside it has to follow.
    unitTag.textContent = unitLabel(unit, line.qty);
    const available = lineAvailable(session, line, product, store.products);
    const short = product && line.qty > available;
    // A sell-as-kit's components leave their own shelves, so there is no
    // one place for this line to name.
    const sellKit = product && kitMode(product) === 'sell';
    const reason = lineReason(session, line);
    const price = linePrice(session, line);
    const own = [];
    if (line.reason) own.push(displayReason(line.reason));
    if (typeof line.locationId === 'string') own.push(store.locationDisplayName(line.locationId));

    if (document.activeElement !== qtyInput) qtyInput.value = String(line.qty);
    if (document.activeElement !== priceInput) {
      priceInput.value = line.price === null || line.price === undefined ? '' : String(line.price);
    }
    // Only a sale has a price; a write-off's field would be a number
    // with nowhere to go.
    priceInput.closest('.takeout-price').hidden = reason !== 'sold';

    sub.textContent = [
      !product
        ? t("ui.no_longer_in_the_products_list")
        : (sellKit
          ? t("takeout.availableFrom", { quantity: formatQtyIn(available, unit), recipe: recipeSummary(product, store.products) })
          : t("takeout.at", { quantity: formatQtyIn(available, unit), location: store.locationDisplayName(lineLocation(session, line, product)) })),
      own.length ? own.join(' · ') : null,
      line.note || null,
      price !== null && line.qty ? t("takeout.in", { amount: formatMoney(price * line.qty, store.settings.currency) }) : null,
    ].filter(Boolean).join(' · ');

    node.classList.toggle('line-short', !!short || !product);
    mark.className = `item-ic${short || !product ? ' warn' : ''}`;
    mark.innerHTML = icon(short || !product ? 'alert' : 'packageMinus', 17);
    if (ui.flashId === line.id) {
      ui.flashId = '';
      node.classList.remove('count-flash');
      void node.offsetWidth;
      node.classList.add('count-flash');
    }
  }

  /* ---------- One line's own reason, location, and note ---------- */

  function openLineOptions(lineId) {
    const session = store.takeout;
    const line = session?.lines.find((l) => l.id === lineId);
    if (!line) return;
    const product = store.productById(line.productId);

    const reasonSelect = el('select.select', { id: 'tol-reason' },
      el('option', { value: '', selected: !line.reason }, t('takeout.basketReason', { reason: displayReason(session.reason) })),
      REMOVAL_REASONS.map((r) => el('option', { value: r.key, selected: line.reason === r.key }, displayReason(r.key)))
    );

    // What "inherit" actually resolves to for this line, named: the
    // basket's location, or — when the basket says "each product's own"
    // — this product's own.
    const inherited = typeof session.locationId === 'string'
      ? t("takeout.sameAsTheBasket", { location: store.locationDisplayName(session.locationId) })
      : t("takeout.itsOwnLocation", { location: store.locationDisplayName(lineLocation(session, {}, product)) });
    const locSelect = el('select.select', { id: 'tol-loc' },
      el('option', { value: '*', selected: typeof line.locationId !== 'string' }, inherited),
      store.locations.map((l) => el('option', {
        value: l.id, selected: line.locationId === l.id,
      }, `${l.name}${product ? `: ${formatQtyIn(stockAt(product, l.id), product.unit)}` : ''}`)),
      el('option', { value: UNASSIGNED, selected: line.locationId === UNASSIGNED }, t('stock.locationUnassigned'))
    );

    const noteInput = el('input.input', {
      id: 'tol-note', maxLength: 120, value: line.note || '',
      placeholder: session.note || t("ui.same_as_the_basket"),
    });

    const save = el('button.btn.btn-primary.btn-block', { type: 'submit' }, t("ui.save_line"));
    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        save.disabled = true;
        try {
          await store.setTakeoutLine(line.id, {
            reason: reasonSelect.value,
            locationId: locSelect.value === '*' ? null : locSelect.value,
            note: noteInput.value,
          });
          modal.close();
        } catch (err) {
          console.error(err);
          save.disabled = false;
          toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
        }
      },
    },
      el('p.confirm-message', { style: { marginBottom: '14px' } },
        el('strong', {}, line.name),
        line.sku ? el('span.muted.mono', {}, `  ${line.sku}`) : null),
      el('div.field', {}, el('label', { htmlFor: 'tol-reason' }, t("ui.reason")), el('div.select-wrap', {}, reasonSelect)),
      el('div.field', {}, el('label', { htmlFor: 'tol-loc' }, t("ui.from")), el('div.select-wrap', {}, locSelect)),
      el('div.field', {}, el('label', { htmlFor: 'tol-note' }, t("ui.note")), noteInput),
      save
    );

    const modal = openModal({
      title: t("ui.this_line"),
      content: form,
      unsaved: () => reasonSelect.value !== (line.reason || '')
        || locSelect.value !== (typeof line.locationId === 'string' ? line.locationId : '*')
        || noteInput.value.trim() !== (line.note || ''),
    });
  }

  /* ---------- Scanning ---------- */

  async function handleScan(code) {
    if (!store.takeout) {
      // A scan is a perfectly good way to start: the basket opens with
      // the defaults and the item is already in it.
      try {
        await store.startTakeout();
      } catch (err) {
        console.error(err);
        return null;
      }
    }
    let line = null;
    try {
      line = await store.scanIntoTakeout(code);
    } catch (err) {
      console.error(err);
      toast(t("ui.couldnt_add_that_check_your_connection"), { icon: 'wifiOff' });
      return null;
    }
    if (!line) {
      toast(t('takeout.codeMissing', { code }), {
        icon: 'circleAlert',
        action: { label: t("ui.add_it"), onClick: () => openProductForm(null, { prefill: { barcode: code } }) },
      });
      return null;
    }
    ui.flashId = line.id;
    render();
    scrollToLine(line.id);
    return line;
  }

  function startScanning() {
    openScanner({
      title: t("ui.scan_into_the_basket"),
      hint: t("ui.each_scan_adds_one_the_scanner_stays_open_for_the_next_item"),
      continuous: true,
      onCode: async (code) => {
        const line = await handleScan(code);
        return !!line;
      },
    });
  }

  async function cancelBasket() {
    const lines = store.takeout?.lines.length || 0;
    const ok = await confirmDialog({
      title: t("ui.discard_this_basket_question"),
      message: lines
        ? t(lines === 1 ? 'takeout.lineThrownAwayAndNothingAboutStock_one' : 'takeout.lineThrownAwayAndNothingAboutStock_other', { count: lines })
        : t("ui.the_basket_is_discarded_nothing_about_stock_changes"),
      confirmLabel: t("ui.discard_basket"),
    });
    if (!ok) return;
    try {
      await store.cancelTakeout();
    } catch (err) {
      console.error(err);
      toast(t("ui.couldnt_discard_check_your_connection"), { icon: 'wifiOff' });
    }
  }

  /* ---------- Review & commit ---------- */

  function openReview() {
    const session = store.takeout;
    if (!session?.lines.length) return;
    const currency = store.settings.currency;
    const totals = takeoutTotals(session, store.products);

    const commit = el('button.btn.btn-primary', {
      onclick: async () => {
        commit.disabled = true;
        let token;
        try {
          token = await store.applyTakeout();
        } catch (err) {
          console.error(err);
          commit.disabled = false;
          toast(err?.message === t("takeout.nothingInTheBasketCouldBeTaken")
            ? t("ui.nothing_left_to_take_out_every_lines_stock_is_already_gone")
            : t("ui.couldnt_take_it_out_check_your_connection"), { icon: 'wifiOff' });
          return;
        }
        modal.close();
        const n = token.count ?? token.lines.length;
        toast(t(n === 1 ? 'takeout.done_one' : 'takeout.done_other', { count: n }), {
          icon: 'packageMinus',
          action: {
            label: t("ui.undo"),
            onClick: async () => {
              try {
                await store.undoTakeout(token);
                toast(t("ui.take_out_undone_the_stock_is_back"), { icon: 'rotateCcw' });
              } catch (err) {
                console.error(err);
                toast(t("ui.couldnt_undo_check_your_connection"), { icon: 'wifiOff' });
              }
            },
          },
        });
      },
    }, t("ui.take_it_out"));

    const content = el('div', {},
      el('p.confirm-message', {},
        t(totals.lines === 1 ? 'takeout.lineLeavingStock_one' : 'takeout.lineLeavingStock_other', { count: totals.lines }),
        totals.units ? `, ${formatQty(totals.units)} ${unitLabel('each', totals.units)}` : '',
        totals.revenue ? t("takeout.inGrossProfitAtTodaysCost", { revenue: formatMoney(totals.revenue, currency), profit: formatMoney(totals.profit, currency) }) : '.'),
      el('div.table-wrap', { style: { margin: '10px 0' } }, el('table.table.compact', {},
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, t("ui.product")),
          el('th', { scope: 'col' }, t("ui.reason")),
          el('th', { scope: 'col' }, t("ui.from")),
          el('th.num', { scope: 'col' }, t("stock.quantityShort")),
          el('th.num', { scope: 'col' }, t("ui.takes_in"))
        )),
        el('tbody', {}, session.lines.map((line) => {
          const product = store.productById(line.productId);
          const unit = product?.unit ?? line.unit;
          const available = lineAvailable(session, line, product, store.products);
          const short = product && line.qty > available;
          const sellKit = product && kitMode(product) === 'sell';
          const price = linePrice(session, line);
          return el('tr', {},
            el('td', {},
              el('div.cell-main', {}, line.name),
              !product
                ? el('div.cell-sub', { style: { color: 'var(--danger)' } }, t("ui.deleted_this_line_is_skipped"))
                : (short
                  ? el('div.cell-sub', { style: { color: 'var(--warn)' } }, t("takeout.onlyHereThatMuchLeaves", { quantity: formatQtyIn(available, unit) }))
                  : null)
            ),
            el('td', {}, displayReason(lineReason(session, line))),
            el('td', {}, sellKit
              ? el('span.muted', {}, t("takeout.itsComponents"))
              : store.locationDisplayName(lineLocation(session, line, product))),
            el('td.num', {}, formatQtyIn(line.qty, unit)),
            el('td.num', {}, price === null ? el('span.muted', {}, '-') : formatMoney(price * line.qty, currency))
          );
        }))
      )),
      el('p.small.muted', {}, [
        t("takeout.recordedAsOneEvent", { reference: displayActivityNote({ kind: 'remove', note: takeoutRef(session) }) }),
        totals.unpriced ? t(totals.unpriced === 1 ? 'takeout.soldLineCarryNoPrice_one' : 'takeout.soldLineCarryNoPrice_other', { count: totals.unpriced }) : null,
        t("ui.a_snapshot_is_taken_first_and_you_can_undo_the_whole_basket"),
      ].filter(Boolean).join(' · ')),
      el('div.row.row-end', { style: { marginTop: '12px' } },
        el('button.btn.btn-ghost', { onclick: () => modal.close() }, t("ui.keep_scanning")),
        commit
      )
    );

    const modal = openModal({ title: t("ui.review_the_basket"), content, wide: true });
  }

  render();
  return root;
}

/** The currency's symbol alone, for the tight label beside a price box. */
function currencySymbol(currency) {
  const formatted = formatMoney(0, currency);
  const symbol = formatted.replace(/[\d\s.,]/g, '');
  return symbol || currency;
}
