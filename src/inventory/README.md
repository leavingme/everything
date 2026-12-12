# Hengtai Inventory

Shared inventory for Hengtai employees with Feishu sign-in and server-side inventory and audit records.

## Features

- **Products**: name, SKU, barcode, category, unit of measure, pack size, purchase cost, selling price, photo, notes
- **Kits**: one product made of others, built ahead of time (components out, kit in, costed at what the parts cost) or sold as a kit (holds no stock; selling one takes its components out), with what it can make on screen and alerts and reorder seeing through to the parts
- **Variants**: one product kept in several sizes or colours, with a family holding the shared half, variants holding the SKU, barcode, stock and cost, collapsed to one row in the list and totalled as one line of money
- **A page per product** at `#/product/<id>`: stock by location with its own receive/remove/move, lots in FEFO order, cost, price and margin, what's on order, a movement chart, and the last few log entries. Bookmarkable and linked from every row, card, and report
- **Stock**: receive, remove, recount, and move between locations. Every change lands in the activity log, carrying what a receipt paid and what a sale took in
- **Units**: counted goods stay whole; measured ones (kg, L, m) take decimals, and packs are received by the case
- **Locations**: per-location stock levels and transfers, with what each place actually holds
- **Shelf codes**: an optional bin code per product per place, searchable on rows, dialogs, labels and the count sheet, which can be ordered by it so a count follows the room instead of the alphabet
- **Minimums**: what a place should hold, per product, and a replenish list that moves stock forward from wherever it sits, or says plainly when a shortfall is a purchase, not a move
- **Barcodes**: USB/Bluetooth scanners, the phone camera, or typing. Scan to adjust stock, one item after another
- **Take out**: a scan-through basket for a day's sales, a delivery, or a job's materials, with one reason, location and note for the lot, overridable per line, committed in one pass and undoable as one
- **Low-stock alerts**: per-product thresholds with a store-wide default, dashboard alerts, and a navigation badge
- **Demand**: units out per day from the log, days of cover on every row, a "Running out soon" filter, and suggested reorder points you accept (never applied on their own)
- **Reorder**: alerts grouped by supplier and ordered by urgency, with suggested quantities (twice the threshold, or a coverage horizon in days of demand), order sheets to copy/download/email, and receive-all
- **History**: the full activity log, filterable by product, type, and date, exportable as CSV, with older months archived
- **Counts kept**: every committed stocktake on record (scope, what was counted and skipped, units over and short, variance at cost), each openable as its own report, printable and exportable, with older ones rolled down to their totals
- **Reports**: stock value over time, top movers, real sales (revenue, cost of goods, gross profit, realized margin), dead stock, what counting found missing over time, value by category and location, and margins
- **Bulk actions**: multi-select to edit, re-assign, archive, export, or delete in one write
- **Archive**: retire products without losing their details, thresholds, SKU, or history
- **Suppliers**: contacts, order notes, per-supplier product/value stats, and a price list of what each one supplies
- **Multiple sources per product**: each supplier with their own order code, price, pack size, and lead time; one marked default, the cheapest shown (never chosen), and a reorder line switchable before the sheet is made. Order sheets print the supplier's own code, and receiving values the delivery at what was agreed
- **CSV import/export**: column auto-detection (including shelf codes, per-location stock and bins), SKU matching (update, add to stock, or skip), losslessly re-importable exports
- **Safety net**: undo on delete, full JSON backup/restore, and automatic snapshots before anything destructive
- **Design**: responsive app shell (sidebar on desktop, tab bar on mobile), light/dark/system theme, keyboard- and screen-reader-friendly
- **Storage**: inventory, photos, and employee audit records are stored in the shared SQLite database.

## Development

Use Node.js 24. Run `npm ci` and `npm run dev` to open the loopback-only preview at
`http://127.0.0.1:5174/`. Log in as fixture employees using
`/api/feishu/login?as=alice` or `/api/feishu/login?as=bob`; the `guest` fixture
is rejected. The fixture database resets on restart unless `INVENTORY_FIXTURE_DB`
names a local SQLite file.

Use **Refresh inventory** to fetch another employee's latest changes after saving
any open form. **History** shows the most recent audit entries. The database
retains the complete audit trail.

```sh
npm test
npm run build
```

`npm run build` outputs the shared application to `dist/`. Older commands ending
in `:shared` call the same application.

## Landing page, documentation, and guides

The home page signs employees in with Feishu. The existing help library serves
its documents without JavaScript or authentication:

- `/docs/`: 25 product walkthroughs, from setup and importing to stocktakes, printing,
  settings, troubleshooting, and a reference section covering the CSV columns, the
  activity log, and every keyboard and scanner behaviour
- `/guides/`: 15 concept guides with worked examples and practical checklists, covering
  stock fundamentals, the working day, planning, and record keeping

The library includes search, category navigation, breadcrumbs, page contents,
related articles, mobile navigation, and print styles. Settings also links to
both collections. Search and navigation disclosures are progressive enhancements;
the article text and links are present in the generated HTML.

### Editing content

- `src/views/shared-landing.html`: the Feishu sign-in page. The sign-in
  view enhances the same HTML that Vite inserts into the initial document.
- `src/styles/landing.css`: public-page styling scoped to `.landing`.
- `site/content.js`: article content, categories, section IDs, and related links.
- `site/render.js` and `site/plugin.js`: static document rendering and Vite routes.
- `site/client.js` and `site/styles.css`: library interactions and reading layout.
- `public/screenshots/`: existing sample-data captures from `store/source/ui/`.

