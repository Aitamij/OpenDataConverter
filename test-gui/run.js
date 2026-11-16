'use strict';
/**
 * Сквозная проверка графического интерфейса (Playwright + Electron).
 *
 *   node test-gui/run.js                      — приложение из исходников (npm start)
 *   node test-gui/run.js --exe ПУТЬ           — собранное приложение (исполняемый файл)
 *   node test-gui/run.js --shots КАТАЛОГ      — сохранить снимки окна
 *   node test-gui/run.js --headless           — без графического сеанса Linux
 *   node test-gui/run.js --scale 1.5          — масштаб интерфейса 150 %
 *   node test-gui/run.js --kits КАТАЛОГ       — сохранить паспорт, набор и структуру (CSV, XML, JSON)
 *                                               для побайтной сверки результатов разных сборок
 *
 * Стандартные диалоги выбора файлов подменяются, остальное выполняется как у пользователя:
 * нажатия кнопок, клавиатура, проверка 2 и проверка 3 раздела 10 ТЗ, отмена, повторная выгрузка.
 * В Linux без графического сеанса использовать --headless или xvfb-run.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');
const { patchBook } = require('../test/helpers');

const ROOT = path.join(__dirname, '..');
const SAMPLES = path.join(ROOT, 'test', 'fixtures', 'samples');
const CASES = path.join(ROOT, 'test', 'fixtures', 'cases');
const DATA_LABEL = '20240315T1247';
const STRUCTURE_LABEL = '20230110T0000';
const DATA_CSV = 'szn_dataset-20240315T1247-szn_structure-20230110T0000.csv';
const STRUCTURE_CSV = 'szn_structure-20230110T0000.csv';
const KIT_NAME = /^7701234567-szn-\d{8}T\d{6}(?:-\d+)?$/;

function kitDirs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && KIT_NAME.test(entry.name))
    .map(entry => path.join(dir, entry.name));
}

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
  const extra = ['--user-data-dir=' + userData];
  if (process.argv.includes('--headless')) extra.push('--ozone-platform=headless');
  if (scale) extra.push('--force-device-scale-factor=' + scale);
  const needNoSandbox = typeof process.getuid === 'function' && process.getuid() === 0;
  const launch = exe
    ? { executablePath: exe, args: extra }
    : { executablePath: require('electron'), args: [ROOT].concat(needNoSandbox ? ['--no-sandbox'] : [], extra) };
  const app = await electron.launch(Object.assign({ env: Object.assign({}, process.env, { LANG: 'ru_RU.UTF-8', ODC_NO_NTP: '1' }) }, launch));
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
  const status = () => page.textContent('#result-status');
  const waitIdle = () => page.waitForSelector('#progress', { state: 'hidden' });
  const waitReady = () => page.waitForFunction(() => /Ошибок нет/.test(document.getElementById('result-status').textContent));
  const waitExportAvailable = () => page.waitForFunction(() => !document.getElementById('btn-export').disabled);

  // ── Начальное состояние ───────────────────────────────────────────────
  step('начальное состояние: набор данных — шаг 1, паспорт — шаг 2, формат недоступен без паспорта');
  assert.equal(await page.isDisabled('#btn-check'), true);
  assert.equal(await page.isDisabled('#btn-export'), true);
  assert.equal(await page.inputValue('#format'), 'csv');
  assert.deepEqual(
    await page.$$eval('main .step', (steps) => steps.slice(0, 3).map((x) => x.querySelector('.step-num').textContent + ' ' + x.querySelector('h2').textContent)),
    ['1 Набор данных', '2 Паспорт', '3 Формат набора']
  );
  assert.equal(await page.isDisabled('#format'), true, 'формат выбирается только с паспортом');
  assert.match(await page.textContent('#format-hint'), /Доступен после выбора паспорта.*не задан ни один/);
  assert.equal(await page.isVisible('#passport-hint'), true);
  assert.equal(await page.isVisible('#btn-passport-clear'), false);
  await shot('01-start');

  // ── Проверка 2: приложенные книги без изменений ──────────────────────
  step('проверка 2: книги без изменений показывают ячейки и причины');
  await setDialog([path.join(SAMPLES, 'Паспорт.xlsx'), path.join(SAMPLES, 'Таблица.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForSelector('#passport-info .file-name');
  await page.waitForFunction(() => /лист «Паспорт»/.test(document.getElementById('passport-info').textContent));
  assert.equal(await page.isDisabled('#btn-check'), true, 'одного паспорта недостаточно');
  assert.equal(await page.isDisabled('#format'), false, 'с паспортом формат доступен');
  assert.match(await page.textContent('#format-hint'), /Шаблон формата CSV не задан/);
  assert.equal(await page.isVisible('#btn-passport-clear'), true);
  assert.equal(await page.isVisible('#passport-note'), true);
  assert.match(await page.textContent('#passport-note'), /H2.*актуальную версию/);
  await page.click('#btn-dataset');
  await page.waitForFunction(() => /лист «Таблица»/.test(document.getElementById('dataset-info').textContent));
  assert.equal(await page.getAttribute('#passport-info', 'title'), path.join(SAMPLES, 'Паспорт.xlsx'), 'полный путь в подсказке');
  assert.equal(await page.isDisabled('#btn-check'), true, 'для проверки требуется шаблон');

  step('редактор: добавление и удаление столбца, отмена, импорт трёх шаблонов и сохранение в ODS');
  await page.click('#btn-template');
  await page.waitForSelector('#dlg-template[open]');
  const columns = page.locator('#tpl-grid [data-remove]');
  const originalCount = await columns.count();
  await page.click('#tpl-add');
  assert.equal(await columns.count(), originalCount + 1);
  await columns.last().click();
  assert.equal(await columns.count(), originalCount);
  await page.fill('#tpl-cell-0-0', 'Черновик');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tpl-cell-1-0');
  await page.click('#tpl-cancel');
  assert.equal(await page.isDisabled('#btn-check'), true);

  await page.click('#btn-template');
  assert.equal(await page.inputValue('#tpl-cell-0-0'), '');
  await setDialog([path.join(SAMPLES, 'Шаблоны.xlsx')]);
  await page.click('#tpl-load');
  await page.waitForFunction(() => /Загружено из книги/.test(document.getElementById('tpl-status').textContent));
  for (const format of ['csv', 'json', 'xml']) {
    await page.click('#tpl-tab-' + format);
    assert.equal(await columns.count(), 12);
    assert.equal(await page.locator('#tpl-grid tbody tr').count(), format === 'csv' ? 2 : 3);
  }
  await page.click('#tpl-tab-csv');
  const templateFile = path.join(userData, 'Шаблоны из редактора.ods');
  await setSaveDialog(templateFile);
  await page.click('#tpl-save');
  await page.waitForFunction(() => /Шаблон сохранён/.test(document.getElementById('tpl-status').textContent));
  const templateResult = require('../src/core').readTemplateBook(templateFile);
  assert.equal(templateResult.ok, true, templateResult.error?.message);
  assert.deepEqual(templateResult.loaded, ['csv', 'json', 'xml']);
  await shot('14-template-editor');
  await page.click('#tpl-apply');
  assert.equal(await page.isDisabled('#btn-check'), false);
  await page.click('#btn-check');
  await page.waitForSelector('.status-error');
  await waitIdle();
  assert.match(await status(), /Ошибка: найдено ошибок — [1-9]/);
  assert.equal(await page.isDisabled('#btn-export'), true, '«Сформировать комплект» недоступна при ошибках');
  const cells = await page.$$eval('#result-diagnostics .diag-cell', (els) => els.map((e) => e.textContent));
  for (const c of ['N2', 'P2']) assert.ok(cells.includes(c), 'ячейка ' + c);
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
  assert.match(await page.textContent('#format-hint'), /data-<D>-structure-<S>\.xml.*structure-<S>\.xsd/);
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

  step('версионная ссылка в паспорте показывает метки D и S в предупреждении');
  await setDialog([path.join(SAMPLES, 'Паспорт-парсер.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-парсер\.xlsx — лист/.test(document.getElementById('passport-info').textContent));
  await page.click('#btn-check');
  await page.waitForFunction(() => /Метки версий взяты.*D = 20240315T0000, S = 20230110T0000/.test(document.getElementById('passport-note').textContent));
  await waitIdle();

  // ── Проверка 3: копии примеров для ручной загрузки ───────────────────
  step('проверка 3: ручная загрузка, свои основы и метки версионных имён');
  await page.click('#btn-params');
  await page.check('input[name="scenario"][value="manual"]');
  await page.fill('#p-data-name', 'szn_dataset');
  await page.fill('#p-data-label', DATA_LABEL);
  await page.fill('#p-structure-label', STRUCTURE_LABEL);
  await page.fill('#p-structure-name', 'szn_structure');
  await shot('07-params-manual');
  await page.click('#params-apply');
  const openDataUrl = 'https://example.ru/opendata/szn';
  const makeChoicePassport = (name, P2) => patchBook(path.join(SAMPLES, 'Паспорт-ручной.xlsx'),
    path.join(userData, name + '.xlsx'), { H2: openDataUrl, P2, Q2: null });
  async function checkLinkPassport(name, P2) {
    await setDialog([makeChoicePassport(name, P2)]);
    await page.click('#btn-passport');
    await page.waitForFunction((file) => document.getElementById('passport-info').textContent.includes(file + '.xlsx — лист'), name);
    await page.click('#btn-check');
  }

  step('неоднозначная H: файл, предупреждения и сохранение выбора до смены паспорта');
  await checkLinkPassport('Адрес-файл', null);
  await page.waitForSelector('#dlg-link[open]');
  assert.match(await page.textContent('#dlg-link-text'), /H2.*opendata\/szn/);
  await page.click('#link-as-file');
  await page.waitForSelector('#dlg-link', { state: 'hidden' });
  await waitReady();
  const diag = await page.textContent('#result-diagnostics');
  for (const code of ['W432', 'W433', 'W434']) assert.ok(diag.includes(code), code);
  await page.click('#btn-check');
  await waitReady();
  assert.equal(await page.isVisible('#dlg-link'), false);
  assert.match(await page.textContent('#result-diagnostics'), /W432/);

  step('неоднозначная H: каталог, а при заполненной P2 диалог пропускается');
  await checkLinkPassport('Адрес-каталог', null);
  await page.waitForSelector('#dlg-link[open]');
  await page.click('#link-as-dir');
  await page.waitForSelector('#dlg-link', { state: 'hidden' });
  await page.waitForFunction(() => {
    const text = document.getElementById('result-status').textContent;
    return /Ошибок нет/.test(text) && !document.getElementById('result-diagnostics').textContent.includes('W432');
  });
  for (const code of ['W433', 'W434']) assert.ok(!(await page.textContent('#result-diagnostics')).includes(code), code);
  await checkLinkPassport('Адрес-из-P2', openDataUrl + '/all/');
  await waitReady();
  assert.equal(await page.isVisible('#dlg-link'), false);
  await page.click('#btn-details');
  await page.click('#tab-passport');
  assert.ok((await page.textContent('#panel-passport')).includes(openDataUrl + '/all/' + DATA_CSV));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#dlg-details', { state: 'hidden' });

  await setDialog([path.join(SAMPLES, 'Паспорт-ручной.ods')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-ручной\.ods/.test(document.getElementById('passport-info').textContent) && /лист «Паспорт»/.test(document.getElementById('passport-info').textContent));
  assert.match(await status(), /Проверка не выполнялась/, 'смена файла сбрасывает проверку');
  await page.click('#btn-check');
  await waitReady();
  await waitIdle();
  assert.match(await status(), /Ошибок нет/);
  assert.ok((await page.textContent('#result-files')).includes(DATA_CSV));
  assert.equal(await page.isDisabled('#btn-export'), true, 'для выгрузки нужна папка результата');
  assert.match(await page.textContent('#actions-hint'), /выберите папку результата/);
  await setDialog([outDir]);
  await page.click('#btn-out');
  await page.waitForFunction((d) => document.getElementById('out-dir').value === d, outDir);
  assert.match(await page.textContent('#out-hint'), /Каждая выгрузка создаёт новый каталог «7701234567-szn-/);
  assert.match(await status(), /Ошибок нет/, 'выбор папки не сбрасывает проверку');
  await shot('08-ready');
  await page.evaluate(() => {
    const button = document.getElementById('btn-export');
    button.addEventListener('click', () => { window.firstExportAt = performance.now(); }, { capture: true, once: true });
  });
  await page.click('#btn-export');
  await page.waitForFunction(() => /Комплект сформирован/.test(document.getElementById('result-status').textContent));
  const [kit] = kitDirs(outDir);
  assert.equal(kitDirs(outDir).length, 1);
  assert.deepEqual(fs.readdirSync(kit).sort(), ['meta.csv', DATA_CSV, STRUCTURE_CSV, 'validation-report.txt']);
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

  step('пауза 3 секунды и повторная выгрузка в новый каталог без перепроверки');
  assert.equal(await page.isDisabled('#btn-export'), true, 'сразу после выгрузки кнопка блокирована');
  fs.writeFileSync(path.join(kit, 'посторонний.txt'), 'сохранить');
  await waitExportAvailable();
  assert.ok(await page.evaluate(() => performance.now() - window.firstExportAt >= 3000));
  await page.click('#btn-export');
  await page.waitForFunction((oldDir) => {
    const text = document.getElementById('result-status').textContent;
    return /Комплект сформирован/.test(text) && !text.trim().endsWith(oldDir);
  }, kit);
  const dirs = kitDirs(outDir);
  assert.equal(dirs.length, 2);
  const repeated = dirs.find(dir => dir !== kit);
  for (const name of ['meta.csv', DATA_CSV, STRUCTURE_CSV]) {
    assert.deepEqual(fs.readFileSync(path.join(repeated, name)), first[name]);
    assert.deepEqual(fs.readFileSync(path.join(kit, name)), first[name]);
  }
  assert.equal(fs.readFileSync(path.join(kit, 'посторонний.txt'), 'utf8'), 'сохранить');
  assert.equal(fs.readdirSync(outDir).length, 3, 'два комплекта и отчёт без временных каталогов');

  step('изменение источника после проверки требует повторной проверки');
  const copy = path.join(outDir, 'Паспорт-копия.xlsx');
  fs.copyFileSync(path.join(SAMPLES, 'Паспорт-ручной.xlsx'), copy);
  await setDialog([copy]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-копия\.xlsx/.test(document.getElementById('passport-info').textContent) && /лист/.test(document.getElementById('passport-info').textContent));
  await page.click('#btn-check');
  await waitReady();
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
  await waitReady();
  await waitIdle();
  await waitExportAvailable();
  await page.evaluate(() => {
    document.getElementById('btn-export').click();
    return window.odc.cancel();
  });
  await waitIdle();
  const afterCancel = await status();
  if (/отменена/.test(afterCancel)) {
    assert.deepEqual(fs.readdirSync(cancelDir), [], 'после отмены нет ни комплекта, ни временных файлов');
    await waitExportAvailable();
  } else {
    assert.match(afterCancel, /Комплект сформирован/);
    assert.equal(kitDirs(cancelDir).length, 1);
    assert.equal(fs.readdirSync(cancelDir).length, 1);
  }
  console.log('  исход: ' + (/отменена/.test(afterCancel) ? 'операция отменена' : 'запись успела завершиться до отмены'));

  // ── Проверка 5: экспорт в XML и JSON ─────────────────────────────────
  step('проверка 5: XML и JSON формируются и проходят проверку по XSD и JSON Schema');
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
    await waitReady();
    await waitIdle();
    assert.equal(await page.textContent('#c-records'), '5');
    assert.equal(await page.textContent('#c-fields'), '12');
    await page.click('#btn-export');
    await page.waitForFunction(() => /Комплект сформирован/.test(document.getElementById('result-status').textContent));
    assert.equal(kitDirs(fmtDir).length, 1);
    [formatKits[fmt]] = kitDirs(fmtDir);
    const extension = fmt === 'xml' ? 'xsd' : 'json';
    const expected = ['data-' + DATA_LABEL + '-structure-' + STRUCTURE_LABEL + '.' + fmt, 'meta.csv',
      'structure-' + STRUCTURE_LABEL + '.' + extension, 'validation-report.txt'];
    assert.deepEqual(fs.readdirSync(formatKits[fmt]).sort(), expected);
  }
  assert.match(fs.readFileSync(path.join(formatKits.xml, 'data-' + DATA_LABEL + '-structure-' + STRUCTURE_LABEL + '.xml'), 'utf8'), /<f007>0100000100000<\/f007>/, 'код КЛАДР сохранён полностью');
  assert.equal(JSON.parse(fs.readFileSync(path.join(formatKits.json, 'data-' + DATA_LABEL + '-structure-' + STRUCTURE_LABEL + '.json'), 'utf8')).length, 5);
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
  await page.focus('#btn-template');
  const order = [];
  for (let i = 0; i < 9; i++) {
    order.push(await page.evaluate(() => document.activeElement.id));
    await page.keyboard.press('Tab');
  }
  assert.deepEqual(order.slice(0, 7), ['btn-template', 'btn-dataset', 'btn-passport', 'btn-passport-clear', 'format', 'out-dir', 'btn-out'], 'порядок обхода соответствует порядку работы');
  assert.ok(order.includes('btn-params'));
  await page.focus('#btn-check');
  const outline = await page.evaluate(() => {
    const b = document.getElementById('btn-check');
    return b.matches(':focus-visible') ? getComputedStyle(b).outlineStyle + ' ' + getComputedStyle(b).outlineWidth : 'нет';
  });
  await page.keyboard.press('Enter');
  await waitReady();
  await waitIdle();
  console.log('  контур фокуса: ' + outline);

  step('настройки формата сохраняются в каталоге настроек пользователя');
  await page.selectOption('#format', 'json');
  await page.waitForTimeout(300);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  assert.equal(saved.format, 'json');
  assert.deepEqual(saved.templates, templateResult.templates);
  assert.ok(!JSON.stringify(saved).includes('Паспорт'), 'пути источников в настройках не сохраняются');

  step('без паспорта: недоступны формат и параметры паспорта, формируются шесть файлов набора и структуры');
  const publicationFields = {
    'p-base-url': 'https://example.ru/opendata/',
    'p-passport-url': 'https://example.ru/passports/meta.csv',
    'p-standard-url': 'https://example.ru/method.pdf',
    'p-history': 'structure-20230110T0000,https://example.ru/old/structure-20230110T0000.csv',
    'p-prev-structure': path.join(userData, 'previous.csv'),
  };
  await page.click('#btn-params');
  await page.check('input[name="scenario"][value="parser"]');
  for (const [id, value] of Object.entries(publicationFields)) await page.fill('#' + id, value);
  await page.click('#params-apply');
  await page.click('#btn-passport-clear');
  assert.match(await status(), /Проверка не выполнялась/);
  assert.equal(await page.isDisabled('#format'), true);
  assert.equal(await page.isVisible('#passport-note'), false);
  assert.equal(await page.isDisabled('#btn-check'), false, 'набора данных достаточно');
  assert.equal(await page.textContent('#btn-export'), 'Сформировать файлы');
  await page.click('#btn-params');
  await page.waitForSelector('#dlg-params[open]');
  assert.equal(await page.isVisible('#params-mode-note'), true);
  for (const id of [...Object.keys(publicationFields), 'p-prev-structure-btn']) assert.equal(await page.isDisabled('#' + id), true, id + ' недоступен без паспорта');
  assert.equal(await page.$$eval('input[name="scenario"]', (radios) => radios.every((r) => r.matches(':disabled'))), true, 'сценарий недоступен без паспорта');
  for (const id of ['p-data-name', 'p-structure-name', 'p-data-label', 'p-structure-label', 'p-text-columns']) {
    assert.equal(await page.isVisible('#' + id), true, id + ' показан');
    assert.equal(await page.isDisabled('#' + id), false, id + ' доступен без паспорта');
  }
  await shot('12-params-no-passport');
  await page.fill('#p-data-name', 'services');
  await page.fill('#p-structure-name', 'columns');
  await page.click('#params-apply');
  await page.waitForSelector('#dlg-params', { state: 'hidden' });
  await page.click('#btn-check');
  await waitReady();
  await waitIdle();
  assert.match(await status(), /Файлы набора и структуры готовы к формированию/);
  assert.equal(await page.$$eval('#result-files li', (items) => items.length), 7, 'шесть файлов и отчёт');
  const dataOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odc-gui-data-'));
  await page.fill('#out-dir', dataOnlyDir);
  await waitExportAvailable();
  await page.click('#btn-export');
  await page.waitForFunction(() => /Файлы набора и структуры сформированы/.test(document.getElementById('result-status').textContent));
  await waitIdle();
  await shot('13-no-passport-exported');
  const dataOnlyKits = fs.readdirSync(dataOnlyDir);
  assert.equal(dataOnlyKits.length, 1);
  const dataOnlyFiles = fs.readdirSync(path.join(dataOnlyDir, dataOnlyKits[0])).sort();
  assert.equal(dataOnlyFiles.length, 7, dataOnlyFiles.join(', '));
  assert.ok(!dataOnlyFiles.includes('meta.csv'), 'паспорт без книги паспорта не формируется');
  assert.ok(dataOnlyFiles.includes('validation-report.txt'));
  assert.match(dataOnlyKits[0], /^services-\d{8}T\d{6}$/);
  assert.deepEqual(dataOnlyFiles, [
    ...['csv', 'xml', 'json'].map(ext => `services-${DATA_LABEL}-columns-${STRUCTURE_LABEL}.${ext}`),
    ...['csv', 'xsd', 'json'].map(ext => `columns-${STRUCTURE_LABEL}.${ext}`),
    'validation-report.txt',
  ].sort());
  fs.rmSync(dataOnlyDir, { recursive: true, force: true });

  step('только шаблон CSV: экспорт двух файлов без паспорта и блокировка XML с паспортом');
  await page.click('#btn-template');
  for (const format of ['xml', 'json']) {
    await page.click('#tpl-tab-' + format);
    await page.click('#tpl-clear');
  }
  await page.click('#tpl-apply');
  assert.equal(await page.isDisabled('#btn-export'), true, 'изменение шаблона сбрасывает проверку');
  await page.click('#btn-check');
  await waitReady();
  await waitIdle();
  assert.equal(await page.$$eval('#result-files li', items => items.length), 3);
  fs.mkdirSync(dataOnlyDir);
  await page.fill('#out-dir', dataOnlyDir);
  await waitExportAvailable();
  await page.click('#btn-export');
  await page.waitForFunction(() => /Файлы набора и структуры сформированы/.test(document.getElementById('result-status').textContent));
  await waitIdle();
  const [csvOnly] = fs.readdirSync(dataOnlyDir);
  assert.deepEqual(fs.readdirSync(path.join(dataOnlyDir, csvOnly)).sort(), [
    `columns-${STRUCTURE_LABEL}.csv`, `services-${DATA_LABEL}-columns-${STRUCTURE_LABEL}.csv`, 'validation-report.txt',
  ]);
  fs.rmSync(dataOnlyDir, { recursive: true, force: true });
  await setDialog([path.join(SAMPLES, 'Паспорт-ручной.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-ручной\.xlsx — лист/.test(document.getElementById('passport-info').textContent));
  await page.selectOption('#format', 'xml');
  assert.equal(await page.isDisabled('#btn-check'), true);
  assert.match(await page.textContent('#format-hint'), /Шаблон формата XML не задан/);
  await page.selectOption('#format', 'json');
  await page.click('#btn-template');
  await setDialog([templateFile]);
  await page.click('#tpl-load');
  await page.waitForFunction(() => /Загружено из книги/.test(document.getElementById('tpl-status').textContent));
  await page.click('#tpl-apply');
  assert.equal(await page.isDisabled('#btn-check'), false);

  step('после возврата паспорта восстанавливаются формат и параметры публикации, проверка сбрасывается');
  await setDialog([path.join(SAMPLES, 'Паспорт-парсер.xlsx')]);
  await page.click('#btn-passport');
  await page.waitForFunction(() => /Паспорт-парсер\.xlsx — лист/.test(document.getElementById('passport-info').textContent));
  assert.match(await status(), /Проверка не выполнялась/);
  assert.equal(await page.isDisabled('#btn-export'), true);
  assert.equal(await page.textContent('#btn-export'), 'Сформировать комплект');
  assert.equal(await page.isDisabled('#format'), false);
  assert.equal(await page.inputValue('#format'), 'json');
  await page.click('#btn-params');
  assert.equal(await page.isChecked('input[name="scenario"][value="parser"]'), true);
  for (const [id, value] of Object.entries(publicationFields)) {
    assert.equal(await page.isVisible('#' + id), true, id);
    assert.equal(await page.isDisabled('#' + id), false, id);
    assert.equal(await page.inputValue('#' + id), value, id);
  }
  await page.click('#params-cancel');
  await page.waitForSelector('#dlg-params', { state: 'hidden' });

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
