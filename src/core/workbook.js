'use strict';
/**
 * Открытие книг ODS, XLS и XLSX и приведение их к единой модели листа.
 *
 * Исходные файлы читаются без изменений. Макросы и внешние ссылки не исполняются:
 * книга разбирается как данные. Формат определяется по содержимому файла и
 * сверяется с расширением.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const { unzipSync, strFromU8 } = require('fflate');
const { SheetModel } = require('./sheet-model');
const { readOds, OdsError } = require('./ods-reader');
const { formatNumber, serialToValue, normalizeNewlines } = require('./values');

const SUPPORTED_EXT = ['ods', 'xls', 'xlsx'];
const FORMAT_TITLE = { ods: 'ODS', xls: 'XLS', xlsx: 'XLSX' };

/** Ошибка открытия книги; code — код диагностики из каталога. */
class BookError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Определение фактического формата по содержимому. */
function sniff(buf) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1) {
    let cfb;
    try {
      cfb = XLSX.CFB.read(buf, { type: 'buffer' });
    } catch (e) {
      return { kind: 'broken', detail: 'составной файл книги повреждён' };
    }
    // Имя корневого хранилища зависит от программы, записавшей файл («Root Entry», «R» и др.):
    // потоки книги ищутся на первом уровне независимо от него.
    const names = cfb.FullPaths.map((p) => p.replace(/^[^/]*\//, '').toLowerCase());
    if (names.includes('encryptedpackage')) return { kind: 'encrypted-ooxml' };
    if (names.includes('workbook') || names.includes('book')) return { kind: 'xls' };
    return { kind: 'unknown', detail: 'составной файл не является книгой XLS' };
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06)) {
    const names = [];
    let mimetype = '';
    try {
      const files = unzipSync(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
        filter: (f) => {
          names.push(f.name);
          return f.name === 'mimetype';
        },
      });
      if (files.mimetype) mimetype = strFromU8(files.mimetype).trim();
    } catch (e) {
      return { kind: 'broken', detail: 'архив книги повреждён' };
    }
    if (names.includes('xl/workbook.xml') || names.includes('[Content_Types].xml') && names.some((n) => n.startsWith('xl/'))) {
      return { kind: 'xlsx' };
    }
    if (mimetype === 'application/vnd.oasis.opendocument.spreadsheet' || (mimetype === '' && names.includes('content.xml'))) {
      return { kind: 'ods' };
    }
    return { kind: 'unknown', detail: 'архив не является книгой XLSX или ODS' };
  }
  return { kind: 'unknown', detail: 'файл не является книгой ODS, XLS или XLSX' };
}

function isErrorPassword(e) {
  return /password|encrypt/i.test(String(e && e.message));
}

/** Преобразование листа SheetJS (плотный режим) в модель. */
function convertSheetJs(ws, name, date1904) {
  const model = new SheetModel(name);
  const data = ws['!data'] || [];
  for (let r = 0; r < data.length; r++) {
    const row = data[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const src = row[c];
      if (!src) continue;
      const cell = convertCell(src, date1904);
      if (cell) model.set(r, c, cell);
    }
  }
  for (const m of ws['!merges'] || []) {
    model.merges.push({ r1: m.s.r, c1: m.s.c, r2: m.e.r, c2: m.e.c });
  }
  const rows = ws['!rows'] || [];
  for (let i = 0; i < rows.length; i++) if (rows[i] && rows[i].hidden) model.hiddenRows.push([i, i]);
  const cols = ws['!cols'] || [];
  for (let i = 0; i < cols.length; i++) if (cols[i] && cols[i].hidden) model.hiddenCols.push([i, i]);
  return model;
}

function convertCell(src, date1904) {
  // TRUE()/FALSE() — способ хранения логической константы, а не вычисление.
  const constBool = src.t === 'b' && typeof src.f === 'string' && /^\s*=?\s*(?:TRUE|FALSE)\s*(?:\(\s*\))?\s*$/i.test(src.f);
  const formula = !constBool && (src.f !== undefined || src.F !== undefined);
  const links = src.l && src.l.Target ? [String(src.l.Target)] : [];
  const base = { formula, links };
  switch (src.t) {
    case 's': {
      const text = normalizeNewlines(String(src.v == null ? '' : src.v));
      if (text === '' && !formula) return null;
      return Object.assign(base, { t: 's', text });
    }
    case 'n': {
      if (src.z && XLSX.SSF.is_date(String(src.z))) {
        const v = serialToValue(src.v, String(src.z), date1904);
        if (!v) return Object.assign(base, { t: 'd', text: String(src.v), invalid: true });
        return Object.assign(base, { t: 'd', text: v.text, kind: v.kind, ymd: v.ymd });
      }
      const s = formatNumber(src.v);
      if (s === null) return Object.assign(base, { t: 'n', text: String(src.v), invalid: true });
      return Object.assign(base, { t: 'n', text: s, num: src.v });
    }
    case 'b':
      return Object.assign(base, { t: 'b', text: src.v ? 'true' : 'false' });
    case 'e':
      return Object.assign(base, { t: 'e', text: String(src.w || '#ERR') });
    case 'd': {
      // При cellDates:false не встречается; оставлено для надёжности.
      const d = src.v instanceof Date ? src.v : new Date(src.v);
      if (Number.isNaN(d.getTime())) return Object.assign(base, { t: 'd', text: String(src.v), invalid: true });
      const ymd = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
      return Object.assign(base, { t: 'd', text: d.toISOString().slice(0, 10), kind: 'date', ymd });
    }
    default:
      if (formula) return Object.assign(base, { t: 's', text: '' });
      return null;
  }
}

