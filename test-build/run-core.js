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
const crypto = require('crypto');

const outRoot = path.resolve(process.argv[2] || 'build-check');
const samples = path.resolve(process.argv[3] || path.join(__dirname, '..', 'test', 'fixtures', 'samples'));
const log = [];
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
    const job = { format, scenario: 'manual', passport: { path: passport }, dataset: { path: path.join(samples, 'Таблица.xlsx') } };
    if (format === 'csv') job.manual = { dataFileName: 'szn_dataset.csv', structureFileName: 'szn_structure.csv' };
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
  // Проверка 2 раздела 10: книги без изменений.
  const bad = await core.runCheck({ format: 'csv', passport: { path: path.join(samples, 'Паспорт.xls') }, dataset: { path: path.join(samples, 'Таблица.ods') } });
  const found = bad.diagnostics.map((d) => `${d.code}@${d.cell}`).join(' ');
  log.push(`проверка 2: ${found}`);
  if (!/E211@N2/.test(found) || !/E403@P2/.test(found) || !/E402@Q2/.test(found)) failed = true;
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
