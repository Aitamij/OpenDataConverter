'use strict';
/**
 * Сверка результатов сборок (раздел 11 ТЗ, «Сверка результатов сборок»).
 *
 * Скрипт выполняется средой выполнения самой поставки и вызывает ядро из её каталога
 * resources/app, поэтому проверяется именно то, что получит пользователь:
 *
 *   Linux, папка:   ELECTRON_RUN_AS_NODE=1 ./OpenDataConverter test-build/run-core.js КАТАЛОГ
 *   Linux AppImage: ELECTRON_RUN_AS_NODE=1 ./OpenDataConverter-…AppImage test-build/run-core.js КАТАЛОГ
 *   Windows (cmd):  set ELECTRON_RUN_AS_NODE=1 && OpenDataConverter.exe test-build\run-core.js КАТАЛОГ
 *   Исходники:      node test-build/run-core.js КАТАЛОГ
 *
 * В КАТАЛОГ записываются комплекты CSV, XML и JSON для одной и той же пары книг,
 * журнал run.log и файл sums.txt с SHA-256 паспорта, набора и структуры.
 * Каталоги разных сборок сравниваются командой node test-build/compare.js.
 * Сообщения пишутся в файл, а не в консоль: исполняемый файл Windows не имеет консоли.
 */

const fs = require('fs');
const path = require('path');

const outRoot = path.resolve(process.argv[2] || 'build-check');
const samples = path.resolve(process.argv[3] || path.join(__dirname, '..', 'test', 'fixtures', 'samples'));
const log = [];
const CLOCK_LABEL = '20240315T1247';
process.env.ODC_NO_NTP = '1';
let failed = false;

function appRoot() {
  const packaged = path.join(path.dirname(process.execPath), 'resources', 'app');
  return fs.existsSync(path.join(packaged, 'src', 'core', 'index.js')) ? packaged : path.join(__dirname, '..');
}