### Hosting

Hengtai Inventory is hosted at `https://inventory.hengtai.shop`. Deploy the complete
`dist/` directory at the origin's root. The build emits an `index.html` for each
article and collection, plus `404.html`; configure the
static host to serve directory indexes and use that file for missing pages.
Do not rewrite all requests to the app's root document. App routes continue to
use `#/…`. The Vite development server also supports library routes, canonical
trailing-slash redirects, and missing-article responses.

The default build uses `https://inventory.hengtai.shop` for canonical links, absolute
social URLs, structured article metadata, and `sitemap.xml`:

```sh
npm run build
```

Set `SITE_URL` at build time to override the origin for another deployment.
Use `SITE_URL= npm run build` to omit canonical links, absolute social URLs,
structured metadata, and the sitemap. The static pages, search, and app work
normally. The service worker keeps visited public pages under their own URLs; an unavailable article
never falls back to showing the inventory workspace.

The public-site tests cover links, assets, metadata, search, mobile navigation,
sign-in retries, and offline page isolation alongside the existing inventory tests.

## Hengtai shared inventory

The shared build uses Feishu for employee sign-in and keeps inventory, employee grants,
and sessions in its own SQLite database. Build with `npm run build` and route
`/api/feishu/*` and `/api/shared-inventory/*` on the same HTTPS origin to
`npm run serve`. Set `INVENTORY_ORIGIN` to that origin with no trailing slash.
Configure `INVENTORY_SHARED_DB`, `INVENTORY_FEISHU_APP_ID`, `INVENTORY_FEISHU_TENANT`,
and `INVENTORY_FEISHU_APP_SECRET_FILE` (or inject `INVENTORY_FEISHU_APP_SECRET`).
The browser callback is `/api/feishu/callback`. The Feishu redirect allowlist also
needs the exact workbench page URL that calls the H5 SDK. Callback query strings
and credentials should stay out of proxy logs.

On first sign-in, the server verifies the Feishu tenant and creates an inventory
employee binding with a stable audit identity. Existing bindings retain their
audit identities, and disabled employees remain blocked.

Use a separate database for staging.

On mobile, the Feishu workbench uses the native scanner for product barcodes and
QR codes. Add the deployed inventory hostname under **安全设置 → H5 可信域名**
for the Feishu app. The signed scanner configuration is issued by
`POST /api/feishu/scan-config` to authenticated inventory employees on that origin.
On iOS and Android, open the workbench app and scan a product barcode, cancel and
retry, then scan consecutive items in stocktake. Manual entry and keyboard-mode
scanners are available in the scan dialog.

### Production releases from GitHub Actions

Every branch containing `.github/workflows/deploy-inventory.yml` can publish to
the same production site on push. GitHub Actions queues these releases, and
jp-node fetches the pushed commit from the branch in this repository. If a later
push has already replaced that branch head, the job skips the superseded commit.
Existing branches without the workflow need to merge or cherry-pick it.

The `inventory-production` GitHub environment makes the deployment key available
to branch workflows. The dedicated jp-node SSH account accepts a commit and
branch and can only start the Inventory release service. The service tests
and builds with Node.js 24, checks startup against a disposable database,
then checks production and restores the previous Caddy routes if the public
checks fail.

After updating the release scripts, install the reviewed copies on jp-node:

```sh
sudo install -D -m 0755 deploy/release-inventory.sh /usr/local/libexec/hengtai-inventory/release-inventory.sh
sudo install -D -m 0755 deploy/trigger-release.sh /usr/local/libexec/hengtai-inventory/trigger-release.sh
sudo install -m 0644 deploy/hengtai-inventory-release.service /etc/systemd/system/
sudo systemctl daemon-reload
```

Use GitHub Actions for triggers and `journalctl -u hengtai-inventory-release.service`
for release details. Build logs and Caddy snapshots live under
`~/hengtai-inventory-releases/<commit>`. Before a manual rollback, pause the
workflow and wait for any release in progress. Start the previous container,
restore the saved Caddyfile contents in place, then reload Caddy.

### Migrate existing employee access

Before switching deployments, back up the inventory database and take an employee
snapshot from the old Puter install using a read-only account. The export keeps
each actor UUID, so existing audit history and operation IDs continue to resolve.
Use a restricted temporary file for review before importing to the target database.

```sh
umask 077
node server/export-puter-employees.js > employee-bindings.json
node server/import-feishu-employees.js < employee-bindings.json
```

The export uses `PUTER_DATABASE_URL`, `PUTER_INVENTORY_APP_UID`, and
`INVENTORY_FEISHU_TENANT`. Only the export process connects to Puter.
The import uses the target `INVENTORY_SHARED_DB` and the expected
`INVENTORY_FEISHU_TENANT`. Its manifest is
`{"tenant":"...","employees":[{"openId":"ou_...","actorId":"...","enabled":true}]}`.
Import rejects conflicting actor IDs. Set `enabled` to `false` on a stored binding
to revoke its inventory sessions. New employees need a confirmed Feishu open ID
for this app and a unique inventory actor ID before the administrator imports them.

## License

This repository, including all its contents, sub-projects, modules, and components, is licensed under [MIT](../../LICENSE) unless explicitly stated otherwise. Third-party libraries included in this repository may be subject to their own licenses.
