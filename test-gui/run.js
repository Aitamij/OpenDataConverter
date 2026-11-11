'use strict';
/**
 * Сквозная проверка графического интерфейса (Playwright + Electron).
 *
 *   node test-gui/run.js                      — приложение из исходников (npm start)
 *   node test-gui/run.js --exe ПУТЬ           — собранное приложение (исполняемый файл)
 *   node test-gui/run.js --shots КАТАЛОГ      — сохранить снимки окна
 *   node test-gui/run.js --scale 1.5          — масштаб интерфейса 150 %
 *   node test-gui/run.js --kits КАТАЛОГ       — сохранить паспорт, набор и структуру (CSV, XML, JSON)
 *                                               для побайтной сверки результатов разных сборок
 *
 * Стандартные диалоги выбора файлов подменяются, остальное выполняется как у пользователя:
 * нажатия кнопок, клавиатура, проверка 2 и проверка 3 раздела 10 ТЗ, отмена, конфликт имён.
 * В среде без графического сеанса запускать через xvfb-run.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const SAMPLES = path.join(ROOT, 'test', 'fixtures', 'samples');
const CASES = path.join(ROOT, 'test', 'fixtures', 'cases');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

async function main() {
  const exe = arg('--exe');
  const shots = arg('--shots');
  const scale = arg('--scale');
  const kitsDir = arg('--kits');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'odc-gui-profile-'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odc-gui-out-'));
  const extra = ['--user-data-dir=' + userData].concat(scale ? ['--force-device-scale-factor=' + scale] : []);
  const needNoSandbox = typeof process.getuid === 'function' && process.getuid() === 0;
  const launch = exe
    ? { executablePath: exe, args: extra }
    : { executablePath: require('electron'), args: [ROOT].concat(needNoSandbox ? ['--no-sandbox'] : [], extra) };
  const app = await electron.launch(Object.assign({ env: Object.assign({}, process.env, { LANG: 'ru_RU.UTF-8' }) }, launch));
  const page = await app.firstWindow();
  await page.waitForSelector('#btn-check');
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: path.join(shots, name + '.png') });
  };
  const step = (text) => console.log('• ' + text);

  /** Подмена стандартных диалогов: очередь ответов для выбора файла и папки. */
  const setDialog = (files) =>
    app.evaluate(({ dialog }, list) => {
      const queue = list.slice();
      dialog.showOpenDialog = async () => (queue.length ? { canceled: false, filePaths: [queue.shift()] } : { canceled: true, filePaths: [] });
    }, files);
  const setSaveDialog = (file) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
    }, file);
  const setMessageBox = (index) =>
    app.evaluate(({ dialog }, i) => {
      dialog.showMessageBox = async () => ({ response: i });
    }, index);

  const status = () => page.textContent('#result-status');
  const waitIdle = () => page.waitForSelector('#progress', { state: 'hidden' });

  // ── Начальное состояние ───────────────────────────────────────────────
  step('начальное состояние: проверка недоступна до выбора обеих книг');
  assert.equal(await page.isDisabled('#btn-check'), true);
  assert.equal(await page.isDisabled('#btn-export'), true);
  assert.equal(await page.inputValue('#format'), 'csv');
  assert.match(await page.textContent('#format-hint'), /dataset\.csv.*structure\.csv/);
  await shot('01-start');

  // ── Проверка 2: приложенные книги без изменений ──────────────────────
  step('проверка 2: книги без изменений показывают ячейки и причины');
  await setDialog([path.join(SAMPLES, 'Паспорт.xlsx'), path.join(SAMPLES, 'Таблица.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForSelector('#passport-info .file-name');
  await page.waitForFunction(() => /лист «Паспорт»/.test(document.getElementById('passport-info').textContent));
  assert.equal(await page.isDisabled('#btn-check'), true, 'одной книги недостаточно');
  await page.click('#btn-dataset');
  await page.waitForFunction(() => /лист «Таблица»/.test(document.getElementById('dataset-info').textContent));
  assert.equal(await page.getAttribute('#passport-info', 'title'), path.join(SAMPLES, 'Паспорт.xlsx'), 'полный путь в подсказке');
  assert.equal(await page.isDisabled('#btn-check'), false);
  await page.click('#btn-check');
  await page.waitForSelector('.status-error');
  await waitIdle();
  assert.match(await status(), /Ошибка: найдено ошибок — 4/);
  assert.equal(await page.isDisabled('#btn-export'), true, '«Сформировать комплект» недоступна при ошибках');
  const cells = await page.$$eval('#result-diagnostics .diag-cell', (els) => els.map((e) => e.textContent));
  for (const c of ['N2', 'P2', 'Q2']) assert.ok(cells.includes(c), 'ячейка ' + c);
  assert.equal(await page.textContent('#c-records'), '5');
  assert.equal(await page.textContent('#c-fields'), '12');
  await shot('02-errors');

  step('копирование адреса ячейки и сохранение отчёта при ошибках');
  await page.click('#result-diagnostics .diag .btn-small');
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'N2');
  const reportFile = path.join(outDir, 'отчёт об ошибках.txt');
  await setSaveDialog(reportFile);
  await page.click('#btn-save-report');
  await page.waitForFunction(() => /Отчёт сохранён/.test(document.getElementById('toast').textContent));
  assert.equal(await page.isVisible('#toast'), true, 'сообщение о сохранении показано');
  await shot('02a-report-saved');
  const report = fs.readFileSync(reportFile, 'utf8');
  assert.match(report, /^Отчёт о проверке — Конвертер открытых данных/);
  assert.match(report, /Ошибка E211 — Паспорт\.xlsx, лист «Паспорт», ячейка N2/);
  assert.deepEqual(fs.readdirSync(outDir), ['отчёт об ошибках.txt'], 'комплект при ошибках не формируется');

  step('«Подробнее»: вкладки Паспорт, Данные, Структура, Проверка');
  await page.click('#btn-details');
  await page.waitForSelector('#dlg-details[open]');
  assert.equal(await page.getAttribute('#tab-check', 'aria-selected'), 'true', 'при ошибках открывается вкладка «Проверка»');
  await shot('03-details-check');
  await page.click('#tab-passport');
  assert.equal(await page.evaluate(() => document.querySelector('#panel-passport table').tBodies[0].rows.length), 18, 'все 18 полей паспорта');
  await page.click('#tab-data');
  assert.match(await page.textContent('#panel-data .note'), /Показаны все записи набора: 5/);
  assert.equal(await page.$$eval('#panel-data tbody tr', (r) => r.length), 5);
  await shot('04-details-data');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getAttribute('#tab-structure', 'aria-selected'), 'true', 'переключение вкладок с клавиатуры');
  assert.equal(await page.$$eval('#panel-structure tbody tr', (r) => r.length), 12);
  await shot('05-details-structure');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#dlg-details', { state: 'hidden' });

  step('смена формата сбрасывает предыдущую проверку');
  await page.selectOption('#format', 'xml');
  assert.match(await status(), /Проверка не выполнялась/);
  assert.match(await page.textContent('#format-hint'), /dataset\.xml.*structure\.xsd/);
  await page.selectOption('#format', 'csv');

  step('сценарий HTML-парсера: дополнительно выявлены 5 записей при минимуме 10');
  await page.click('#btn-params');
  await page.waitForSelector('#dlg-params[open]');
  assert.equal(await page.isVisible('#p-data-name'), true);
  assert.equal(await page.isVisible('#p-base-url'), false, 'показаны только применимые параметры');
  await page.check('input[name="scenario"][value="parser"]');
  assert.equal(await page.isVisible('#p-base-url'), true);
  assert.equal(await page.isVisible('#p-data-name'), false);
  await shot('06-params-parser');
  await page.click('#params-apply');
  await page.click('#btn-check');
  await page.waitForSelector('.status-error');
  await waitIdle();
  assert.match(await page.textContent('#result-diagnostics'), /записей 5, требуется не менее 10/);

  // ── Проверка 3: копии примеров для ручной загрузки ───────────────────
  step('проверка 3: ручная загрузка, имена szn_dataset.csv и szn_structure.csv');
  await page.click('#btn-params');
  await page.check('input[name="scenario"][value="manual"]');
  await page.fill('#p-data-name', 'szn_dataset.csv');
  await page.fill('#p-structure-name', 'szn_structure.csv');
  await shot('07-params-manual');
  await page.click('#params-apply');
  await setDialog([path.join(SAMPLES, 'Паспорт-ручной.ods')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-ручной\.ods/.test(document.getElementById('passport-info').textContent) && /лист «Паспорт»/.test(document.getElementById('passport-info').textContent));
  assert.match(await status(), /Проверка не выполнялась/, 'смена файла сбрасывает проверку');
  await page.click('#btn-check');
  await page.waitForSelector('.status-ok');
  await waitIdle();
  assert.match(await status(), /Ошибок нет/);
  assert.match(await page.textContent('#result-files'), /szn_dataset\.csv/);
  assert.equal(await page.isDisabled('#btn-export'), true, 'для выгрузки нужна папка результата');
  assert.match(await page.textContent('#actions-hint'), /выберите папку результата/);
  await setDialog([outDir]);
  await page.click('#btn-out');
  await page.waitForFunction((d) => document.getElementById('out-dir').value === d, outDir);
  assert.match(await page.textContent('#out-hint'), /Будет создан каталог «7701234567-szn»/);
  assert.match(await status(), /Ошибок нет/, 'выбор папки не сбрасывает проверку');
  await shot('08-ready');
  await page.click('#btn-export');
  await page.waitForFunction(() => /Комплект сформирован/.test(document.getElementById('result-status').textContent));
  const kit = path.join(outDir, '7701234567-szn');
  assert.deepEqual(fs.readdirSync(kit).sort(), ['meta.csv', 'szn_dataset.csv', 'szn_structure.csv', 'validation-report.txt']);
  assert.equal(await page.isVisible('#btn-open-folder'), true);
  await shot('09-exported');
  const first = Object.fromEntries(fs.readdirSync(kit).map((n) => [n, fs.readFileSync(path.join(kit, n))]));

  step('«Открыть папку» запускает штатный файловый менеджер');
  await app.evaluate(({ shell }) => {
    shell.openPath = async (p) => {
      global.__opened = p;
      return '';
    };
  });
  await page.click('#btn-open-folder');
  await page.waitForTimeout(200);
  assert.equal(await app.evaluate(() => global.__opened), kit);

  step('повторная выгрузка: конфликт имён, явная замена прежнего комплекта');
  await page.click('#btn-check');
  await page.waitForSelector('.status-ok');
  await waitIdle();
  await setMessageBox(2); // «Отмена»
  await page.click('#btn-export');
  await page.waitForFunction(() => /уже есть каталог с таким именем/.test(document.getElementById('result-status').textContent));
  fs.writeFileSync(path.join(kit, 'посторонний.txt'), 'сохранить');
  await setMessageBox(0); // «Заменить прежний комплект»
  await page.click('#btn-export');
  await page.waitForFunction(() => /Комплект сформирован/.test(document.getElementById('result-status').textContent));
  for (const name of ['meta.csv', 'szn_dataset.csv', 'szn_structure.csv']) {
    assert.ok(fs.readFileSync(path.join(kit, name)).equals(first[name]), `${name} совпадает побайтно при повторной выгрузке`);
  }
  assert.equal(fs.readFileSync(path.join(kit, 'посторонний.txt'), 'utf8'), 'сохранить');
  assert.deepEqual(fs.readdirSync(outDir).sort(), ['7701234567-szn', 'отчёт об ошибках.txt'], 'временных каталогов не осталось');

  step('изменение источника после проверки требует повторной проверки');
  const copy = path.join(outDir, 'Паспорт-копия.xlsx');
  fs.copyFileSync(path.join(SAMPLES, 'Паспорт-ручной.xlsx'), copy);
  await setDialog([copy]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-копия\.xlsx/.test(document.getElementById('passport-info').textContent) && /лист/.test(document.getElementById('passport-info').textContent));
  await page.click('#btn-check');
  await page.waitForSelector('.status-ok');
  await waitIdle();
  fs.copyFileSync(path.join(SAMPLES, 'Паспорт.xlsx'), copy);
  await page.click('#btn-export');
  await page.waitForFunction(() => /изменились источники/.test(document.getElementById('result-status').textContent));
  assert.equal(await page.isDisabled('#btn-export'), true);
  fs.rmSync(copy);

  step('книга с несколькими подходящими листами: список листов и выбор');
  await setDialog([path.join(CASES, 'two_sheets.xlsx')]);
  await page.click('#btn-dataset');
  await page.waitForSelector('#dataset-sheet-row:not([hidden])');
  assert.deepEqual(await page.$$eval('#dataset-sheet option', (o) => o.map((e) => e.value)), ['', 'Таблица', 'Архив'], 'скрытый лист не предлагается');
  assert.equal(await page.isDisabled('#btn-check'), true, 'проверка недоступна, пока лист не выбран');
  await shot('10-sheets');
  await page.selectOption('#dataset-sheet', 'Таблица');
  assert.equal(await page.isDisabled('#btn-check'), false);

  step('книга с паролем: причина показана рядом с файлом');
  await setDialog([path.join(CASES, 'password.ods')]);
  await page.click('#btn-dataset');
  await page.waitForSelector('#dataset-info .file-error');
  assert.match(await page.textContent('#dataset-info'), /Ошибка:.*зашифрована/);
  assert.equal(await page.isDisabled('#btn-check'), true);

  step('отмена выгрузки не оставляет частичного комплекта');
  await setDialog([path.join(SAMPLES, 'Паспорт-ручной.xlsx'), path.join(SAMPLES, 'Таблица.xls')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-ручной\.xlsx — лист/.test(document.getElementById('passport-info').textContent));
  await page.click('#btn-dataset');
  await page.waitForFunction(() => /Таблица\.xls — лист/.test(document.getElementById('dataset-info').textContent));
  const cancelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odc-gui-cancel-'));
  await page.fill('#out-dir', cancelDir);
  await page.click('#btn-check');
  await page.waitForSelector('.status-ok');
  await waitIdle();
  await page.evaluate(() => {
    document.getElementById('btn-export').click();
    return window.odc.cancel();
  });
  await waitIdle();
  const afterCancel = await status();
  if (/отменена/.test(afterCancel)) {
    assert.deepEqual(fs.readdirSync(cancelDir), [], 'после отмены нет ни комплекта, ни временных файлов');
    assert.equal(await page.isDisabled('#btn-export'), false, 'операцию можно повторить');
  } else {
    assert.match(afterCancel, /Комплект сформирован/);
    assert.deepEqual(fs.readdirSync(cancelDir), ['7701234567-szn']);
  }
  console.log('  исход: ' + (/отменена/.test(afterCancel) ? 'операция отменена' : 'запись успела завершиться до отмены'));

  // ── Проверка 5: экспорт в XML и JSON ─────────────────────────────────
  step('проверка 5: XML и JSON формируются и проходят проверку по XSD и JSON Schema');
  const { patchBook } = require('../test/helpers');
  await page.click('#btn-params');
  await page.fill('#p-data-name', '');
  await page.fill('#p-structure-name', '');
  await page.click('#params-apply');
  const formatKits = {};
  for (const fmt of ['xml', 'json']) {
    const name = `Паспорт-${fmt}.xlsx`;
    const passportFmt = patchBook(path.join(SAMPLES, 'Паспорт-ручной.xlsx'), path.join(outDir, name), { I2: fmt.toUpperCase() });
    await setDialog([passportFmt]);
    await page.click('#btn-passport');
    await page.waitForFunction((n) => document.getElementById('passport-info').textContent.includes(n + ' — лист'), name);
    await page.selectOption('#format', fmt);
    const fmtDir = path.join(outDir, fmt);
    fs.mkdirSync(fmtDir);
    await page.fill('#out-dir', fmtDir);
    await page.click('#btn-check');
    await page.waitForSelector('.status-ok');
    await waitIdle();
    assert.equal(await page.textContent('#c-records'), '5');
    assert.equal(await page.textContent('#c-fields'), '12');
    await page.click('#btn-export');
    await page.waitForFunction(() => /Комплект сформирован/.test(document.getElementById('result-status').textContent));
    formatKits[fmt] = path.join(fmtDir, '7701234567-szn');
    const expected = fmt === 'xml' ? ['dataset.xml', 'meta.csv', 'structure.xsd', 'validation-report.txt'] : ['dataset.json', 'meta.csv', 'structure.json', 'validation-report.txt'];
    assert.deepEqual(fs.readdirSync(formatKits[fmt]).sort(), expected);
  }
  assert.match(fs.readFileSync(path.join(formatKits.xml, 'dataset.xml'), 'utf8'), /<f007>0100000100000<\/f007>/, 'код КЛАДР сохранён полностью');
  assert.equal(JSON.parse(fs.readFileSync(path.join(formatKits.json, 'dataset.json'), 'utf8')).length, 5);
  await page.selectOption('#format', 'csv');
  await setDialog([path.join(SAMPLES, 'Паспорт-ручной.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-ручной\.xlsx — лист/.test(document.getElementById('passport-info').textContent));
  await page.fill('#out-dir', cancelDir);

  // Файлы комплектов сохраняются для сверки результатов разных сборок.
  if (kitsDir) {
    for (const [fmt, dir] of [['csv', kit], ['xml', formatKits.xml], ['json', formatKits.json]]) {
      fs.mkdirSync(path.join(kitsDir, fmt), { recursive: true });
      for (const n of fs.readdirSync(dir)) {
        if (n !== 'validation-report.txt' && n !== 'посторонний.txt') fs.copyFileSync(path.join(dir, n), path.join(kitsDir, fmt, n));
      }
    }
  }

  step('основной сценарий с клавиатуры: Tab и Enter, видимый фокус');
  await page.focus('#btn-passport');
  const order = [];
  for (let i = 0; i < 9; i++) {
    order.push(await page.evaluate(() => document.activeElement.id));
    await page.keyboard.press('Tab');
  }
  assert.deepEqual(order.slice(0, 5), ['btn-passport', 'btn-dataset', 'format', 'out-dir', 'btn-out'], 'порядок обхода соответствует порядку работы');
  assert.ok(order.includes('btn-params'));
  await page.focus('#btn-check');
  const outline = await page.evaluate(() => {
    const b = document.getElementById('btn-check');
    return b.matches(':focus-visible') ? getComputedStyle(b).outlineStyle + ' ' + getComputedStyle(b).outlineWidth : 'нет';
  });
  await page.keyboard.press('Enter');
  await page.waitForSelector('.status-ok');
  await waitIdle();
  console.log('  контур фокуса: ' + outline);

  step('настройки формата сохраняются в каталоге настроек пользователя');
  await page.selectOption('#format', 'json');
  await page.waitForTimeout(300);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  assert.equal(saved.format, 'json');
  assert.ok(!JSON.stringify(saved).includes('Паспорт'), 'пути источников в настройках не сохраняются');

  step('окно изменяет размер: действия остаются доступны, содержимое прокручивается');
  const win = await app.browserWindow(page);
  await win.evaluate((w) => w.setSize(620, 440));
  await page.waitForTimeout(400);
  const layout = await page.evaluate(() => {
    const c = document.getElementById('content');
    const b = document.getElementById('btn-export').getBoundingClientRect();
    return { scrollable: c.scrollHeight > c.clientHeight, exportVisible: b.bottom <= window.innerHeight && b.top >= 0 && b.right <= window.innerWidth, vw: window.innerWidth, vh: window.innerHeight, hOverflow: document.documentElement.scrollWidth > window.innerWidth };
  });
  assert.equal(layout.scrollable, true);
  assert.equal(layout.exportVisible, true, JSON.stringify(layout));
  assert.equal(layout.hOverflow, false);
  await shot('11-small-window');

  await app.close();
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.rmSync(cancelDir, { recursive: true, force: true });
  console.log('GUI: все проверки пройдены');
}

main().catch((e) => {
  console.error('GUI: ОШИБКА\n' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
