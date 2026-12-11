// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import en from '../src/i18n/en.json';
import zh from '../src/i18n/zh-CN.json';

afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  document.querySelector('meta[name="inventory-default-language"]')?.remove();
  vi.unstubAllGlobals();
});

it('keeps bilingual message keys and interpolation fields in sync', () => {
  const sortedKeys = (copy) => Object.keys(copy).sort();
  const fields = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, field]) => field).sort();
  expect(sortedKeys(zh)).toEqual(sortedKeys(en));
  for (const key of sortedKeys(en)) {
    expect(zh[key].trim(), key).toBeTruthy();
    expect(fields(zh[key]), key).toEqual(fields(en[key]));
  }
});

it('reads Chinese CSV headers and preserves the standard export header', async () => {
  const { parseCSV, productsToCSV, autoMapColumns, looksLikeHeader } = await import('../src/lib/csv.js');
  const [header] = parseCSV('商品名称,货号,库存 数量,单位,仓库,备注\n茶杯,CUP-1,10,件,一号仓,测试');
  expect(looksLikeHeader(header)).toBe(true);
  expect(autoMapColumns(header)).toEqual({ name: 0, sku: 1, quantity: 2, unit: 3, location: 4, notes: 5 });
  const [canonicalHeader, data] = parseCSV(productsToCSV([{ name: '茶杯', sku: 'CUP-1', quantity: 10 }]));
  expect(canonicalHeader.slice(0, 3)).toEqual(['Name', 'SKU', 'Barcode']);
  const mapping = autoMapColumns(canonicalHeader);
  expect(data[mapping.name]).toBe('茶杯');
  expect(data[mapping.sku]).toBe('CUP-1');
});

it('renders core inventory flows in both languages with the same resulting inventory and audit codes', async () => {
  async function run(locale) {
    vi.resetModules();
    const meta = document.createElement('meta');
    meta.name = 'inventory-default-language';
    meta.content = 'zh-CN';
    document.head.append(meta);
    localStorage.clear();
    if (locale === 'en') localStorage.setItem('inventory.display-language', 'en');

    const kv = new Map();
    vi.stubGlobal('puter', {
      env: 'web',
      auth: { getUser: async () => ({ username: 'fixture' }), isSignedIn: () => true },
      kv: {
        list: async (prefix) => [...kv.keys()].filter((key) => key.startsWith(prefix.replace(/\*$/, ''))),
        get: async (key) => kv.get(key) ?? null,
        set: async (key, value) => { kv.set(key, structuredClone(value)); return true; },
        del: async (key) => { kv.delete(key); return true; },
      },
    });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));

    const { language } = await import('../src/i18n/index.js');
    const { store } = await import('../src/lib/store.js');
    const { openStockForm } = await import('../src/ui/stockform.js');
    const { stocktakeView } = await import('../src/views/stocktake.js');
    const { takeoutView } = await import('../src/views/takeout.js');
    expect(language).toBe(locale);

    await store.init();
    const warehouse = await store.addLocation({ name: 'Warehouse' });
    const shop = await store.addLocation({ name: 'Shop' });
    const product = await store.addProduct({ name: 'Tea cup', sku: 'CUP-1', quantity: 10, locationId: warehouse.id });

    async function quickStock(mode, quantity, text, nextQuantity, expectedAtShop) {
      openStockForm(product.id, { mode, locationId: warehouse.id });
      const input = document.querySelector('#stock-qty');
      const form = input.form;
      expect(form.textContent).toContain(text);
      input.value = String(quantity);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const submit = form.querySelector('button[type="submit"]');
      expect(submit.disabled).toBe(false);
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => {
        const updated = store.productById(product.id);
        expect(updated.quantity).toBe(nextQuantity);
        if (expectedAtShop !== undefined) expect(updated.stock[shop.id]).toBe(expectedAtShop);
        expect(form.isConnected).toBe(false);
      });
    }
    const chinese = locale === 'zh-CN';
    await quickStock('add', 3, chinese ? '入库' : 'Receive', 13);
    await quickStock('move', 4, chinese ? '调拨' : 'Move', 13, 4);

    const takeout = takeoutView();
    expect(takeout.textContent).toContain(chinese ? '出库' : 'Take out');
    takeout.destroy?.();
    await store.startTakeout({ locationId: warehouse.id, reason: 'sold' });
    await store.addToTakeout(product.id, { qty: 2 });
    await store.applyTakeout();

    const count = stocktakeView();
    expect(count.textContent).toContain(chinese ? '开始盘点' : 'Start counting');
    expect(count.textContent).not.toContain('null');
    count.destroy?.();
    await store.startStocktake({ locationId: warehouse.id });
    await store.setStocktakeCount(product.id, 6);
    await store.applyStocktake();

    const updated = store.productById(product.id);
    const result = {
      total: updated.quantity,
      main: updated.stock[warehouse.id],
      shop: updated.stock[shop.id],
      activity: store.activity.map(({ kind, reason }) => [kind, reason ?? null]),
    };
    meta.remove();
    return result;
  }

  const chinese = await run('zh-CN');
  const english = await run('en');
  expect(chinese).toEqual(english);
  expect(chinese).toMatchObject({ total: 10, main: 6, shop: 4 });
  expect(chinese.activity).toContainEqual(['remove', 'sold']);
});