/**
 * Открыть книгу.
 * @param {string} filePath
 * @returns {{path:string, fileName:string, kind:string, sha256:string,
 *            sheets:{name:string, visible:boolean, empty:boolean}[], getSheet:(name:string)=>SheetModel}}
 * @throws {BookError}
 */
function openWorkbook(filePath) {
  const fileName = path.basename(filePath);
  const ext = path.extname(fileName).slice(1).toLowerCase();
  if (!SUPPORTED_EXT.includes(ext)) {
    throw new BookError('E102', `«${fileName}»: расширение «.${ext || '(нет)'}» не поддерживается`);
  }
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    throw new BookError('E101', `«${fileName}»: ${e.code || e.message}`);
  }
  if (buf.length === 0) throw new BookError('E105', `«${fileName}»: файл пуст`);

  const hash = sha256(buf);
  const kind = sniff(buf);
  if (kind.kind === 'encrypted-ooxml') {
    if (ext === 'xlsx') throw new BookError('E104', `«${fileName}»: для открытия книги требуется пароль`);
    throw new BookError('E103', `«${fileName}»: файл является зашифрованной книгой Office Open XML, а расширение — .${ext}`);
  }
  if (kind.kind === 'broken') {
    throw new BookError('E105', `«${fileName}»: ${kind.detail}`);
  }
  if (kind.kind === 'unknown') {
    throw new BookError('E103', `«${fileName}»: ${kind.detail}`);
  }
  if (kind.kind !== ext) {
    throw new BookError('E103', `«${fileName}»: по содержимому это книга ${FORMAT_TITLE[kind.kind]}, а расширение — .${ext}`);
  }

  const models = new Map();
  let sheets;

  if (ext === 'ods') {
    let parsed;
    try {
      parsed = readOds(buf);
    } catch (e) {
      if (e instanceof OdsError && e.kind === 'password') throw new BookError('E104', `«${fileName}»: ${e.message}`);
      throw new BookError('E105', `«${fileName}»: ${e.message}`);
    }
    sheets = parsed.sheets.map((s) => {
      models.set(s.name, s.model);
      return { name: s.name, visible: !s.hidden, empty: s.model.isEmpty };
    });
  } else {
    let wb;
    try {
      wb = XLSX.read(buf, {
        type: 'buffer',
        dense: true,
        cellFormula: true,
        cellNF: true,
        cellStyles: true,
        cellDates: false,
        cellText: false,
        cellHTML: false,
        bookVBA: false,
      });
    } catch (e) {
      if (isErrorPassword(e)) throw new BookError('E104', `«${fileName}»: для открытия книги требуется пароль`);
      throw new BookError('E105', `«${fileName}»: ${e.message}`);
    }
    const date1904 = !!(wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904);
    const meta = (wb.Workbook && wb.Workbook.Sheets) || [];
    sheets = wb.SheetNames.map((name, i) => {
      const ws = wb.Sheets[name];
      // Листы диаграмм и макросов не содержат табличных данных.
      const isGrid = ws && (ws['!type'] === undefined || ws['!type'] === 'sheet');
      const model = isGrid ? convertSheetJs(ws, name, date1904) : new SheetModel(name);
      models.set(name, model);
      const hidden = meta[i] && meta[i].Hidden ? meta[i].Hidden !== 0 : false;
      return { name, visible: !hidden, empty: model.isEmpty };
    });
    if (sheets.length === 0) throw new BookError('E105', `«${fileName}»: в книге нет листов`);
  }

  return {
    path: filePath,
    fileName,
    kind: ext,
    sha256: hash,
    sheets,
    getSheet(name) {
      return models.get(name);
    },
  };
}

/** Видимые листы с данными — «подходящие» листы по разделу 2 ТЗ. */
function suitableSheets(book) {
  return book.sheets.filter((s) => s.visible && !s.empty).map((s) => s.name);
}

/** Хэш файла без разбора книги — для контроля неизменности источника перед записью. */
function fileSha256(filePath) {
  return sha256(fs.readFileSync(filePath));
}

module.exports = { openWorkbook, suitableSheets, fileSha256, BookError, SUPPORTED_EXT };
