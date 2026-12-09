import { language, t } from '../i18n/index.js';
/**
 * Reports: what the numbers have been doing, from data the app already
 * keeps — a daily snapshot series, the activity log, and the products
 * themselves. Movement figures state their own window, since the log
 * only reaches so far back.
 */

import { el, clear } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../lib/store.js';
import { lineChart, barList } from '../ui/chart.js';
import {
  snapshotSeries, topMovers, deadStock, valueByCategory, valueByLocation,
  marginRows, averageMargin, logReach, reportRows,
  shrinkageRows, shrinkageTotals, unspecifiedRemovals,
  salesRows, salesTotals, topEarners, untrackedSales,
} from '../lib/reports.js';
import { displayReason } from '../ui/activity.js';
import { stocktakeHistory, countVarianceTotals } from '../lib/stocktake.js';
import { inventoryStats, activeProducts } from '../lib/inventory.js';
import { EACH, formatQtyIn, isCountUnit, unitLabel } from '../lib/units.js';
import { formatMoney, formatQty, timeAgo, downloadFile, dateStamp } from '../lib/util.js';
import { toCSV } from '../lib/csv.js';
import { printView } from '../ui/print.js';
import { toast } from '../ui/toast.js';
import { productHref } from './product.js';

const RANGES = [7, 30, 90];

const MEASURES = [
  { key: 'value', label: t('ui.stock_value') },
  { key: 'units', label: t('reports.unitsOnHand') },
];

