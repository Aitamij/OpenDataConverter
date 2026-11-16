'use strict';
/** Вспомогательные функции тестов: пути к контрольным книгам и создание их изменённых копий. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const FIXTURES = path.join(__dirname, 'fixtures');
const SAMPLES = path.join(FIXTURES, 'samples');
const CASES = path.join(FIXTURES, 'cases');
const BOOK_TYPE = { xlsx: 'xlsx', xls: 'biff8', ods: 'ods' };

const sample = (name) => path.join(SAMPLES, name);
const caseFile = (name) => path.join(CASES, name);

function tmpDir(prefix = 'odc-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Порядковый номер даты (система 1900) для записи ячейки-даты. */
function dateSerial(y, m, d) {
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

const dateCell = (y, m, d) => ({ t: 'n', v: dateSerial(y, m, d), z: 'dd.mm.yyyy' });
const textCell = (v) => ({ t: 's', v: String(v), z: '@' });
const numberCell = (v) => ({ t: 'n', v });
const linkCell = (text, target) => ({ t: 's', v: text, l: { Target: target } });

/**
 * Копия книги с изменёнными ячейками.
 * @param {string} src   исходная книга
 * @param {string} dst   путь копии; формат определяется расширением
 * @param {Object<string, any>} edits адрес → значение (строка — текст, null — очистить, объект — ячейка SheetJS)
 * @param {object} [opts] { sheet, mutate(ws, wb) }
 */
function patchBook(src, dst, edits = {}, opts = {}) {
  const wb = XLSX.read(fs.readFileSync(src), { cellNF: true, cellStyles: true, cellDates: false });
  const ws = wb.Sheets[opts.sheet || wb.SheetNames[0]];
  for (const [addr, value] of Object.entries(edits)) {
    if (value === null) delete ws[addr];
    else if (typeof value === 'string') ws[addr] = textCell(value);
    else if (typeof value === 'number') ws[addr] = numberCell(value);
    else ws[addr] = value;
  }
  // Диапазон листа пересчитывается, чтобы новые ячейки попали в файл.
  const range = { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  for (const key of Object.keys(ws)) {
    if (key[0] === '!') continue;
    const a = XLSX.utils.decode_cell(key);
    range.e.r = Math.max(range.e.r, a.r);
    range.e.c = Math.max(range.e.c, a.c);
  }
  ws['!ref'] = XLSX.utils.encode_range(range);
  if (opts.mutate) opts.mutate(ws, wb);
  const ext = path.extname(dst).slice(1).toLowerCase();
  fs.writeFileSync(dst, XLSX.write(wb, { bookType: BOOK_TYPE[ext], type: 'buffer' }));
  return dst;
}

/** Новая книга из массива строк (значения — строки, числа, null или ячейки SheetJS). */
function makeBook(dst, rows, sheetName = 'Лист1') {
  const ws = {};
  let maxC = 0;
  rows.forEach((row, r) => {
    row.forEach((value, c) => {
      if (value === null || value === undefined) return;
      const addr = XLSX.utils.encode_cell({ r, c });
      ws[addr] = typeof value === 'string' ? textCell(value) : typeof value === 'number' ? numberCell(value) : value;
      maxC = Math.max(maxC, c);
    });
  });
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: maxC } });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const ext = path.extname(dst).slice(1).toLowerCase();
  fs.writeFileSync(dst, XLSX.write(wb, { bookType: BOOK_TYPE[ext], type: 'buffer' }));
  return dst;
}

const codes = (result) => result.diagnostics.map((d) => d.code);
const errorCodes = (result) => result.diagnostics.filter((d) => d.level === 'error').map((d) => d.code);
const find = (result, code) => result.diagnostics.filter((d) => d.code === code);

function sha(file) {
  return require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Снимок каталога: имя → SHA-256 (для проверки неизменности источников). */
function snapshot(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isFile()) out[name] = sha(p);
  }
  return out;
}

/** Шаблоны для контрольных книг с прежними именами полей f001, f002 и т. д. */
let sampleTemplates;
function withSampleTemplates(job) {
  if (job.templates !== undefined) return job;
  if (!sampleTemplates) {
    const result = require('../src/core').readTemplateBook(sample('Шаблоны.xlsx'));
    if (!result.ok) throw new Error(result.error.message);
    sampleTemplates = result.templates;
  }
  return { ...job, templates: sampleTemplates };
}

function templatesFromRows(headers, descriptions) {
  const names = headers.map(() => '');
  return { csv: [headers, descriptions], json: [names, headers, descriptions], xml: [names, headers, descriptions] };
}

const BASE = 'https://example.ru/opendata/7701234567-szn/';
const STANDARD_URL = 'https://example.ru/opendata/standard/4.0';

module.exports = {
  FIXTURES, SAMPLES, CASES, BASE, STANDARD_URL,
  sample, caseFile, tmpDir, patchBook, makeBook, dateCell, textCell, numberCell, linkCell,
  codes, errorCodes, find, sha, snapshot, withSampleTemplates, templatesFromRows,
};