it.each([
  ['zh-CN', '供应商', '暂无供应商', '添加供应商', '供应商名称', '报价表', '供应商货号', '编辑供应商', '删除此供应商？'],
  ['en', 'Suppliers', 'No suppliers yet', 'Add supplier', 'Name', 'Price list', 'Their code', 'Edit supplier', 'Delete supplier?'],
])('localizes the supplier list, price table and forms in %s', async (
  locale, title, empty, add, name, prices, code, edit, deleteQuestion,
) => {
  vi.resetModules();
  localStorage.setItem('inventory.display-language', locale);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const { store } = await import('../src/lib/store.js');
  const { suppliersView } = await import('../src/views/suppliers.js');
  const root = suppliersView();
  document.body.append(root);
  const press = (container, text) => {
    const button = [...container.querySelectorAll('button')].find((node) => node.textContent.trim() === text);
    expect(button, text).toBeTruthy();
    button.click();
  };
  try {
    expect(root.querySelector('h1').textContent).toBe(title);
    expect(root.textContent).toContain(empty);
    press(root, add);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.textContent).toContain(name);
    dialog.querySelector('button.icon-btn').click();
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));

    const supplier = { id: 's1', name: 'Supplier Ltd', leadTimeDays: 1, minOrder: 19 };
    store.suppliers = [supplier];
    store.products = [{
      id: 'p1', name: 'Tea cup', supplierId: supplier.id, quantity: 8, cost: 2,
      unit: 'each', sources: [{ supplierId: supplier.id, code: 'V-123', price: 3 }],
    }];
    store.dispatchEvent(new Event('change'));
    expect(root.textContent).toContain('Supplier Ltd');
    const details = root.querySelector('details');
    expect(details.querySelector('summary').textContent).toContain(prices);
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    expect(details.textContent).toContain(code);
    expect(details.textContent).toContain('V-123');
    root.querySelector('.entity-card button.icon-btn').click();
    expect(document.querySelector('[role="dialog"]').textContent).toContain(edit);
    press(document.querySelector('[role="dialog"]'), locale === 'zh-CN' ? '删除供应商' : 'Delete supplier');
    expect(document.body.textContent).toContain(deleteQuestion);
    expect(store.suppliers[0]).toBe(supplier);
  } finally {
    root.destroy();
  }
});


