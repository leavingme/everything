import { t } from '../i18n/index.js';
/**
 * One product, read first: `#/product/<id>`.
 *
 * Every fact on this page is already stored somewhere — stock per
 * location in the edit form's read-only block, lots in the expiry
 * section, on-order units on the products row, movement in Reports, the
 * log behind a query string. Answering "what's going on with this one?"
 * meant visiting four screens, and every drill-down in the app ended in
 * a form full of inputs the user didn't come to change.
 *
 * So this is a view, not a form: it states, and it offers the actions
 * that belong to the thing it's stating. Editing still happens in the
 * sheet, opened on top.
 */

import { el, clear, append } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../lib/store.js';
import { stockStatus, statusOf, displayStockStatus } from '../lib/inventory.js';
import { stockEntries, stockAt, minAt, shortfallAt, minMap, binAt, UNASSIGNED } from '../lib/stock.js';
import { allLots, lotsAt, lotDateLabel, expiryStatus, dayStamp, dayStampIn } from '../lib/lots.js';
import { onOrderQty, lineRemaining, OPEN_ORDER_STATUSES } from '../lib/reorder.js';
import { demandRates, coverDays, coverLabel, rateLabel, runningOut } from '../lib/demand.js';
import { sourcesOf, cheapestSource, leadTimeFrom, packSizeFrom } from '../lib/sources.js';
import { familyTotals, variantLabel } from '../lib/variants.js';
import {
  kitMode, componentRows, buildableQty, kitUnitCost, limitingComponent, kitsUsing, isKit,
} from '../lib/kits.js';
import { openBuildForm } from '../ui/buildform.js';
import { openVariantForm, openFamilyForm } from '../ui/familyform.js';
import { movementSeries, salesRows, salesTotals, marginFor } from '../lib/reports.js';
import { kindIcon } from '../lib/activity.js';
import { displayActivityNote, displayActivity, displayKind } from '../ui/activity.js';
import { formatQtyIn, unitLabel, qtyWithUnit, packSizeOf, packLabel, qtyValue } from '../lib/units.js';
import { formatMoney, timeAgo, round2 } from '../lib/util.js';
import { lineChart } from '../ui/chart.js';
import { productThumb, resetLazyThumbs } from '../ui/photo.js';
import { openProductForm } from '../ui/productform.js';
import { openStockForm } from '../ui/stockform.js';
import { openLabelForm } from '../ui/labelform.js';
import { confirmDialog } from '../ui/modal.js';
import { toast } from '../ui/toast.js';

/** The id in `#/product/<id>`, or '' when the hash names none. */
export function productIdFromHash(hash = location.hash) {
  const path = String(hash || '').split('?')[0];
  const match = /^#\/product\/(.+)$/.exec(path);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    // A truncated or hand-typed link can hold a percent that decodes to
    // nothing ("#/product/%"). decodeURIComponent throws on that, and it
    // threw out of the router — so the app stopped dead on whatever view
    // was already up, naming the wrong thing in the tab, instead of
    // reaching the "not found" state this page has for exactly this.
    // Undecodable is still an id: it just isn't one in the account.
    return match[1];
  }
}

/** Where a product's page lives, for every row and card that links here. */
export const productHref = (id) => `#/product/${encodeURIComponent(id)}`;

const MOVEMENT_DAYS = 30;