export function reportsView() {
  const root = el('div.main-inner');
  let days = 30;
  let measure = 'value';

  const render = () => renderInto();
  store.addEventListener('change', render);
  root.destroy = () => store.removeEventListener('change', render);

  // Looking at the report is as good a moment as any to take today's
  // reading, so the last point is never stale while you read it.
  store.recordSnapshot().catch(() => {});

  function renderInto() {
    clear(root);
    const currency = store.settings.currency;
    const money = (n) => formatMoney(n, currency);
    const stats = inventoryStats(store.products, store.settings.defaultLowStock);

    root.append(el('div.view-head', {},
      el('div', {},
        el('h1.view-title', {}, t('ui.reports')),
        el('p.view-sub', {}, t('reports.subtitle'))
      ),
      el('div.view-actions', {},
        segmented(t('reports.timeRange'), RANGES.map((days) => ({ key: days, label: t('reports.days', { days }) })), days, (v) => { days = v; render(); }),
        el('button.btn.btn-secondary', { html: icon('fileDown', 16, 2), onclick: exportCSV }, ' ' + t('reports.export')),
        el('button.btn.btn-secondary', { html: icon('printer', 16, 2), onclick: () => printView() }, ' ' + t('reports.print'))
      )
    ));

    if (!store.products.length) {
      root.append(el('div.card', {}, el('div.empty', {},
        el('div.empty-icon', { html: icon('chart', 26) }),
        el('h3', {}, t('reports.empty')),
        el('p', {}, t('reports.emptyHint'))
      )));
      return;
    }

    /* --- Stock over time --- */
    const series = snapshotSeries(store.snapshots, { days });
    const points = series.map((s) => ({
      label: shortDate(s.date),
      value: measure === 'value' ? s.value : s.units,
      sub: measure === 'value' ? quantityAndUnit(s.units) : money(s.value),
    }));

    root.append(
      el('h2.section-title', {}, t('reports.stockTrend'),
        el('div.grow'),
        segmented(t('reports.measure'), MEASURES.map((m) => ({ key: m.key, label: m.label })), measure, (v) => { measure = v; render(); })
      ),
      el('div.card', {},
        lineChart(points, {
          format: measure === 'value' ? money : formatQty,
          caption: t('reports.trendCaption', { measure: measure === 'value' ? t('reports.stockValueAtCost') : t('reports.unitsOnHand'), days }),
        }),
        // Where the inventory stands right now, whether or not there is
        // a line yet. The chart's own empty state already explains the
        // missing line ("this fills in a point a day"); this used to say
        // it a second time, in different words, directly underneath —
        // and today's figure is the one thing a single point can tell you.
        el('p.small.muted', { style: { marginTop: '10px' } },
          countedText('reports.today', stats.products, { amount: money(stats.value) }))
      )
    );

    /* --- Movement --- */
    const movers = topMovers(store.activity, { days, limit: 8 });
    const dead = deadStock(store.products, store.activity, { days: Math.max(days, 30), limit: 8 });

    root.append(el('h2.section-title', {}, t('ui.movement')), el('div.report-grid', {},
      el('div.card', {},
        el('h3.report-title', {}, t('reports.topMovers')),
        el('p.small.muted', {}, t('reports.outWindow', { days })),
        barList(movers.map((m) => ({
          label: m.name,
          value: m.out,
          display: quantityAndUnit(m.out, m.unit),
          sub: m.in ? t('reports.received', { quantity: formatQtyIn(m.in, m.unit) }) : null,
        })), { empty: t('reports.noOut') }),
        reachNote()
      ),
      el('div.card', {},
        el('h3.report-title', {}, t('reports.deadStock')),
        el('p.small.muted', {}, t('reports.deadWindow', { days: Math.max(days, 30) })),
        dead.length
          ? el('div.item-list.flush', {}, dead.map(({ product: p, value }) => el('a.item-row', {
            href: productHref(p.id),
          },
            el('div.grow', {},
              el('div.title', {}, p.name),
              el('div.sub', {}, t('reports.onHand', { quantity: quantityAndUnit(p.quantity, p.unit) }))
            ),
            el('strong', {}, money(value))
          )))
          : el('p.chart-empty', {}, t('reports.noDeadStock'))
      )
    ));

    /* --- Sales ---
       The only figures on this page that have seen a real sale: revenue
       at the price recorded on each removal, COGS at the cost frozen on
       the same entry. Removals with no price are counted separately and
       never valued at list price. */
    const sales = salesRows(store.products, store.activity, { days });
    const sold = salesTotals(sales);
    const earners = topEarners(sales);
    const unpriced = untrackedSales(store.activity, { days });
    const listMargin = averageMargin(store.products);

    root.append(el('h2.section-title', {}, t('reports.sales')));
    if (!sales.length) {
      root.append(el('div.card', {},
        el('h3.report-title', {}, t('reports.noSales')),
        el('p.small.muted', { style: { marginTop: '4px' } },
          t('reports.noSalesHint')),
        unpriced.count
          ? el('p.small.muted', { style: { marginTop: '8px' } },
            countedText('reports.unpricedSimple', unpriced.count))
          : null
      ));
    } else {
      root.append(
        el('div.stat-grid', {},
          statTile('cart', t('reports.revenue'), money(sold.revenue),
            countedText('reports.salesWindow', sold.sales, { days })),
          statTile('boxes', t('reports.costOfGoods'), money(sold.cost), t('reports.costRecorded')),
          statTile('chart', t('reports.grossProfit'), money(sold.profit),
            sold.profit < 0 ? t('reports.soldBelowCost') : t('reports.profitDefinition'),
            sold.profit < 0 ? 'critical' : ''),
          statTile('percent', t('reports.realizedMargin'), sold.margin === null ? '–' : percent(sold.margin),
            listMargin === null ? t('reports.actualSales') : t('reports.listMargin', { margin: percent(listMargin) }))
        ),
        el('div.card', { style: { marginTop: '10px' } },
          el('div.report-head', {},
            el('div', {},
              el('h3.report-title', {}, t('reports.topEarners')),
              el('p.small.muted', {}, t('reports.profitWindow', { days }))
            ),
            sold.units > 0
              ? el('span.badge.ok', { title: t('reports.countedUnitsSold') },
                t('reports.quantitySold', { quantity: quantityAndUnit(sold.units) }))
              : null
          ),
          barList(earners.map((r) => ({
            label: r.name,
            value: r.profit,
            display: money(r.profit),
            sub: t('reports.productRevenue', { quantity: quantityAndUnit(r.units, r.unit), amount: money(r.revenue) }),
          })), { empty: t('reports.noPricedSales') }),
          sales.length > earners.length
            ? el('p.small.muted', { style: { marginTop: '10px' } }, t('reports.topRows', { shown: earners.length, total: sales.length }))
            : null,
          unpriced.count
            ? el('p.small.muted', { style: { marginTop: '10px' } },
              countedText('reports.unpricedExcluded', unpriced.count))
            : null
        )
      );
    }

    /* --- Shrinkage --- */
    const shrink = shrinkageRows(store.products, store.activity, { days });
    const shrinkTotals = shrinkageTotals(shrink);
    const untagged = unspecifiedRemovals(store.activity, { days });

    root.append(el('h2.section-title', {}, t('reports.shrinkage')), el('div.card', {},
      el('div.report-head', {},
        el('div', {},
          el('h3.report-title', {}, shrink.length ? t('reports.writtenOff', { amount: money(shrinkTotals.value) }) : t('reports.noWriteOffs')),
          el('p.small.muted', {}, t('reports.writeOffWindow', { days }))
        ),
        shrinkTotals.units > 0
          ? el('span.badge.out', { title: t('reports.countedUnitsLost') }, quantityAndUnit(shrinkTotals.units))
          : null
      ),
      shrink.length
        ? barList(shrink.slice(0, 8).map((r) => ({
          label: r.name,
          value: r.value,
          display: money(r.value),
          sub: Object.entries(r.reasons)
            .map(([k, n]) => `${quantityAndUnit(n, r.unit)} ${displayReason(k).toLowerCase()}`)
            .join(' · '),
        })))
        : el('p.chart-empty', {}, t('reports.noShrinkage')),
      shrink.length > 8
        ? el('p.small.muted', { style: { marginTop: '10px' } }, t('reports.largestShrinkage', { total: shrink.length }))
        : null,
      untagged
        ? el('p.small.muted', { style: { marginTop: '10px' } },
          countedText('reports.noReason', untagged))
        : null
    ));

    /* --- What counting found ---
       A write-off is stock somebody wrote off. A count is the only
       moment the app learns what is genuinely missing, so it is the
       only honest source for that trend. */
    const counts = stocktakeHistory(store.stocktakes, { days });
    if (counts.length) {
      const found = countVarianceTotals(counts);
      root.append(el('div.card', { style: { marginTop: '10px' } },
        el('div.report-head', {},
          el('div', {},
            el('h3.report-title', {}, found.short
              ? t('reports.countShort', { amount: money(found.short) })
              : t('reports.countNoShort')),
            el('p.small.muted', {}, countedText('reports.countsWindow', counts.length, { days }))
          ),
          found.over
            ? el('span.badge.ok', { title: t('reports.countOverTitle') }, t('reports.countOver', { amount: money(found.over) }))
            : null
        ),
        barList(counts.slice(0, 8).map((r) => ({
          label: displayCount(r),
          value: Math.abs(Number(r.value) || 0),
          display: `${r.value > 0 ? '+' : ''}${money(r.value)}`,
          sub: [
            t('reports.counted', { quantity: formatQty(r.counted) }),
            r.skipped ? t('reports.countSkipped', { quantity: formatQty(r.skipped) }) : null,
            r.unitsShort ? t('reports.countUnitsShort', { quantity: quantityAndUnit(r.unitsShort) }) : null,
          ].filter(Boolean).join(' · '),
        })), { empty: t('reports.noCounts') }),
        el('p.small.muted', { style: { marginTop: '10px' } },
          t('reports.countValuation'))
      ));
    }

    /* --- Where the value sits --- */
    const byCategory = valueByCategory(store.products, t('reports.uncategorized'));
    const byLocation = valueByLocation(store.products, store.locations, t('stock.locationUnassigned'));

    root.append(el('h2.section-title', {}, t('reports.valueBreakdown')), el('div.report-grid', {},
      el('div.card', {},
        el('h3.report-title', {}, t('reports.byCategory')),
        el('p.small.muted', {}, t('ui.at_purchase_cost')),
        barList(byCategory.slice(0, 8).map((r) => ({
          label: r.label,
          value: r.value,
          display: money(r.value),
          sub: countedText('reports.products', r.products),
        })), { empty: t('reports.noCategories') })
      ),
      el('div.card', {},
        el('h3.report-title', {}, t('reports.byLocation')),
        el('p.small.muted', {}, t('ui.at_purchase_cost')),
        barList(byLocation.slice(0, 8).map((r) => ({
          label: r.label,
          value: r.value,
          display: money(r.value),
          sub: countedText('reports.products', r.products),
        })), { empty: t('reports.noLocatedStock') })
      )
    ));

    /* --- Margins --- */
    const margins = marginRows(store.products);
    const below = margins.filter((m) => m.belowCost);
    const average = averageMargin(store.products);

    root.append(el('h2.section-title', {}, t('reports.margins')));
    if (!margins.length) {
      root.append(el('div.card', {}, el('p.small.muted', {},
        t('reports.noMargins'))));
    } else {
      // Active products only, like the numerator — and every other
      // number on this page. Archived items can't be priced into the
      // margins list, so counting them here overstated how many
      // products "lack" a price. The noun follows the total and the
      // verb follows the count, so one priced product of one doesn't
      // read "1 of 1 products are priced".
      const priceable = activeProducts(store.products).length;
      const priced = margins.length === 1 && priceable > 1
        ? t('reports.pricedSingleAmongMany', { count: formatQty(margins.length), total: formatQty(priceable) })
        : countedText('reports.priced', margins.length, { total: formatQty(priceable) });
      root.append(el('div.card', {},
        el('div.report-head', {},
          el('div', {},
            el('h3.report-title', {}, t('reports.averageMargin', { margin: percent(average) })),
            el('p.small.muted', {}, priced)
          ),
          below.length
            ? el('span.badge.out', { title: t('reports.belowCostTitle') }, t('reports.belowCostCount', { count: formatQty(below.length) }))
            : null
        ),
        el('div.table-wrap', { style: { marginTop: '12px' } }, el('table.table.compact', {},
          el('thead', {}, el('tr', {},
            el('th', { scope: 'col' }, t('ui.product')),
            el('th.num', { scope: 'col' }, t('ui.cost')),
            el('th.num', { scope: 'col' }, t('ui.price')),
            el('th.num', { scope: 'col' }, t('reports.marginRate'))
          )),
          el('tbody', {}, margins.slice(0, 12).map((m) => el('tr', {},
            el('td', {},
              el('a.cell-link', { href: productHref(m.product.id) }, el('div.cell-main', {}, m.product.name)),
              m.belowCost ? el('div.cell-sub', { style: { color: 'var(--danger)' } }, t('reports.belowCost')) : null
            ),
            el('td.num', {}, money(m.cost)),
            el('td.num', {}, money(m.product.price)),
            el('td.num', { style: m.belowCost ? { color: 'var(--danger)', fontWeight: 650 } : null },
              percent(m.percent))
          )))
        )),
        margins.length > 12
          ? el('p.small.muted', { style: { marginTop: '10px' } }, t('reports.lowestMargins', { total: margins.length }))
          : null
      ));
    }
  }

  function exportCSV() {
    if (!store.products.length && !store.activity.length) {
      toast(t('ui.nothing_to_export_yet'), { icon: 'info' });
      return;
    }
    const rows = reportRows({
      products: store.products,
      snapshots: store.snapshots,
      activity: store.activity,
      locations: store.locations,
      defaultLow: store.settings.defaultLowStock,
      days,
    });
    downloadFile(`inventory-report-${days}d-${dateStamp()}.csv`, toCSV(rows));
    toast(t('reports.exported'), { icon: 'fileDown' });
  }

  /** How far back the movement numbers can actually see. */
  function reachNote() {
    const oldest = logReach(store.activity);
    if (!oldest) return null;
    const archived = store.archives.length;
    return el('p.small.muted', { style: { marginTop: '10px' } },
      t(archived ? 'reports.logReachArchived' : 'reports.logReach', {
        date: language === 'en' ? timeAgo(oldest) : shortDateFormat.format(new Date(oldest)),
      }));
  }

  function segmented(label, options, current, onPick) {
    const seg = el('div.segmented', { role: 'group', 'aria-label': label },
      options.map((o) => el('button', {
        type: 'button',
        dataset: { key: String(o.key) },
        'aria-pressed': String(o.key === current),
        onclick: () => {
          // onPick rebuilds the whole view — the charts really do have
          // to re-render — taking this button with it. Focus follows
          // to its replacement instead of falling to <body>.
          onPick(o.key);
          root.querySelector(`.segmented[aria-label="${label}"] button[data-key="${o.key}"]`)?.focus();
        },
      }, o.label))
    );
    return seg;
  }

  render();
  return root;
}