it('localizes report charts and keeps the displayed values and CSV equivalent', async () => {
  const now = Date.now();
  const { Blob: NodeBlob } = await import('node:buffer');
  const realURL = URL;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    async function render(locale) {
      vi.resetModules();
      localStorage.setItem('inventory.display-language', locale);
      const { dateStamp } = await import('../src/lib/util.js');
      const { store } = await import('../src/lib/store.js');
      const { reportsView } = await import('../src/views/reports.js');
      vi.spyOn(store, 'recordSnapshot').mockResolvedValue(null);
      const fixture = { id: 'p1', name: 'Tea cup', cost: 2, quantity: 10, price: 5, unit: 'each', stock: { '': 10 } };
      const activity = { at: now, productId: fixture.id, name: fixture.name, unit: 'each' };
      store.products = [fixture];
      store.activity = [
        { ...activity, kind: 'remove', reason: 'sold', delta: -2, cost: 2, price: 5 },
        { ...activity, kind: 'remove', reason: 'damaged', delta: -1 },
      ];
      store.snapshots = [
        { date: dateStamp(new Date(now - 86400000)), value: 22, units: 11 },
        { date: dateStamp(new Date(now)), value: 20, units: 10 },
      ];
      store.stocktakes = [{ committedAt: now, counted: 1, unitsShort: 2, value: -4, scope: { locationId: null, label: 'Everything' } }];

      const chinese = locale === 'zh-CN';
      const root = reportsView();
      document.body.append(root);
      try {
        const chart = root.querySelector('.chart');
        expect(root.querySelector('h1').textContent).toBe(chinese ? '报表' : 'Reports');
        expect(chart.querySelector('figcaption').textContent).toContain(chinese ? '近 30 天' : 'last 30 days');
        expect(chart.querySelector('.chart-peak').textContent).toContain(chinese ? '峰值' : 'Peak');
        expect(root.textContent).toContain(chinese ? '未分类' : 'Uncategorized');
        expect(root.textContent).toContain(chinese ? '未分配地点' : 'No location');
        expect(root.textContent).toContain(chinese ? '损坏' : 'damaged');
        expect(root.textContent).toContain(chinese ? '盘亏金额' : 'unaccounted for by counting');
        expect(root.textContent).toContain('Tea cup');

        const stats = [...root.querySelectorAll('.stat .value')].map((node) => node.textContent);
        expect(stats).toEqual(['$10.00', '$4.00', '$6.00', '60.0%']);
        root.querySelector('button[data-key="7"]').click();
        expect(root.querySelector('.chart figcaption').textContent).toContain(chinese ? '近 7 天' : 'last 7 days');
        root.querySelector('button[data-key="units"]').click();
        expect(root.querySelector('.chart-peak').textContent).toContain('11');

        let exported;
        vi.stubGlobal('Blob', NodeBlob);
        vi.stubGlobal('URL', class extends realURL {
          static createObjectURL(blob) { exported = blob.text(); return 'blob:report'; }
          static revokeObjectURL() {}
        });
        [...root.querySelectorAll('button')].find((button) => button.textContent.trim() === (chinese ? '导出' : 'Export')).click();
        expect(exported).toBeDefined();
        const csv = await exported;
        expect(csv).toContain('Period,Last 7 days');
        return csv;
      } finally {
        root.destroy();
        root.remove();
      }
    }
    expect(await render('zh-CN')).toBe(await render('en'));
  } finally {
    click.mockRestore();
  }
});