export function productView() {
  const root = el('div.main-inner.product-page');
  const id = productIdFromHash();

  const render = () => renderInto();
  store.addEventListener('change', render);
  root.destroy = () => {
    store.removeEventListener('change', render);
    // The photo leaving with this page shouldn't stay alive in the
    // lazy-thumbnail observer.
    resetLazyThumbs();
  };

  function renderInto() {
    resetLazyThumbs();
    clear(root);
    const p = store.productById(id);
    if (!p) {
      // A bookmark can outlive the thing it points at; say so rather
      // than showing an empty page.
      append(root, [
        el('div.view-head', {}, el('div', {},
          el('h1.view-title', {}, t("ui.product_not_found")),
          el('p.view-sub', {}, t("ui.it_may_have_been_deleted"))
        )),
        el('div.card', {}, el('div.empty', {},
          el('div.empty-icon', { html: icon('package', 26) }),
          el('h3', {}, t("ui.nothing_here")),
          el('p', {}, t("ui.this_product_isnt_in_the_account_any_more")),
          el('a.btn.btn-primary', { href: '#/products' }, t("ui.back_to_products"))
        )),
      ]);
      return;
    }

    const currency = store.settings.currency;
    const money = (n) => formatMoney(n, currency);
    // A sell-as-kit is judged on what its components allow, not on the
    // stock it never holds.
    const status = p.archived
      ? 'archived'
      : statusOf(p, store.products, store.settings.defaultLowStock);
    const onOrder = onOrderQty(store.orders).get(p.id) || 0;
    const demand = demandRates(store.activity);
    const perDay = demand.rates.get(p.id) || 0;
    const cover = coverDays(p, perDay);
    const leadTimeDays = store.supplierById(p.supplierId)?.leadTimeDays;
    const urgent = runningOut(p, { perDay, leadTimeDays, safetyDays: store.settings.safetyDays });

    append(root, [
      el('a.back-link', { href: '#/products' }, el('span', { html: icon('chevL', 16, 2.2) }), " " + t("nav.products")),
      header(p, status, urgent),
      tiles(p, { money, onOrder, perDay, cover, urgent }),
      familyCard(p),
      kitCard(p),
      stockCard(p),
      usedInCard(p),
      lotsCard(p),
      sourcesCard(p),
      ordersCard(p, onOrder),
      movementCard(p, { money, perDay, cover, demand }),
      activityCard(p),
      p.notes ? el('div.card', {},
        el('h3.report-title', {}, t("ui.notes")),
        el('p.small', { style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, p.notes)
      ) : null,
    ]);
  }

  /* ---------- Header ---------- */

  function header(p, status, urgent) {
    const supplier = store.supplierById(p.supplierId);
    return el('div.card.product-hero', {},
      el('div.product-hero-main', {},
        productThumb(p, { size: 88 }),
        el('div.grow', {},
          el('h1.view-title', {}, p.name),
          el('p.product-hero-meta', {}, [
            p.sku ? el('span.mono', {}, p.sku) : null,
            p.barcode ? el('span.mono', {}, p.barcode) : null,
            p.category || null,
            p.brand,
            p.englishName,
            p.specification,
            supplier
              ? el('a', { href: `#/products?supplier=${encodeURIComponent(supplier.id)}` }, supplier.name)
              : null,
            packSizeOf(p) ? t("product.per", { quantity: formatQtyIn(packSizeOf(p), p.unit), pack: packLabel(p, 1) }) : null,
          ].filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part]))),
          p.importSource?.file && el('p.small.muted', {}, [
            t('product.importSource', p.importSource),
            p.importSource.record && t('product.sourceRecord', p.importSource),
            p.importSource.updated && t('product.sourceUpdated', p.importSource),
          ].filter(Boolean).join(' · ')),
          el('div.product-hero-badges', {},
            el('span.badge', { className: `badge ${status}` }, displayStockStatus(status)),
            urgent && status === 'ok' ? el('span.badge.low', {}, t("ui.running_out")) : null,
            p.trackExpiry ? el('span.badge', {}, t("ui.expiry_tracked")) : null
          )
        )
      ),
      el('div.product-hero-actions', {},
        el('button.btn.btn-primary', {
          type: 'button', html: icon('packagePlus', 16, 2),
          onclick: () => openStockForm(p.id),
        }, " " + t("ui.adjust_stock")),
        kitMode(p) === 'build'
          ? el('button.btn.btn-secondary', {
            type: 'button', html: icon('boxes', 16, 2),
            onclick: () => openBuildForm(p.id),
          }, t("product.build"))
          : null,
        el('button.btn.btn-secondary', {
          type: 'button', html: icon('pencil', 16, 2),
          onclick: () => openProductForm(p),
        }, " " + t("ui.edit")),
        el('button.btn.btn-secondary', {
          type: 'button', html: icon('barcode', 16, 2),
          onclick: () => openLabelForm([p.id]),
        }, t("product.label")),
        el('button.btn.btn-secondary', {
          type: 'button', html: icon('copy', 16, 2),
          onclick: () => openProductForm(null, {
            // SKU and barcode identify one product each, so the copy
            // starts without them rather than opening with a clash.
            prefill: { ...p, name: t("product.copy", { name: p.name }), sku: '', barcode: '', quantity: 0, archived: false },
          }),
        }, t("productform.duplicate")),
        el('button.btn.btn-secondary', {
          type: 'button',
          html: icon(p.archived ? 'archiveRestore' : 'archive', 16, 2),
          onclick: () => archiveOrRestore(p),
        }, p.archived ? " " + t("ui.restore") : " " + t("ui.archive"))
      ),
      p.archived
        ? el('p.form-banner', { html: icon('archive', 15, 2) },
          el('span', {}, t("ui.archived_out_of_the_products_list_the_totals_and_the_alerts_its_detail")))
        : null
    );
  }

  async function archiveOrRestore(p) {
    if (!p.archived) {
      const ok = await confirmDialog({
        title: t("ui.archive_product_question"),
        message: t("productform.leavesTheProductsListTotalsAndAlerts", { name: p.name }),
        confirmLabel: t("ui.archive"),
        danger: false,
      });
      if (!ok) return;
    }
    try {
      await store.setArchived(p.id, !p.archived);
      toast(p.archived ? t("ui.product_restored") : t("ui.product_archived"), {
        icon: p.archived ? 'archiveRestore' : 'archive',
      });
    } catch (err) {
      console.error(err);
      toast(t("ui.couldnt_save_check_your_connection"), { icon: 'wifiOff' });
    }
  }

  /* ---------- Headline figures ---------- */

  function tiles(p, { money, onOrder, perDay, cover, urgent }) {
    const margin = marginFor(p, store.products)?.percent ?? null;
    // A sell-as-kit holds nothing on purpose; what it can do comes from
    // its components, so that's the number in the first tile.
    if (kitMode(p) === 'sell') {
      const can = buildableQty(p, store.products);
      const limit = limitingComponent(p, store.products);
      return el('div.stat-grid', {},
        tile('boxes', t("product.canSell"), formatQtyIn(can, p.unit),
          limit?.product ? t("product.runsOutFirst", { name: limit.product.name }) : t("product.fromItsComponents"),
          can <= 0 ? 'critical' : ''),
        tile('package', t("product.components"), String(componentRows(p, store.products).length), t("product.itHoldsNoStockOfItsOwn")),
        tile('percent', t("ui.margin"),
          margin === null ? '–' : `${margin}%`,
          p.price ? t("product.priceOfComponents", { price: money(p.price), cost: money(kitUnitCost(p, store.products)) }) : t("ui.no_selling_price_set"),
          margin !== null && margin < 0 ? 'critical' : ''),
        tile('chart', t("ui.cover"),
          cover === null ? '–' : t("product.d", { days: cover >= 10 ? Math.round(cover) : cover }),
          perDay ? rateLabel(perDay, p.unit) : t("product.nothingHasSoldRecently"))
      );
    }
    return el('div.stat-grid', {},
      tile('package', t("ui.on_hand"), formatQtyIn(p.quantity, p.unit), [
        unitLabel(p.unit, p.quantity),
        onOrder ? t("dashboard.onOrder", { quantity: formatQtyIn(onOrder, p.unit) }) : null,
      ].filter(Boolean).join(' · '), p.quantity <= 0 ? 'critical' : ''),
      tile('boxes', t("ui.stock_value"), money(qtyValue(p.quantity, p.cost)),
        t("product.perAtCost", { cost: money(p.cost), unit: unitLabel(p.unit, 1) })),
      tile('percent', t("ui.margin"),
        margin === null ? '–' : `${margin}%`,
        p.price ? `${money(p.price)} price, ${money(round2(p.price - p.cost))} per ${unitLabel(p.unit, 1)}` : t("ui.no_selling_price_set"),
        margin !== null && margin < 0 ? 'critical' : ''),
      tile('chart', t("ui.cover"),
        cover === null ? '–' : t("product.d", { days: cover >= 10 ? Math.round(cover) : cover }),
        perDay ? rateLabel(perDay, p.unit) : t("product.nothingHasSoldRecently"),
        urgent ? 'attention' : '')
    );
  }

  function tile(ic, label, value, sub, tone = '') {
    return el('div.stat', { className: `stat ${tone}`.trim() },
      el('div.label', { html: icon(ic, 14, 2) }, el('span', {}, label)),
      el('div.value', {}, value),
      el('div.sub', {}, sub)
    );
  }

  /* ---------- The family it belongs to ---------- */

  /**
   * A variant's siblings, and what the family adds up to — the one line
   * of money for the thing the owner actually thinks of as a product.
   */
  function familyCard(p) {
    const family = store.familyOf(p);
    if (!family) return null;
    const variants = store.variantsOf(family.id);
    const totals = familyTotals(variants, store.settings.defaultLowStock);
    const currency = store.settings.currency;
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, family.name),
          el('p.small.muted', {}, [
            t(totals.variants === 1 ? 'product.variant_one' : 'product.variant_other', { count: totals.variants }),
            t("product.acrossTheFamily", { quantity: formatQtyIn(totals.units, family.unit || p.unit), unit: unitLabel(family.unit || p.unit, totals.units) }),
            t("locations.atCost", { value: formatMoney(totals.value, currency) }),
          ].join(' · '))
        ),
        el('span.badge', { className: `badge ${totals.status}` }, displayStockStatus(totals.status))
      ),
      el('div.item-list', { style: { marginTop: '12px' } }, variants.map((v) => {
        const here = v.id === p.id;
        const status = v.archived ? 'archived' : stockStatus(v, store.settings.defaultLowStock);
        return el(here ? 'div.item-row' : 'a.item-row', {
          href: here ? null : productHref(v.id),
          className: `item-row${here ? ' is-current' : ''}`,
        },
          el('span.item-ic', { className: `item-ic${here ? ' accent' : ''}`, html: icon('boxes', 17) }),
          el('div.grow', {},
            el('div.title', {}, variantLabel(v.axes, family.axes) || v.name,
              here ? el('span.small.muted', {}, t("product.thisOne")) : null),
            el('div.cell-sub', {}, [v.sku, displayStockStatus(status)].filter(Boolean).join(' · '))
          ),
          el('strong', {}, `${formatQtyIn(v.quantity, v.unit)} ${unitLabel(v.unit, v.quantity)}`)
        );
      })),
      el('div.product-hero-actions', { style: { marginTop: '12px' } },
        el('button.btn.btn-secondary', {
          type: 'button', html: icon('plus', 16, 2.2),
          onclick: () => openVariantForm(family),
        }, t("productform.addVariant")),
        el('button.btn.btn-secondary', {
          type: 'button', html: icon('boxes', 16, 2),
          onclick: () => openFamilyForm(family),
        }, t("productform.editTheFamily"))
      )
    );
  }

  /* ---------- Stock by location ---------- */

  function stockCard(p) {
    // A sell-as-kit's stock is its components', and the card above says so.
    if (kitMode(p) === 'sell') return null;
    const entries = stockEntries(p);
    const mins = minMap(p);
    /* Places holding stock, plus places that should hold some and
       don't — an empty shelf with a minimum is exactly what needs
       looking at. */
    const keys = [...new Set([...entries.map(([k]) => k), ...Object.keys(mins)])];
    if (!keys.length) keys.push(p.locationId || UNASSIGNED);

    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, t("ui.stock_by_location")),
          el('p.small.muted', {}, t("product.inTotal", { quantity: qtyWithUnit(p.quantity, p.unit) }))
        ),
        store.locations.length > 1 && p.quantity > 0
          ? el('button.btn.btn-secondary', {
            type: 'button', html: icon('move', 15, 2),
            onclick: () => openStockForm(p.id, { mode: 'move' }),
          }, " " + t("stock.transfer"))
          : null
      ),
      el('div.item-list', { style: { marginTop: '12px' } }, keys.map((key) => {
        const qty = stockAt(p, key);
        const min = minAt(p, key);
        const short = shortfallAt(p, key);
        const lots = p.trackExpiry ? lotsAt(p, key) : [];
        const bin = binAt(p, key);
        return el('div.item-row.row-stacks', {},
          el('span.item-ic', { className: `item-ic${short ? ' warn' : ''}`, html: icon(key ? 'warehouse' : 'circleAlert', 17) }),
          el('div.grow', {},
            el('div.title', {}, store.locationDisplayName(key),
              bin ? el('span.cell-bin.mono', {}, bin) : null),
            el('div.cell-sub', {}, [
              min ? t("product.min", { quantity: formatQtyIn(min, p.unit) }) : null,
              short ? t("productform.short", { quantity: formatQtyIn(short, p.unit) }) : null,
              lots.length ? lots.map((l) => `${formatQtyIn(l.qty, p.unit)} × ${lotDateLabel(l.date)}`).join(' · ') : null,
            ].filter(Boolean).join(' · '))
          ),
          el('strong.product-qty', {}, `${formatQtyIn(qty, p.unit)} ${unitLabel(p.unit, qty)}`),
          el('div.product-row-actions', {},
            el('button.icon-btn', {
              type: 'button', html: icon('packagePlus', 17),
              'aria-label': t("product.receiveInto", { location: store.locationDisplayName(key) }),
              title: t("stock.receive"),
              onclick: () => openStockForm(p.id, { mode: 'add', locationId: key }),
            }),
            el('button.icon-btn', {
              type: 'button', html: icon('packageMinus', 17),
              'aria-label': t("product.removeFrom", { location: store.locationDisplayName(key) }),
              title: t("stock.remove"),
              onclick: () => openStockForm(p.id, { mode: 'remove', locationId: key }),
            }),
            store.locations.length
              ? el('button.icon-btn', {
                type: 'button', html: icon('move', 17),
                'aria-label': t("product.moveStockOutOf", { location: store.locationDisplayName(key) }),
                title: t("stock.transfer"),
                onclick: () => openStockForm(p.id, { mode: 'move', locationId: key }),
              })
              : null
          )
        );
      }))
    );
  }

  /* ---------- Lots ---------- */

  function lotsCard(p) {
    if (!p.trackExpiry) return null;
    const lots = allLots(p);
    const status = expiryStatus(p, { days: 30 });
    const today = dayStamp();
    const horizon = dayStampIn(30);
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, t("ui.expiry")),
          el('p.small.muted', {}, t("ui.earliest_date_first_matching_the_order_of_removals"))
        ),
        status && (status.expired > 0 || status.soon > 0)
          ? el('span.badge', { className: `badge ${status.expired > 0 ? 'out' : 'low'}` },
            status.expired > 0
              ? t("product.expired", { quantity: formatQtyIn(status.expired, p.unit) })
              : t("product.dueWithin30Days", { quantity: formatQtyIn(status.soon, p.unit) }))
          : null
      ),
      lots.length
        ? el('div.item-list', { style: { marginTop: '12px' } }, lots.map((lot) => {
          const expired = lot.date && lot.date < today;
          const soon = lot.date && !expired && lot.date <= horizon;
          return el('div.item-row', {},
            el('span.item-ic', { className: `item-ic${expired ? ' danger' : (soon ? ' warn' : '')}`, html: icon(expired ? 'circleAlert' : 'clipboard', 17) }),
            el('div.grow', {},
              el('div.title', {}, lotDateLabel(lot.date)),
              el('div.cell-sub', {}, expired ? t("ui.expired") : (soon ? t("ui.expiring_soon") : (lot.date ? t("ui.in_date") : t("ui.no_date_recorded"))))
            ),
            el('strong', {}, `${formatQtyIn(lot.qty, p.unit)} ${unitLabel(p.unit, lot.qty)}`)
          );
        }))
        : el('p.small.muted', { style: { marginTop: '10px' } },
          t("ui.no_dated_stock_on_hand_receiving_asks_for_a_date"))
    );
  }

  /* ---------- What it's made of ---------- */

  /**
   * A kit's recipe, what it can make from what's on hand, and what
   * limits it — so an empty shelf has a reason on screen. Built kits get
   * the button that makes them.
   */
  function kitCard(p) {
    const mode = kitMode(p);
    if (!mode) return null;
    const rows = componentRows(p, store.products);
    const can = buildableQty(p, store.products);
    const unitCost = kitUnitCost(p, store.products);
    const limit = limitingComponent(p, store.products);
    const currency = store.settings.currency;
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, mode === 'build' ? t("product.builtFrom") : t("product.soldAsAKitOf")),
          el('p.small.muted', {}, [
            mode === 'build' ? t("product.canBeBuiltNow", { quantity: formatQtyIn(can, p.unit) }) : t("product.canBeSoldNow", { quantity: formatQtyIn(can, p.unit) }),
            limit?.product ? t("product.runsOutFirst", { name: limit.product.name }) : null,
            t("productform.ofComponentsEach", { cost: formatMoney(unitCost, currency) }),
          ].filter(Boolean).join(' · '))
        ),
        mode === 'build'
          ? el('button.btn.btn-primary', {
            type: 'button', html: icon('boxes', 15, 2),
            disabled: can <= 0,
            onclick: () => openBuildForm(p.id),
          }, t("product.build"))
          : el('span.badge', {}, t("product.noStockOfItsOwn"))
      ),
      el('div.item-list', { style: { marginTop: '12px' } }, rows.map((row) => el(row.product ? 'a.item-row' : 'div.item-row', {
        href: row.product ? productHref(row.product.id) : null,
        className: 'item-row row-stacks',
      },
        el('span.item-ic', { className: `item-ic${row.missing || row.allows <= 0 ? ' warn' : ''}`, html: icon(row.missing ? 'alert' : 'package', 17) }),
        el('div.grow', {},
          el('div.title', {}, row.product?.name || t("ui.deleted_product")),
          el('div.cell-sub', {}, row.missing
            ? t("ui.no_longer_in_the_products_list")
            : [
              t("palette.onHand", { quantity: formatQtyIn(row.onHand, row.product.unit), unit: unitLabel(row.product.unit, row.onHand) }),
              t("product.enoughFor", { quantity: formatQtyIn(row.allows, p.unit) }),
            ].join(' · '))
        ),
        el('strong', {}, t("product.each", { quantity: formatQtyIn(row.qty, row.product?.unit), unit: unitLabel(row.product?.unit, row.qty) }))
      )))
    );
  }

  /**
   * The kits this product is a part of — what a shortage here breaks,
   * and why its stock leaves without anyone touching it directly.
   */
  function usedInCard(p) {
    if (isKit(p)) return null;
    const kits = kitsUsing(p.id, store.products);
    if (!kits.length) return null;
    return el('div.card', {},
      el('h3.report-title', {}, t(kits.length === 1 ? 'product.partOfKit_one' : 'product.partOfKit_other', { count: kits.length })),
      el('div.item-list', { style: { marginTop: '10px' } }, kits.map((kit) => {
        const need = componentRows(kit, store.products).find((r) => r.productId === p.id);
        const can = buildableQty(kit, store.products);
        return el('a.item-row', { href: productHref(kit.id) },
          el('span.item-ic', { html: icon('boxes', 17) }),
          el('div.grow', {},
            el('div.title', {}, kit.name),
            el('div.cell-sub', {}, [
              t("product.takes", { quantity: formatQtyIn(need?.qty ?? 0, p.unit), unit: unitLabel(p.unit, need?.qty ?? 0) }),
              kitMode(kit) === 'build' ? t("product.buildable", { quantity: formatQtyIn(can, kit.unit) }) : t("product.sellable", { quantity: formatQtyIn(can, kit.unit) }),
            ].join(' · '))
          ),
          el('span', { html: icon('chevR', 16), style: { color: 'var(--ink-3)' } })
        );
      }))
    );
  }

  /* ---------- Where it's bought ---------- */

  /**
   * Every place this can be bought, preferred first, with their code,
   * their price and their lead time. The cheapest is marked, never
   * chosen — the app doesn't re-source anything on its own.
   */
  function sourcesCard(p) {
    const sources = sourcesOf(p);
    if (!sources.length) return null;
    const cheapest = cheapestSource(p);
    const compared = sources.filter((s) => s.price !== null).length > 1;
    const currency = store.settings.currency;
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, sources.length > 1 ? t("product.boughtFrom") : t("ui.supplier")),
          el('p.small.muted', {}, sources.length > 1
            ? t("product.reorderGroupsByTheDefaultALine")
            : t("product.whereThisOneComesFrom"))
        ),
        el('a.btn.btn-secondary', { href: '#/suppliers' }, t("ui.suppliers"))
      ),
      el('div.item-list', { style: { marginTop: '12px' } }, sources.map((source) => {
        const supplier = store.supplierById(source.supplierId);
        const lead = leadTimeFrom(source, supplier);
        const pack = packSizeFrom(source, p);
        const best = compared && cheapest && cheapest.supplierId === source.supplierId;
        return el('div.item-row.row-stacks', {},
          el('span.item-ic', { className: `item-ic${source.preferred ? ' accent' : ''}`, html: icon('truck', 17) }),
          el('div.grow', {},
            el('div.title', {}, supplier?.name || t("ui.no_supplier")),
            el('div.cell-sub', {}, [
              source.preferred ? 'default' : null,
              source.code ? t("reorder.sourceCode", { code: source.code }) : null,
              lead ? t(lead === 1 ? 'product.dayToArrive_one' : 'product.dayToArrive_other', { days: lead }) : null,
              pack ? t("product.perPack", { quantity: formatQtyIn(pack, p.unit) }) : null,
              best ? t("product.cheapestOnFile") : null,
            ].filter(Boolean).join(' · '))
          ),
          source.price === null
            ? el('span.small.muted', {}, t("product.noPriceOnFile"))
            : el('strong', {}, t("product.per", { quantity: formatMoney(source.price, currency), pack: unitLabel(p.unit, 1) }))
        );
      }))
    );
  }

  /* ---------- Open orders ---------- */

  function ordersCard(p, onOrder) {
    if (!onOrder) return null;
    const owed = store.orders.filter((o) => OPEN_ORDER_STATUSES.has(o.status)
      && o.lines.some((l) => l.productId === p.id && lineRemaining(l) > 0));
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, t("product.onOrder", { quantity: formatQtyIn(onOrder, p.unit), unit: unitLabel(p.unit, onOrder) })),
          el('p.small.muted', {}, t("product.stillDueOnOrdersYouHavePlaced"))
        ),
        el('a.btn.btn-secondary', { href: '#/reorder' }, t("ui.reorder"))
      ),
      el('div.item-list', { style: { marginTop: '12px' } }, owed.map((o) => {
        const line = o.lines.find((l) => l.productId === p.id);
        const due = lineRemaining(line);
        return el('a.item-row', { href: '#/reorder' },
          el('span.item-ic', { html: icon('cart', 17) }),
          el('div.grow', {},
            el('div.title', {}, `${o.reference}${o.supplierName ? `: ${o.supplierName}` : ''}`),
            el('div.cell-sub', {}, [
              t("product.placed", { time: timeAgo(o.orderedAt) }),
              o.status === 'partial' ? t("product.partlyReceived") : null,
            ].filter(Boolean).join(' · '))
          ),
          el('strong', {}, t("product.due", { quantity: formatQtyIn(due, p.unit) }))
        );
      }))
    );
  }

  /* ---------- Movement ---------- */

  function movementCard(p, { money, perDay, cover, demand }) {
    const series = movementSeries(store.activity, p.id, { days: MOVEMENT_DAYS });
    const points = series.map((d) => ({
      label: shortDate(d.date),
      value: d.out,
      sub: d.in ? t("product.received", { quantity: formatQtyIn(d.in, p.unit) }) : null,
    }));
    const totalOut = series.reduce((n, d) => n + d.out, 0);
    const totalIn = series.reduce((n, d) => n + d.in, 0);
    const sales = salesRows([p], store.activity, { days: MOVEMENT_DAYS }).find((r) => r.productId === p.id);
    const sold = sales ? salesTotals([sales]) : null;

    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, t("ui.movement")),
          el('p.small.muted', {}, t("product.unitsOutPerDayLastDays", { days: MOVEMENT_DAYS }))
        ),
        el('a.btn.btn-secondary', { href: '#/reports' }, t("ui.reports"))
      ),
      totalOut || totalIn
        ? lineChart(points, {
          format: (n) => `${formatQtyIn(n, p.unit)} ${unitLabel(p.unit, n)}`,
          caption: t("product.outInOverDays", { out: formatQtyIn(totalOut, p.unit), inbound: formatQtyIn(totalIn, p.unit), days: MOVEMENT_DAYS }),
        })
        : el('p.chart-empty', {}, t("product.nothingHasMovedInThisWindow")),
      el('p.small.muted', { style: { marginTop: '10px' } }, [
        perDay ? t("product.sellsOverTheLastDays", { rate: rateLabel(perDay, p.unit), days: demand.days }) : t("product.notEnoughDemandYetToStateA"),
        cover !== null ? coverLabel(cover) : null,
        sold ? t("product.takenInGrossProfit", { revenue: money(sold.revenue), profit: money(sold.profit) }) : null,
      ].filter(Boolean).join(' · '))
    );
  }

  /* ---------- Recent activity ---------- */

  function activityCard(p) {
    const rows = store.activity.filter((a) => a.productId === p.id).slice(0, 6);
    return el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, t("ui.recent_activity")),
          el('p.small.muted', {}, t("product.whatHasHappenedToThisOne"))
        ),
        el('a.btn.btn-secondary', { href: `#/history?product=${encodeURIComponent(p.id)}` }, t("ui.see_all"))
      ),
      rows.length
        ? el('div.item-list', { style: { marginTop: '12px' } }, rows.map((a) => el('div.item-row', {},
          el('span.item-ic', { html: icon(kindIcon(a.kind), 17) }),
          el('div.grow', {},
            el('div.title', {}, displayKind(a.kind)),
            el('div.cell-sub', {}, [displayActivity(a), displayActivityNote(a)].filter(Boolean).join(' · '))
          ),
          a.delta
            ? el('span.activity-delta', { className: `activity-delta ${a.delta > 0 ? 'pos' : 'neg'}` },
              `${a.delta > 0 ? '+' : ''}${formatQtyIn(a.delta, a.unit)}`)
            : null,
          el('span.small.muted', { style: { whiteSpace: 'nowrap' } }, timeAgo(a.at))
        )))
        : el('p.small.muted', { style: { marginTop: '10px' } }, t("product.nothingRecordedForThisProductYet"))
    );
  }

  render();
  return root;
}

/** "4 Aug" — short enough for an axis end. */
function shortDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y) return String(iso);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