(async () => {
  fs.mkdirSync(outRoot, { recursive: true });
  const root = appRoot();
  const core = require(path.join(root, 'src', 'core'));
  const XLSX = require(path.join(root, 'node_modules', 'xlsx'));
  log.push(`платформа=${process.platform} ${process.arch}; node=${process.versions.node}; electron=${process.versions.electron || 'нет'}; версия приложения=${core.APP_VERSION}`);
  log.push(`ядро: ${root}`);
  const templateResult = core.readTemplateBook(path.join(samples, 'Шаблоны.xlsx'));
  if (!templateResult.ok) throw new Error(templateResult.error.message);
  const { templates } = templateResult;
  const sums = [];
  for (const format of ['csv', 'xml', 'json']) {
    // Паспорт из контрольной книги с нужным значением поля «Формат набора ОД».
    const wb = XLSX.read(fs.readFileSync(path.join(samples, 'Паспорт-ручной.xlsx')), { cellNF: true, cellStyles: true });
    wb.Sheets[wb.SheetNames[0]].I2 = { t: 's', v: format.toUpperCase(), z: '@' };
    const passport = path.join(outRoot, `Паспорт-${format}.xlsx`);
    fs.writeFileSync(passport, XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }));
    const out = path.join(outRoot, format);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const job = { format, templates, scenario: 'manual', clockLabel: CLOCK_LABEL, passport: { path: passport }, dataset: { path: path.join(samples, 'Таблица.xlsx') } };
    if (format === 'csv') job.manual = { dataFileName: 'szn_dataset', structureFileName: 'szn_structure' };
    const res = await core.runExport(job, { outDir: out });
    if (res.status !== 'written') {
      failed = true;
      log.push(`${format}: ОШИБКА ${res.status} ${JSON.stringify(res.result ? res.result.diagnostics : res)}`);
      continue;
    }
    log.push(`${format}: комплект сформирован, записей ${res.result.counts.records}, полей ${res.result.counts.fields}`);
    for (const f of res.files) {
      if (f.name !== 'validation-report.txt') sums.push(`${f.sha256}  ${format}/${f.name}`);
    }
  }
  // Проверка публикации 1.2.2 на готовой поставке: H — файл, P2/Q2 пусты.
  const parserBook = XLSX.read(fs.readFileSync(path.join(samples, 'Паспорт-парсер.xlsx')), { cellNF: true, cellStyles: true });
  const sheet = parserBook.Sheets[parserBook.SheetNames[0]];
  const sourceUrl = 'https://example.ru/opendata/szn';
  sheet.H2 = { t: 's', v: sourceUrl, z: '@' };
  delete sheet.P2;
  delete sheet.Q2;
  const parserPassport = path.join(outRoot, 'Паспорт-парсер.xlsx');
  fs.writeFileSync(parserPassport, XLSX.write(parserBook, { bookType: 'xlsx', type: 'buffer' }));
  const parserOut = path.join(outRoot, 'parser');
  fs.mkdirSync(parserOut, { recursive: true });
  const parser = await core.runExport({
    format: 'csv', templates, scenario: 'parser', clockLabel: CLOCK_LABEL, dataUrlMode: 'file',
    standardUrl: 'https://example.ru/method.pdf', passport: { path: parserPassport },
    dataset: { path: path.join(samples, 'Таблица-10.xlsx') },
  }, { outDir: parserOut });
  if (parser.status === 'written') {
    const meta = fs.readFileSync(path.join(parser.dir, 'meta.csv'), 'utf8');
    const codes = parser.result.diagnostics.map(d => d.code);
    if (parser.result.registry.url !== 'https://example.ru/opendata/meta.csv'
        || !meta.includes('data-20240315T1247-structure-20240315T1247,' + sourceUrl + '\r\n')
        || !meta.includes('structure-20240315T1247,https://example.ru/opendata/structure-20240315T1247.csv\r\n')
        || !['W432', 'W433', 'W434'].every(code => codes.includes(code))) failed = true;
    for (const file of parser.files) {
      if (file.name !== 'validation-report.txt') sums.push(file.sha256 + '  parser/' + file.name);
    }
    log.push('HTML-парсер: ' + codes.join(' ') + ', запись реестра ' + parser.result.registry.url);
  } else {
    failed = true;
    log.push('HTML-парсер: ОШИБКА ' + JSON.stringify(parser.result?.diagnostics));
  }

  // Режим 1.3.0 без паспорта: шесть файлов набора и структуры во всех форматах.
  const dataOut = path.join(outRoot, 'data-only');
  fs.rmSync(dataOut, { recursive: true, force: true });
  fs.mkdirSync(dataOut, { recursive: true });
  const dataOnly = await core.runExport({ templates, clockLabel: CLOCK_LABEL, dataset: { path: path.join(samples, 'Таблица.xlsx') } }, { outDir: dataOut });
  if (dataOnly.status === 'written') {
    const names = fs.readdirSync(dataOnly.dir).sort();
    const expected = [
      ...['csv', 'xml', 'json'].map(ext => `data-${CLOCK_LABEL}-structure-${CLOCK_LABEL}.${ext}`),
      ...['csv', 'xsd', 'json'].map(ext => `structure-${CLOCK_LABEL}.${ext}`),
      'validation-report.txt',
    ].sort();
    const report = fs.readFileSync(path.join(dataOnly.dir, 'validation-report.txt'), 'utf8');
    if (names.join('\n') !== expected.join('\n') || !report.includes('Запись не формируется: паспорт не выбран')) {
      failed = true;
      log.push('без паспорта: ОШИБКА состава результата или отчёта');
    }
    for (const { name, size, sha256 } of dataOnly.files) {
      if (name === 'validation-report.txt') continue;
      if (!report.includes(`${name}; ${size} байт; SHA-256 ${sha256}`)) {
        failed = true;
        log.push('без паспорта: ОШИБКА контрольной суммы в отчёте ' + name);
      }
      sums.push(sha256 + '  data-only/' + name);
    }
    log.push('без паспорта: ' + names.join(' '));
  } else {
    failed = true;
    log.push('без паспорта: ОШИБКА ' + JSON.stringify(dataOnly.result?.diagnostics));
  }

  const single = await core.runExport({ templates: { csv: templates.csv }, clockLabel: CLOCK_LABEL,
    dataset: { path: path.join(samples, 'Таблица.xls') },
  }, { outDir: outRoot });
  if (single.status === 'written') {
    const expected = [`data-${CLOCK_LABEL}-structure-${CLOCK_LABEL}.csv`, `structure-${CLOCK_LABEL}.csv`, 'validation-report.txt'];
    if (fs.readdirSync(single.dir).sort().join('\n') !== expected.join('\n')) failed = true;
    for (const { name, sha256 } of single.files) {
      if (name !== 'validation-report.txt') sums.push(`${sha256}  data-csv/${name}`);
    }
    log.push('без паспорта, только шаблон CSV: ' + expected.join(' '));
  } else {
    failed = true;
    log.push('без паспорта, только шаблон CSV: ОШИБКА ' + JSON.stringify(single.result?.diagnostics));
  }

  // Проверка 2 раздела 10: книги без изменений.
  const bad = await core.runCheck({ templates, format: 'csv', passport: { path: path.join(samples, 'Паспорт.xls') }, dataset: { path: path.join(samples, 'Таблица.ods') } });
  const found = bad.diagnostics.map((d) => `${d.code}@${d.cell}`).join(' ');
  log.push(`проверка 2: ${found}`);
  if (!/E211@N2/.test(found) || !/E403@P2/.test(found) || /E402@Q2/.test(found)) failed = true;
  fs.writeFileSync(path.join(outRoot, 'sums.txt'), sums.join('\n') + '\n');
})()
  .catch((e) => {
    failed = true;
    log.push('ОШИБКА ' + (e && e.stack ? e.stack : e));
  })
  .finally(() => {
    log.push(failed ? 'ИТОГ: ОШИБКА' : 'ИТОГ: УСПЕШНО');
    fs.mkdirSync(outRoot, { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'run.log'), log.join('\n') + '\n');
    process.exit(failed ? 1 : 0);
  });