it('localizes reorder, order sheets and receiving with the same purchase quantities and CSV', async () => {
  const { Blob: NodeBlob } = await import('node:buffer');
  const realURL = URL;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    async function run(locale) {
      vi.resetModules();
      localStorage.setItem('inventory.display-language', locale);
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      const kv = new Map();
      vi.stubGlobal('puter', {
        env: 'web',
        auth: { getUser: async () => ({ username: 'fixture' }), isSignedIn: () => true },
        kv: {
          list: async (prefix) => [...kv.keys()].filter((key) => key.startsWith(prefix.replace(/\*$/, ''))),
          get: async (key) => kv.get(key) ?? null,
          set: async (key, value) => { kv.set(key, structuredClone(value)); return true; },
          del: async (key) => { kv.delete(key); return true; },
        },
      });
      const { store } = await import('../src/lib/store.js');
      const { reorderView } = await import('../src/views/reorder.js');
      await store.init();
      const supplier = await store.addSupplier({ name: 'Vendor Ltd', email: 'vendor@example.test', minOrder: 30, leadTimeDays: 2 });
      const product = await store.addProduct({
        name: 'Tea cup', sku: 'CUP-1', quantity: 1, cost: 2, lowStock: 3, reorderQty: 4,
        supplierId: supplier.id, sources: [{ supplierId: supplier.id, price: 3, code: 'V-123' }],
      });
      const chinese = locale === 'zh-CN';
      const root = reorderView();
      document.body.append(root);
      const press = (container, text) => {
        const button = [...container.querySelectorAll('button')].find((node) => node.textContent.trim() === text);
        expect(button, text).toBeTruthy();
        button.click();
      };
      try {
        expect(root.querySelector('h1').textContent).toBe(chinese ? '补货' : 'Reorder');
        expect(root.querySelector('.order-min-warning').textContent).toContain(chinese ? '最低起订金额' : 'minimum');
        expect(root.querySelector('.order-qty').value).toBe('4');
        const mail = root.querySelector('a[href^="mailto:"]').getAttribute('href');
        expect(decodeURIComponent(mail)).toContain(chinese ? '采购单' : 'Order');
        let exported;
        vi.stubGlobal('Blob', NodeBlob);
        vi.stubGlobal('URL', class extends realURL {
          static createObjectURL(blob) { exported = blob.text(); return 'blob:order'; }
          static revokeObjectURL() {}
        });
        press(root, 'CSV');
        expect(exported).toBeDefined();
        const csv = await exported;
        expect(csv).toContain('Supplier code,SKU,Product,Quantity,Unit');
        expect(csv).toContain('V-123,CUP-1,Tea cup,4,each');

        press(root, chinese ? '标记为已下单' : 'Mark as ordered');
        await vi.waitFor(() => expect(root.textContent).toContain(chinese ? '已下单' : 'On order'));
        const order = store.openOrders()[0];
        expect(order.lines[0]).toMatchObject({ qty: 4, received: 0, price: 3 });
        press(root, chinese ? '收货…' : 'Receive…');
        const dialog = document.querySelector('[role="dialog"]');
        expect(dialog.textContent).toContain(chinese ? '采购收货' : 'Receive');
        const arrived = dialog.querySelector('input[type="number"]');
        expect(arrived.value).toBe('4');
        arrived.value = '2';
        arrived.dispatchEvent(new Event('input', { bubbles: true }));
        expect(dialog.textContent).toContain(chinese ? '未到齐' : 'short');
        arrived.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await vi.waitFor(() => {
          expect(store.orderById(order.id).status).toBe('partial');
          expect(dialog.isConnected).toBe(false);
        });
        expect(root.textContent).toContain(chinese ? '部分到货' : 'Partial');
        press(root, chinese ? '结束未交齐订单' : 'Close short');
        expect(document.querySelector('[role="dialog"]').textContent)
          .toContain(chinese ? '结束这笔未交齐的采购单？' : 'Close this order short?');
        const line = store.orderById(order.id).lines[0];
        return { csv, received: line.received, qty: line.qty, cost: store.productById(product.id).cost, onHand: store.productById(product.id).quantity };
      } finally {
        root.destroy();
        document.body.replaceChildren();
      }
    }
    const chinese = await run('zh-CN');
    expect(chinese).toEqual(await run('en'));
    expect(chinese).toMatchObject({ received: 2, qty: 4, onHand: 3, cost: 2.67 });
  } finally {
    click.mockRestore();
  }
});

