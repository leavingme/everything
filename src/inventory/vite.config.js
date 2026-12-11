import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { publicContentPlugin } from './site/plugin.js';
import { SITE_URL } from './site/content.js';
import { escapeHTML } from './site/render.js';
import { sharedInventoryFixtures } from './server/vite-fixtures.js';

const landing = readFileSync(new URL('./src/views/shared-landing.html', import.meta.url), 'utf8');

export default defineConfig({
  appType: 'mpa',
  // Legacy persistence tests exercise the original journal fixtures. All
  // browser builds and development servers run the single shared application.
  define: process.env.VITEST ? {} : { __INVENTORY_SHARED__: 'true' },
  plugins: [sharedInventoryFixtures(), {
    name: 'inventory-landing',
    transformIndexHtml(html) {
      return html.replace('<!-- public-metadata -->', () => SITE_URL
        ? `<link rel="canonical" href="${escapeHTML(SITE_URL)}/" /><meta property="og:url" content="${escapeHTML(SITE_URL)}/" /><meta property="og:image" content="${escapeHTML(SITE_URL)}/icon-512.png" /><meta name="twitter:image" content="${escapeHTML(SITE_URL)}/icon-512.png" />`
        : '').replace('<!-- public-landing -->', () => `<div id="landing-top" class="landing">${landing}</div>`);
    },
  }, publicContentPlugin()],
  base: './',
  build: {
    target: 'es2022',
    cssTarget: 'safari15',
  },
  server: {
    port: 5174,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
});