/** A stat tile, the same shape the Overview uses for its headline figures. */
function statTile(ic, label, value, sub, tone = '') {
  return el('div.stat', { className: `stat ${tone}`.trim() },
    el('div.label', { html: icon(ic, 14, 2) }, el('span', {}, label)),
    el('div.value', {}, value),
    el('div.sub', {}, sub)
  );
}

/**
 * A margin, always to one decimal. The maths already rounds there, but
 * a whole number printed itself as "54%" among "42.9%" and "51.9%" —
 * one row per column whose decimal point didn't line up with the rest
 * in a right-aligned, tabular-figure column. Intl, not toFixed, so the
 * separator matches every other number on the page.
 */
const PCT_FMT = new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const percent = (n) => `${PCT_FMT.format(Number(n) || 0)}%`;

/** "4 Aug" — short enough for an axis end. */
const shortDateFormat = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short' });

function countedText(key, count, values = {}) {
  return t(count === 1 ? `${key}_one` : `${key}_other`, { ...values, count: formatQty(count) });
}

function quantityAndUnit(quantity, unit = EACH) {
  const label = language === 'zh-CN' && isCountUnit(unit) ? t('ui.count_unit_each') : unitLabel(unit, quantity);
  return `${formatQtyIn(quantity, unit)} ${label}`;
}

function displayCount(record) {
  const recorded = record.scope?.label;
  const scope = !recorded || (recorded === 'Everything' && !record.scope.category && record.scope.locationId == null)
    ? t('ui.everything')
    : recorded;
  return `${scope} · ${shortDateFormat.format(new Date(Number(record.committedAt) || Date.now()))}`;
}

function shortDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y) return String(iso);
  return shortDateFormat.format(new Date(y, m - 1, d));
}
