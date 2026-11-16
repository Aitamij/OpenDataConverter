#!/usr/bin/env node
'use strict';
/**
 * Служебный запуск ядра из командной строки — для автоматических проверок и
 * сверки сборок. Штатная работа пользователя выполняется в графическом интерфейсе.
 *
 *   node src/cli.js check  --passport П.xlsx --dataset Т.xlsx [параметры]
 *   node src/cli.js export --passport П.xlsx --dataset Т.xlsx --out ПАПКА [параметры]
 *
 * Шаблон набора данных обязателен:
 *   --template К.xlsx            книга с листами CSV, JSON, XML; книга с одним листом читается как шаблон
 *                                формата --template-format (по умолчанию — формат задания)
 *   --template-csv К.xlsx        шаблон одного формата (также --template-json, --template-xml)
 *
 * Без --passport формируются только файлы набора и структуры в форматах, для которых заданы шаблоны
 * (meta.csv нет); действуют --data-name, --structure-name, --data-label, --structure-label, --text-columns.
 *
 * Параметры: --format csv|xml|json, --scenario manual|parser, --passport-sheet, --dataset-sheet,
 *   --data-name, --structure-name, --base-url, --passport-url, --standard-url,
 *   --data-label, --structure-label, --history-keys "ключ,URL", --text-columns,
 *   --previous-structure ФАЙЛ, --job ФАЙЛ.json, --report ФАЙЛ.txt, --json,
 *   --data-url-mode dir|file — как понимать ссылку H без «/» в конце и без расширения (по умолчанию file)
 */

const fs = require('fs');
const core = require('./core');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key === 'replace' || key === 'json' || key === 'help') args[key] = true;
      else args[key] = argv[++i];
    } else {
      args._.push(a);
    }
  }
  return args;
}

function jobFromArgs(a) {
  const job = a.job ? JSON.parse(fs.readFileSync(a.job, 'utf8')) : {};
  const set = (value, apply) => {
    if (value !== undefined) apply(value);
  };
  job.passport = job.passport || {};
  job.dataset = job.dataset || {};
  job.manual = job.manual || {};
  set(a.passport, (v) => (job.passport.path = v));
  set(a['passport-sheet'], (v) => (job.passport.sheet = v));
  set(a.dataset, (v) => (job.dataset.path = v));
  set(a['dataset-sheet'], (v) => (job.dataset.sheet = v));
  set(a.format, (v) => (job.format = v));
  set(a.scenario, (v) => (job.scenario = v));
  set(a['data-name'], (v) => (job.manual.dataFileName = v));
  set(a['structure-name'], (v) => (job.manual.structureFileName = v));
  set(a['base-url'], (v) => (job.baseUrl = v));
  set(a['passport-url'], (v) => (job.passportUrl = v));
  set(a['standard-url'], (v) => (job.standardUrl = v));
  set(a['data-label'], (v) => (job.dataLabel = v));
  set(a['structure-label'], (v) => (job.structureLabel = v));
  set(a['history-keys'], (v) => (job.historyKeys = v));
  set(a['text-columns'], (v) => (job.textColumns = v));
  set(a['previous-structure'], (v) => (job.previousStructurePath = v));
  set(a['data-url-mode'], (v) => (job.dataUrlMode = v));
  // Шаблоны набора данных: книга с листами CSV, JSON, XML либо отдельная книга на формат.
  job.templates = job.templates || {};
  const readTemplates = (file, fallbackFormat) => {
    const res = core.readTemplateBook(file, { fallbackFormat });
    if (!res.ok) throw new Error(`Шаблон не прочитан: ${res.error.message}`);
    return res;
  };
  set(a.template, (v) => Object.assign(job.templates, readTemplates(v, a['template-format'] || job.format || 'csv').templates));
  for (const format of ['csv', 'json', 'xml']) {
    set(a[`template-${format}`], (v) => {
      const res = readTemplates(v, format);
      if (!res.templates[format]) throw new Error(`Шаблон не прочитан: в книге «${res.fileName}» нет листа ${format.toUpperCase()}`);
      job.templates[format] = res.templates[format];
    });
  }
  return job;
}

function printSummary(result) {
  const c = result.counts;
  if (result.mode === 'data') console.log(`Режим: ${result.modeTitle}; форматы: ${result.formats.map((f) => f.toUpperCase()).join(', ')}`);
  else console.log(`Формат: ${result.format.toUpperCase()}; сценарий: ${result.scenarioTitle}`);
  console.log(`Записей: ${c.records === null ? '—' : c.records}; полей: ${c.fields === null ? '—' : c.fields}; ошибок: ${c.errors}; предупреждений: ${c.warnings}`);
  for (const d of result.diagnostics) {
    const where = [d.book, d.sheet && `лист «${d.sheet}»`, d.cell, d.rule].filter(Boolean).join(', ');
    console.log(`${d.level === 'error' ? 'Ошибка' : 'Предупреждение'} ${d.code} [${where}] ${d.message}`);
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a._[0];
  if (a.help || !['check', 'export'].includes(cmd)) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('\n').slice(3).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    process.exit(cmd ? 0 : 2);
  }
  const job = jobFromArgs(a);
  if (cmd === 'check') {
    const result = await core.runCheck(job);
    if (a.report) fs.writeFileSync(a.report, core.buildCheckReport(result));
    if (a.json) console.log(JSON.stringify(result, null, 2));
    else printSummary(result);
    process.exit(result.ok ? 0 : 1);
  }
  if (!a.out) {
    console.error('Не задана папка результата: --out ПАПКА');
    process.exit(2);
  }
  const res = await core.runExport(job, { outDir: a.out });
  if (res.result && !a.json) printSummary(res.result);
  if (a.json) console.log(JSON.stringify(res, null, 2));
  if (res.status === 'written') {
    console.log(`${res.result.mode === 'data' ? 'Файлы набора и структуры сформированы' : 'Комплект сформирован'}: ${res.dir}`);
    for (const f of res.files) console.log(`  ${f.name}  ${f.size} байт  ${f.sha256}`);
    process.exit(0);
  }
  if (res.status === 'conflict') console.error(`Конфликт имён: ${res.conflict.reason}`);
  if (res.status === 'write-error') console.error(`Ошибка записи ${res.writeError.code}: ${res.writeError.message}`);
  if (res.status === 'invalid') console.error('Комплект не сформирован: обнаружены ошибки.');
  process.exit(1);
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(3);
});
