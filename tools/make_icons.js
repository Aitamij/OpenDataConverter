'use strict';
/**
 * Растровые значки из build/icon/icon.svg: PNG разных размеров и icon.ico для Windows.
 * Запуск: node tools/make_icons.js (нужен Chromium из Playwright; готовые файлы хранятся в репозитории).
 */
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'build', 'icon');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const ICO_SIZES = [16, 24, 32, 48, 64, 256];

async function main() {
  const { chromium } = require('playwright');
  const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  const png = {};
  for (const size of SIZES) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    png[size] = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    fs.writeFileSync(path.join(dir, `icon-${size}.png`), png[size]);
    await page.close();
  }
  await browser.close();

  // ICO: заголовок, каталог и изображения PNG (поддерживается Windows Vista и новее).
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(ICO_SIZES.length, 4);
  const entries = [];
  let offset = 6 + 16 * ICO_SIZES.length;
  for (const size of ICO_SIZES) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size === 256 ? 0 : size, 0);
    e.writeUInt8(size === 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png[size].length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png[size].length;
    entries.push(e);
  }
  fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([header, ...entries, ...ICO_SIZES.map((s) => png[s])]));
  console.log('Значки записаны в', dir);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
