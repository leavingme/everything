/**
 * Reorder: the alerts, grouped by who you buy them from, with a
 * suggested quantity per line and one tap to turn a group into an order
 * sheet — copied, downloaded, or emailed. Placed orders move to "On
 * order" and can be received in one go when the delivery lands.
 */

import { language, t } from '../i18n/index.js';
import { el, clear } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../lib/store.js';
import { reorderGroups, onOrderQty, lineRemaining, orderToText, orderRows, packNote } from '../lib/reorder.js';
import { demandRates, coverLabel, rateLabel } from '../lib/demand.js';
import { codeFor } from '../lib/sources.js';
import { STATUS_LABELS } from '../lib/inventory.js';
import { formatQtyIn, roundQty, isCountUnit } from '../lib/units.js';
import { toCSV } from '../lib/csv.js';
import { formatMoney, downloadFile, dateStamp, timeAgo } from '../lib/util.js';
import { productHref } from './product.js';
import { openReceiveForm } from '../ui/receiveform.js';
import { printSheet, printTable } from '../ui/print.js';
import { confirmDialog } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { countedText, orderQty, orderUnit } from '../ui/order-copy.js';

export function reorderView() {
  const root = el('div.main-inner');

  /* Edited quantities, by product id, so typing survives a re-render. */
  const edits = new Map();
  /* Lines the user took out of this order. */
  const dropped = new Set();
  /* Lines switched to another supplier before the sheet is made, by
     product id. The choice is the user's and lives until it's used. */
  const sourcePick = new Map();

  const render = () => renderInto();
  store.addEventListener('change', render);
  root.destroy = () => store.removeEventListener('change', render);

  function qtyFor(line) {
    return edits.has(line.product.id) ? edits.get(line.product.id) : line.suggested;
  }

  function renderInto() {
    clear(root);
    const currency = store.settings.currency;
    const demand = demandRates(store.activity);
    const groups = reorderGroups(store.products, {
      defaultLow: store.settings.defaultLowStock,
      suppliers: store.suppliers,
      incoming: onOrderQty(store.orders),
      // What the log knows: the list is ordered by how soon each shelf
      // empties, and — with a coverage horizon set — the suggested
      // quantity aims at that many days of demand instead of twice a
      // threshold.
      rates: demand.rates,
      coverageDays: store.settings.coverageDays,
      safetyDays: store.settings.safetyDays,
      sources: sourcePick,
    }).map((g) => ({ ...g, lines: g.lines.filter((l) => !dropped.has(l.product.id)) }))
      .filter((g) => g.lines.length);
    const open = store.openOrders();

    root.append(el('div.view-head', {},
      el('div', {},
        el('h1.view-title', {}, t('ui.reorder')),
        el('p.view-sub', {}, t('reorder.subtitle'))
      )
    ));

    if (!groups.length && !open.length) {
      // With lines set aside this is not "all clear" — saying so would
      // be false, and returning here would strand the only control
      // that brings them back.
      root.append(el('div.card', {}, el('div.empty', {},
        el('div.empty-icon', { html: icon('check', 26) }),
        el('h3', {}, dropped.size ? t('reorder.allSetAside') : t('reorder.nothing')),
        el('p', {}, dropped.size
          ? t('reorder.allSetAsideHint')
          : t('reorder.emptyHint'))
      )));
      if (!dropped.size) return;
    }

    if (groups.length) {
      const total = groups.reduce((n, g) => n + g.lines.length, 0);
      root.append(el('h2.section-title', {}, t('reorder.needsOrdering'), el('span.badge.low', {}, String(total))));
      for (const group of groups) root.append(groupCard(group, currency));
      // Say what the order is, since it isn't alphabetical any more.
      const horizon = Math.max(0, Math.round(Number(store.settings.coverageDays) || 0));
      root.append(el('p.small.muted', { style: { margin: '10px 2px' } }, [
        t('reorder.priority'),
        horizon ? t('reorder.coverage', { days: horizon }) : null,
      ].filter(Boolean).join(' ')));
    }

    if (dropped.size) {
      root.append(el('p.small.muted', { style: { margin: '10px 2px' } },
        countedText('reorder.setAside', dropped.size),
        el('button.link-btn', { type: 'button', onclick: () => { dropped.clear(); render(); } }, t('reorder.restore'))
      ));
    }

    if (open.length) {
      root.append(el('h2.section-title', {}, t('reorder.onOrder')));
      for (const order of open) root.append(orderCard(order));
    }
  }

  /* --- A supplier's draft order --- */

  function groupCard(group, currency) {
    const name = group.supplierId ? group.name : t('ui.no_supplier');
    const supplier = group.supplierId ? store.supplierById(group.supplierId) : null;
    const meta = el('div.small.muted');
    const minWarn = el('p.order-min-warning', { hidden: true, html: icon('alert', 14, 2) });
    const minWarnText = el('span');
    minWarn.append(minWarnText);
    const mailLink = supplier?.email
      ? el('a.btn.btn-secondary', { html: icon('send', 15, 2) }, ' ' + t('suppliers.email'))
      : null;

    /**
     * What a unit on this line will actually be billed at: the source's
     * own price where one is on file — the very number placeOrder
     * freezes onto the line, and receiving values the delivery at — and
     * the product's average cost only where nobody has written one down.
     *
     * The average cost is what stock happened to cost us last time,
     * possibly from a different supplier: checking a minimum order
     * against it reported a £500 order as £400 short of a £500 minimum,
     * which is the one question `minOrder` exists to answer.
     */
    const unitPrice = (l) => (l.source?.price ?? (Number(l.product.cost) || 0));
    const priced = group.lines.filter((l) => l.source?.price !== null && l.source?.price !== undefined).length;
    const totalLabel = priced === group.lines.length
      ? 'reorder.pricedTotal'
      : (priced ? 'reorder.mixedTotal' : 'reorder.costTotal');

    /* An edited quantity has to reach the summary, the minimum-order
       check, and the mailto link the moment it's typed: re-rendering the
       card would take the focus out of the field being used. */
    function syncTotals() {
      const total = group.lines.reduce((n, l) => n + qtyFor(l) * unitPrice(l), 0);
      meta.textContent = [
        countedText('reorder.orderLines', group.lines.length),
        t(totalLabel, { amount: formatMoney(total, currency) }),
        supplier?.leadTimeDays ? countedText('suppliers.leadTime', supplier.leadTimeDays) : null,
        supplier?.email,
      ].filter(Boolean).join(' · ');
      if (mailLink) mailLink.href = mailtoFor(group, name, supplier);
      const min = Number(supplier?.minOrder) || 0;
      minWarn.hidden = !min || total >= min;
      if (!minWarn.hidden) {
        minWarnText.textContent = t('reorder.shortOfMinimum', {
          shortfall: formatMoney(min - total, currency),
          minimum: formatMoney(min, currency),
          name,
        });
      }
    }
    syncTotals();

    return el('div.card.order-card', {},
      el('div.order-head', {},
        el('span.item-ic.accent', { html: icon('truck', 18) }),
        el('div.grow', {},
          el('h3', {}, name),
          meta
        )
      ),
      el('div.order-lines', {}, group.lines.map((line) => lineRow(line, syncTotals))),
      minWarn,
      el('div.order-actions', {},
        el('button.btn.btn-secondary', { type: 'button', html: icon('copy', 15, 2), onclick: () => copyOrder(group, name) }, ' ' + t('reorder.copy')),
        el('button.btn.btn-secondary', { type: 'button', html: icon('fileDown', 15, 2), onclick: () => downloadOrder(group, name) }, ' CSV'),
        el('button.btn.btn-secondary', { type: 'button', html: icon('printer', 15, 2), onclick: () => printOrder(group, name) }, ' ' + t('reports.print')),
        mailLink,
        el('div.grow'),
        el('button.btn.btn-primary', { type: 'button', html: icon('cart', 15, 2), onclick: () => placeOrder(group) }, ' ' + t('reorder.ordered'))
      )
    );
  }

  function lineRow(line, onQtyChange) {
    const p = line.product;
    const qty = qtyFor(line);
    const input = el('input.input.order-qty', {
      type: 'number', min: 0,
      step: isCountUnit(p.unit) ? 1 : 'any',
      inputmode: isCountUnit(p.unit) ? 'numeric' : 'decimal',
      value: String(qty),
      'aria-label': t('reorder.quantityFor', { name: p.name }),
      oninput: () => {
        const n = input.valueAsNumber;
        edits.set(p.id, Number.isFinite(n) && n > 0 ? roundQty(n, p.unit) : 0);
        note.textContent = packNote(edits.get(p.id), p, line.source, displayPack);
        onQtyChange();
      },
    });
    const note = el('span.small.muted', {}, packNote(qty, p, line.source, displayPack));

    /* More than one place to buy it: switch before the sheet is made,
       with what each one charges on the option itself. The app shows the
       cheapest; it never re-sources anything on its own. */
    const sourceSelect = line.sources.length > 1
      ? el('select.select.order-source', {
        'aria-label': t('reorder.sourceFor', { name: p.name }),
        onchange: () => {
          sourcePick.set(p.id, sourceSelect.value);
          render();
        },
      }, line.sources.map((s) => {
        const supplier = store.supplierById(s.supplierId);
        const price = s.price === null ? null : formatMoney(s.price, store.settings.currency);
        const best = line.cheapest && line.cheapest.supplierId === s.supplierId && line.sources.some((x) => x.price !== null && x.supplierId !== s.supplierId);
        return el('option', { value: s.supplierId, selected: s.supplierId === line.source?.supplierId },
          [supplier?.name || t('ui.no_supplier'), price, best ? t('reorder.cheapest') : null].filter(Boolean).join(' · '));
      }))
      : null;

    return el('div.order-line.row-stacks', {},
      el('div.grow', {},
        el('a.cell-link', { href: productHref(p.id) }, el('div.cell-main', {}, p.name)),
        el('div.cell-sub', {}, [
          STATUS_KEYS[line.status] ? t(STATUS_KEYS[line.status]) : STATUS_LABELS[line.status],
          t('reports.onHand', { quantity: orderQty(p.quantity, p.unit) }),
          // Why this line is where it is in the list. An empty shelf
          // already says so in its status; what it hasn't said is how
          // much demand is going unmet while it stays empty.
          line.cover > 0
            ? t('reorder.coverHint', { cover: coverLabel(line.cover, coverCopy), rate: rateLabel(line.perDay, p.unit, rateCopy) })
            : (line.perDay ? t('reorder.salesRate', { rate: rateLabel(line.perDay, p.unit, rateCopy) }) : null),
          line.incoming ? t('reorder.incoming', { quantity: orderQty(line.incoming, p.unit) }) : null,
          // Their code, where we have one — it's what the order says.
          line.source?.code ? t('reorder.sourceCode', { code: line.source.code }) : p.sku,
        ].filter(Boolean).join(' · ')),
        sourceSelect ? el('div.select-wrap.order-source-wrap', {}, sourceSelect) : null
      ),
      note,
      el('div.order-qty-wrap', {}, input, el('span.small.muted', {}, orderUnit(p.unit, qty))),
      el('button.icon-btn', {
        type: 'button',
        html: icon('x', 16),
        'aria-label': t('reorder.excludeLine', { name: p.name }),
        title: t('reorder.setAsideAction'),
        onclick: () => { dropped.add(p.id); render(); },
      })
    );
  }

  /** The group as an order object the sheet builders understand. */
  function sheetFor(group, name) {
    return {
      supplierName: group.supplierId ? name : '',
      lines: group.lines
        .map((l) => ({
          name: l.product.name,
          sku: l.product.sku,
          code: l.source?.code || codeFor(l.product, group.supplierId),
          unit: l.product.unit,
          qty: qtyFor(l),
        }))
        .filter((l) => l.qty > 0),
    };
  }

  async function copyOrder(group, name) {
    const text = orderToText(sheetFor(group, name), { title: t('reorder.order'), date: Date.now(), locale: language, formatUnit: orderUnit });
    try {
      await navigator.clipboard.writeText(text);
      toast(t('reorder.copied'), { icon: 'copy' });
    } catch {
      // Clipboard access can be denied; a file always works.
      downloadFile(`order-${dateStamp()}.txt`, text, 'text/plain');
      toast(t('reorder.copyFallback'), { icon: 'fileDown' });
    }
  }

  function downloadOrder(group, name) {
    downloadFile(`order-${slug(name)}-${dateStamp()}.csv`, toCSV(orderRows(sheetFor(group, name))));
    toast(t('reorder.downloaded'), { icon: 'fileDown' });
  }

  /** A paper order sheet: what to hand the supplier rep. */
  function printOrder(group, name) {
    const sheet = sheetFor(group, name);
    if (!sheet.lines.length) {
      toast(t('reorder.noPrint'), { icon: 'info' });
      return;
    }
    const supplier = group.supplierId ? store.supplierById(group.supplierId) : null;
    const date = new Date().toLocaleDateString(language, { year: 'numeric', month: 'long', day: 'numeric' });
    printSheet(
      printTable(
        [{ label: t('stock.quantityShort'), num: true }, { label: t('ui.unit') }, { label: t('ui.product') },
          { label: t('suppliers.supplierCode') }, { label: t('reorder.internalSku') }],
        sheet.lines.map((l) => [formatQtyIn(l.qty, l.unit), orderUnit(l.unit, l.qty), l.name, l.code || '', l.sku || ''])
      ),
      {
        title: sheet.supplierName ? t('reorder.orderTitle', { name: sheet.supplierName }) : t('reorder.order'),
        subtitle: [date, countedText('reorder.orderLines', sheet.lines.length), supplier?.email].filter(Boolean).join(' · '),
        foot: supplier?.leadTimeDays ? countedText('suppliers.leadTime', supplier.leadTimeDays) : '',
      }
    );
  }

  function mailtoFor(group, name, supplier) {
    const sheet = sheetFor(group, name);
    const subject = countedText('reorder.emailSubject', sheet.lines.length);
    const body = orderToText(sheet, { title: t('reorder.order'), date: Date.now(), locale: language, formatUnit: orderUnit });
    return `mailto:${encodeURIComponent(supplier.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  async function placeOrder(group) {
    const lines = group.lines.map((l) => ({ productId: l.product.id, qty: qtyFor(l) })).filter((l) => l.qty > 0);
    if (!lines.length) {
      toast(t('reorder.noOrder'), { icon: 'info' });
      return;
    }
    try {
      const order = await store.placeOrder({ supplierId: group.supplierId, lines });
      for (const l of lines) { edits.delete(l.productId); sourcePick.delete(l.productId); }
      toast(t('reorder.placed', { reference: order.reference }), { icon: 'cart' });
    } catch (err) {
      console.error(err);
      toast(t('reorder.saveFailed'), { icon: 'wifiOff' });
    }
  }

  /* --- A placed order --- */

  /** "expected ~Aug 10", from the supplier's usual lead time. */
  function expectedNote(order) {
    const days = Number(store.supplierById(order.supplierId)?.leadTimeDays) || 0;
    if (!days || !order.orderedAt) return null;
    // Calendar arithmetic, not orderedAt + days × 24h: the hour the
    // clocks give back in autumn makes that land short, and an order
    // placed in the small hours then reads as arriving a day early.
    const eta = new Date(order.orderedAt);
    eta.setDate(eta.getDate() + days);
    return t('reorder.expected', { date: shortDate.format(eta) });
  }

  function orderCard(order) {
    const partial = order.status === 'partial';
    const touched = order.lines.some((l) => (Number(l.received) || 0) > 0);
    return el('div.card.order-card', {},
      el('div.order-head', {},
        el('span.item-ic', { html: icon('cart', 18) }),
        el('div.grow', {},
          el('h3', {}, `${order.reference}${order.supplierName ? `: ${order.supplierName}` : ''}`),
          el('div.small.muted', {}, [
            language === 'en'
              ? t('reorder.orderedOn', { date: timeAgo(order.orderedAt) })
              : t('reorder.orderedOnDate', { date: shortDate.format(new Date(order.orderedAt)) }),
            countedText('reorder.orderLines', order.lines.length),
            expectedNote(order),
          ].filter(Boolean).join(' · '))
        ),
        partial ? el('span.badge.low', { title: t('reorder.openLines') }, t('reorder.partial')) : null
      ),
      el('div.order-lines', {}, order.lines.map((l) => {
        const live = store.productById(l.productId);
        const got = Number(l.received) || 0;
        const remaining = lineRemaining(l);
        return el('div.order-line.row-stacks', {},
          el('div.grow', {},
            el('div.cell-main', {}, l.name),
            el('div.cell-sub', {}, [
              live
                ? t('reports.onHand', { quantity: orderQty(live.quantity, live.unit) })
                : t('ui.no_longer_in_the_products_list'),
              got ? t('reorder.progress', { received: formatQtyIn(got, l.unit), ordered: formatQtyIn(l.qty, l.unit) }) : null,
            ].filter(Boolean).join(' · '))
          ),
          remaining > 0
            ? el('strong', {}, got ? t('reorder.remaining', { quantity: orderQty(remaining, l.unit) }) : orderQty(remaining, l.unit))
            : el('span.badge.ok', {}, t('reorder.received'))
        );
      })),
      el('div.order-actions', {},
        // Cancelling implies nothing came; once something has, the honest
        // way out of a dead order is closing it short.
        touched
          ? el('button.btn.btn-ghost', { type: 'button', onclick: () => closeShort(order) }, t('reorder.closeShort'))
          : el('button.btn.btn-ghost', { type: 'button', onclick: () => cancel(order) }, t('reorder.cancel')),
        el('div.grow'),
        el('button.btn.btn-primary', {
          type: 'button', html: icon('packagePlus', 15, 2), onclick: () => openReceiveForm(order.id),
        }, ' ' + t('reorder.receive'))
      )
    );
  }

  async function closeShort(order) {
    const short = order.lines.filter((l) => lineRemaining(l) > 0).length;
    const ok = await confirmDialog({
      title: t('reorder.closeShortQuestion'),
      message: countedText('reorder.closeShortMessage', short, { reference: order.reference }),
      confirmLabel: t('reorder.closeShort'),
      danger: false,
    });
    if (!ok) return;
    try {
      await store.closeOrderShort(order.id);
      toast(t('reorder.closedShort', { reference: order.reference }), { icon: 'cart' });
    } catch (err) {
      console.error(err);
      toast(t('reorder.closeFailed'), { icon: 'wifiOff' });
    }
  }

  async function cancel(order) {
    const ok = await confirmDialog({
      title: t('reorder.cancelQuestion'),
      message: t('reorder.cancelMessage', { reference: order.reference }),
      confirmLabel: t('reorder.cancel'),
      // "Cancel" here would be the other answer to the question.
      cancelLabel: t('reorder.keep'),
    });
    if (!ok) return;
    try {
      await store.cancelOrder(order.id);
      toast(t('reorder.cancelled'), { icon: 'trash' });
    } catch (err) {
      console.error(err);
      toast(t('reorder.cancelFailed'), { icon: 'wifiOff' });
    }
  }

  render();
  return root;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'order';

const shortDate = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const STATUS_KEYS = { out: 'ui.out_of_stock', low: 'ui.low_stock', ok: 'reorder.inStock', archived: 'ui.archived' };
const coverCopy = language === 'zh-CN' ? {
  empty: t('ui.out_of_stock'),
  underDay: t('reorder.coverUnderDay'),
  days: (days) => t('reorder.coverDays', { days }),
} : undefined;
const rateCopy = language === 'zh-CN'
  ? (quantity, unit) => t('reorder.dailyRate', { quantity, unit: orderUnit(unit, quantity) })
  : undefined;
const displayPack = language === 'zh-CN'
  ? (product) => String(product?.packName ?? '').trim() || t('reorder.pack')
  : undefined;