it.each([
  ['zh-CN', '尚未设置库位最低库存', '编辑库位', '保持原样', '打印条码标签', '选择 CSV 文件', '件'],
  ['en', 'No minimums set yet', 'Edit location', 'Leave unchanged', 'Print barcode labels', 'Choose a CSV file', 'units'],
])('localizes warehouse and product tools in %s', async (
  locale, minimums, edit, unchanged, print, csv, unit,
) => {
  vi.resetModules();
  localStorage.setItem('inventory.display-language', locale);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const { store } = await import('../src/lib/store.js');
  const { locationsView } = await import('../src/views/locations.js');
  const { openBulkEditForm } = await import('../src/ui/bulkform.js');
  const { openLabelForm } = await import('../src/ui/labelform.js');
  const { openImporter } = await import('../src/ui/importer.js');
  store.locations = [{ id: 'l1', name: 'Warehouse A' }];
  store.products = [
    { id: 'p1', name: 'Tea cup', quantity: 8, unit: 'each', locationId: 'l1', stock: { l1: 8 } },
    { id: 'p2', name: 'Tea tray', quantity: 0, unit: 'each', stock: {} },
  ];

  async function verifyDialog(open, copy) {
    open();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.textContent).toContain(copy);
    dialog.querySelector('button.icon-btn').click();
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
  }

  const root = locationsView();
  document.body.append(root);
  try {
    expect(root.textContent).toContain(minimums);
    expect(root.textContent).toContain('Warehouse A');
    expect(root.textContent).toContain(unit);
    expect(store.locationName('')).toBe('No location');
    await verifyDialog(() => root.querySelector('.entity-card button.icon-btn').click(), edit);
    await verifyDialog(() => openBulkEditForm(['p1', 'p2']), unchanged);
    await verifyDialog(() => openLabelForm(['p1']), print);
    await verifyDialog(() => openImporter(), csv);
  } finally {
    root.destroy();
  }
});

it.each([
  ['zh-CN', '缺货', '剩余 0 件', '新增 0 项，更新 256 项', '件', '最长边缩至最多 800 像素', '无法识别采购成本'],
  ['en', 'Out of stock', '0 units left', '0 added, 256 updated', 'each', '800 pixels on the longest side', 'Unreadable cost'],
])('localizes inventory status, saved import activity, and product forms in %s', async (
  locale, status, remaining, importSummary, unit, photoHint, invalidCost,
) => {
  vi.resetModules();
  localStorage.setItem('inventory.display-language', locale);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('puter', { fs: {} });
  const { store } = await import('../src/lib/store.js');
  const { dashboardView } = await import('../src/views/dashboard.js');
  const { historyView } = await import('../src/views/history.js');
  const { productView, productHref } = await import('../src/views/product.js');
  const { openProductForm } = await import('../src/ui/productform.js');
  const { unitFromInput } = await import('../src/lib/units.js');
  const { rowsToDrafts } = await import('../src/lib/csv.js');
  const item = { id: 'p1', name: 'Tea cup', sku: 'CUP-1', unit: 'each', quantity: 0, stock: {} };
  const savedImport = { id: 'import1', kind: 'import', name: '0 added, 256 updated', note: 'products.csv', at: Date.now() };
  store.products = [item];
  store.activity = [savedImport];

  const oldHash = location.hash;
  location.hash = productHref(item.id);
  const dashboard = dashboardView();
  const history = historyView();
  const product = productView();
  try {
    expect(dashboard.textContent).toContain(status);
    expect(dashboard.textContent).toContain(remaining);
    expect(product.querySelector('.badge').textContent).toBe(status);
    for (const view of [dashboard, history]) {
      expect(view.textContent).toContain(importSummary);
      expect(view.textContent).toContain('products.csv');
    }
    expect(savedImport.name).toBe('0 added, 256 updated');

    openProductForm(item);
    const form = document.querySelector('[role="dialog"]');
    const unitField = form.querySelector('input[list$="-units"]');
    expect(unitField.value).toBe(unit);
    expect(unitField.list.options[0].value).toBe(unit);
    expect(unitFromInput(unitField.value, item.unit)).toBe('each');
    expect(unitFromInput('件', '件')).toBe('件');
    expect(form.textContent).toContain(photoHint);
    expect(form.textContent).not.toContain('Puter drive');

    const parsed = rowsToDrafts([['Tea cup', 'invalid']], { name: 0, cost: 1 });
    expect(parsed.errors[0]?.message).toContain(invalidCost);
    expect(parsed.drafts[0].cost).toBeUndefined();
  } finally {
    for (const view of [dashboard, history, product]) view.destroy?.();
    location.hash = oldHash;
  }
});
