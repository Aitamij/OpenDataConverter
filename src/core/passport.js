'use strict';
/**
 * Разбор и проверка листа паспорта (разделы 2, 3 и 6 ТЗ).
 *
 * Строка 1 — 18 заголовков, строка 2 — значения одного паспорта.
 * Поля сопоставляются по заголовку независимо от порядка столбцов.
 */

const { normalizeHeader, cellAddr, parseDateText, ymdCompact, ymdCompare } = require('./values');
const { checkSheetStructure } = require('./sheet-checks');

/** Поля паспорта в порядке столбцов A–R образца. key — ключ meta.csv, если поле переносится напрямую. */
const PASSPORT_FIELDS = [
  { n: 1, id: 'identifier', header: 'Идентификационный номер', key: 'identifier' },
  { n: 2, id: 'title', header: 'Наименование набора ОД', key: 'title' },
  { n: 3, id: 'description', header: 'Описание набора ОД', key: 'description' },
  { n: 4, id: 'creator', header: 'Владелец набора ОД', key: 'creator' },
  { n: 5, id: 'publishername', header: 'Ответственное лицо', key: 'publishername' },
  { n: 6, id: 'publisherphone', header: 'Телефон ответственного лица', key: 'publisherphone' },
  { n: 7, id: 'publishermbox', header: 'Адрес электронной почты ответственного лица', key: 'publishermbox' },
  { n: 8, id: 'dataUrl', header: 'Гиперссылка (URL) на открытые данные', key: null },
  { n: 9, id: 'format', header: 'Формат набора ОД', key: 'format' },
  { n: 10, id: 'structureDesc', header: 'Описание структуры набора ОД', key: null },
  { n: 11, id: 'created', header: 'Дата первой публикации набора ОД', key: 'created' },
  { n: 12, id: 'modified', header: 'Дата последнего внесения изменений', key: 'modified' },
  { n: 13, id: 'provenance', header: 'Содержание последнего изменения', key: 'provenance' },
  { n: 14, id: 'valid', header: 'Дата актуальности набора ОД', key: 'valid' },
  { n: 15, id: 'subject', header: 'Ключевые слова, соответствующие содержанию набора данных', key: 'subject' },
  { n: 16, id: 'dataVersions', header: 'Гиперссылки (URL) на версии ОД', key: null },
  { n: 17, id: 'structureVersions', header: 'Гиперссылки (URL) на версии структуры набора', key: null },
  { n: 18, id: 'standardversion', header: 'Версия методических рекомендаций', key: 'standardversion' },
];

const FIELD_BY_NORM = new Map(PASSPORT_FIELDS.map((f) => [normalizeHeader(f.header), f]));

/** Поля, которые в ручном режиме допускается оставить пустыми до размещения (H, P, Q). */
const OPTIONAL_LINK_FIELDS = new Set(['dataUrl', 'dataVersions', 'structureVersions']);

/** Поля со списком версий: значение строки 2 — текущая версия, ячейки ниже — прошлые версии. */
const VERSION_LIST_FIELDS = ['dataVersions', 'structureVersions'];

const SUPPORTED_STANDARD = '4.0';

const RE_IDENTIFIER = /^(?:\d{10}-|\d{12}-)?[a-z][a-z0-9]*$/;
const RE_EMAIL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}]{2,63}$/u;

/**
 * Чтение листа паспорта.
 * @returns {{fields: Object<string, {field:object, addr:string, cell:object|undefined, text:string}>, headerFound: boolean}}
 */
function readPassportSheet(model, ctx) {
  const { diag } = ctx;
  const where = (cell, rule) => ({ book: ctx.book, sheet: ctx.sheet, cell, rule });
  checkSheetStructure(model, ctx);

  const colOfField = new Map();
  const seenNorm = new Map();
  for (const [c, cell] of model.rowCells(0)) {
    const norm = normalizeHeader(cell.text);
    if (norm === '') continue;
    const field = FIELD_BY_NORM.get(norm);
    if (!field) {
      diag.add('E203', where(cellAddr(0, c)), `«${cell.text.trim()}»`);
      seenNorm.set(norm, c);
      continue;
    }
    if (colOfField.has(field.id)) {
      diag.add('E202', where(cellAddr(0, c)), `«${field.header}» уже задан в ячейке ${cellAddr(0, colOfField.get(field.id))}`);
      continue;
    }
    colOfField.set(field.id, c);
  }
  for (const field of PASSPORT_FIELDS) {
    if (!colOfField.has(field.id)) {
      diag.add('E201', where('', `строка 1, поле № ${field.n}`), `«${field.header}»`);
    }
  }

  const knownCols = new Set(colOfField.values());
  for (const [c, cell] of model.rowCells(1)) {
    if (!knownCols.has(c)) {
      diag.add('E204', where(cellAddr(1, c)), `значение «${preview(cell.text)}» не относится ни к одному полю паспорта`);
    }
  }
  // Строки 3 и ниже допускаются только в столбцах версий (P и Q): по одной ссылке на прошлую
  // версию в ячейке, чтение идёт сверху до первой пустой ячейки столбца.
  const versionCols = new Map(); // номер столбца → идентификатор поля
  for (const id of VERSION_LIST_FIELDS) {
    if (colOfField.has(id)) versionCols.set(colOfField.get(id), id);
  }
  const below = { dataVersions: [], structureVersions: [] };
  const lowerRows = Array.from(model.rowIndexes()).filter((r) => r >= 2).sort((a, b) => a - b);
  for (const r of lowerRows) {
    let reported = false;
    for (const [c, cell] of model.rowCells(r)) {
      if (versionCols.has(c)) {
        if (cell.text.trim() !== '' || (cell.links || []).length > 0) below[versionCols.get(c)].push({ r, c, cell });
        continue;
      }
      if (!reported) {
        diag.add('E205', where(cellAddr(r, c)), `строка ${r + 1} содержит значение «${preview(cell.text)}»`);
        reported = true;
      }
    }
  }

  const fields = {};
  for (const field of PASSPORT_FIELDS) {
    if (!colOfField.has(field.id)) continue;
    const c = colOfField.get(field.id);
    const cell = model.get(1, c);
    fields[field.id] = { field, addr: cellAddr(1, c), cell, text: cell ? cell.text.trim() : '' };
  }
  for (const id of VERSION_LIST_FIELDS) {
    if (!fields[id]) continue;
    const history = [];
    let expected = 2;
    for (const item of below[id]) {
      const addr = cellAddr(item.r, item.c);
      if (item.r === expected) {
        history.push({ field: fields[id].field, addr, cell: item.cell, text: item.cell.text.trim() });
        expected++;
      } else {
        diag.add('W224', where(addr), `«${preview(item.cell.text)}»: выше, в ячейке ${cellAddr(expected, item.c)}, значение отсутствует`);
      }
    }
    fields[id].history = history;
  }
  return { fields, headerFound: colOfField.size > 0 };
}

function preview(s) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 57) + '…' : t;
}

/**
 * Основной номер из 10–15 цифр; добавочный и дополнительные номера допускаются после него.
 * Номер может начинаться с «+», цифры или кода в скобках: «(495) 123-45-67».
 */
function isValidPhone(text) {
  const m = /^(?:\+?\d|\(\d)[\d\s()\-.\u2010-\u2015]*\d/.exec(text);
  if (!m) return false;
  const digits = m[0].replace(/\D/g, '').length;
  if (digits < 10 || digits > 15) return false;
  const rest = text.slice(m[0].length);
  return /^\s*(?:$|[,;/(]|доб|вн|ext|x\s*\d|#)/i.test(rest);
}

function readDate(entry, where, diag) {
  const cell = entry.cell;
  if (!cell) return null;
  if (cell.t === 'd' && !cell.invalid) {
    if (cell.kind === 'date') return cell.ymd;
    if (cell.kind === 'datetime') {
      diag.add('W222', where(entry.addr), `в поле «${entry.field.header}» использована дата ${cell.text.slice(0, 10)}`);
      return cell.ymd;
    }
    diag.add('E209', where(entry.addr), `в поле «${entry.field.header}» указано время без даты`);
    return null;
  }
  if (cell.t === 's') {
    const ymd = parseDateText(cell.text);
    if (ymd) return ymd;
    diag.add('E209', where(entry.addr), `«${preview(cell.text)}» в поле «${entry.field.header}»`);
    return null;
  }
  diag.add('E209', where(entry.addr), `в поле «${entry.field.header}» значение «${preview(cell.text)}» не является датой`);
  return null;
}

/**
 * Проверка значений паспорта и подготовка значений meta.csv.
 * Ссылочные поля (H, J, P, Q) проверяются в модуле публикации (publication.js).
 *
 * @param {object} passport результат readPassportSheet
 * @param {object} ctx { diag, book, sheet }
 * @param {object} opts { scenario, format, standardUrl }
 */
function validatePassport(passport, ctx, opts) {
  const { diag } = ctx;
  const where = (cell, rule) => ({ book: ctx.book, sheet: ctx.sheet, cell, rule });
  const f = passport.fields;
  const meta = {};
  const dates = {};

  // Обязательность значений.
  for (const field of PASSPORT_FIELDS) {
    const entry = f[field.id];
    if (!entry) continue;
    if (entry.text !== '') continue;
    if (OPTIONAL_LINK_FIELDS.has(field.id)) continue; // H, P, Q проверяются по сценарию в publication.js
    diag.add('E206', where(entry.addr), `«${field.header}»`);
  }

  const val = (id) => (f[id] && f[id].text !== '' ? f[id] : null);

  let e = val('identifier');
  if (e) {
    if (RE_IDENTIFIER.test(e.text)) meta.identifier = e.text;
    else diag.add('E207', where(e.addr), `«${preview(e.text)}»`);
  }
  for (const id of ['title', 'creator', 'publishername', 'provenance']) {
    e = val(id);
    if (e) meta[id] = e.text;
  }
  e = val('description');
  if (e) {
    meta.description = e.text;
    const len = Array.from(e.text).length;
    if (len < 20) diag.add('E208', where(e.addr), `сейчас ${len} симв.`);
  }
  e = val('publisherphone');
  if (e) {
    if (isValidPhone(e.text)) meta.publisherphone = e.text;
    else diag.add('E213', where(e.addr), `«${preview(e.text)}»`);
  }
  e = val('publishermbox');
  if (e) {
    // Адрес берётся без префикса mailto. Если у ячейки есть гиперссылка mailto:, используется её адрес;
    // когда текст ячейки тоже является адресом и расходится с гиперссылкой, это ошибка (раздел 5 ТЗ).
    const fromText = e.text.replace(/^mailto:\s*/i, '').trim();
    const link = e.cell && e.cell.links.find((l) => /^mailto:/i.test(l));
    const fromLink = link ? decodeMailto(link) : null;
    const textOk = RE_EMAIL.test(fromText);
    const linkOk = fromLink !== null && RE_EMAIL.test(fromLink);
    if (textOk && linkOk && fromText.toLowerCase() !== fromLink.toLowerCase()) {
      diag.add('E221', where(e.addr), `текст «${preview(fromText)}», гиперссылка «${preview(fromLink)}»`);
    } else if (linkOk) {
      meta.publishermbox = fromLink;
    } else if (textOk) {
      meta.publishermbox = fromText;
    } else {
      diag.add('E212', where(e.addr), `«${preview(e.text)}»`);
    }
  }
  e = val('format');
  if (e) {
    const fmt = e.text.toLowerCase();
    if (fmt === 'csv' || fmt === 'xml' || fmt === 'json') {
      meta.format = fmt;
      if (fmt !== opts.format) {
        diag.add('E215', where(e.addr), `в паспорте ${fmt.toUpperCase()}, выбран экспорт ${String(opts.format).toUpperCase()}`);
      }
    } else {
      diag.add('E214', where(e.addr), `«${preview(e.text)}»`);
    }
  }
  for (const id of ['created', 'modified', 'valid']) {
    e = val(id);
    if (!e) continue;
    const ymd = readDate(e, where, diag);
    if (ymd) {
      dates[id] = ymd;
      meta[id] = ymdCompact(ymd);
    }
  }
  if (dates.created && dates.modified && ymdCompare(dates.created, dates.modified) > 0) {
    diag.add('E210', where(f.modified.addr, 'created ≤ modified'), `${fmtDate(dates.created)} (${f.created.addr}) позже ${fmtDate(dates.modified)} (${f.modified.addr})`);
  }
  if (dates.modified && dates.valid && ymdCompare(dates.modified, dates.valid) >= 0) {
    const rel = ymdCompare(dates.modified, dates.valid) === 0 ? 'равна дате' : 'раньше даты';
    diag.add('E211', where(f.valid.addr, 'modified < valid'), `${fmtDate(dates.valid)} (${f.valid.addr}) ${rel} последнего изменения ${fmtDate(dates.modified)} (${f.modified.addr})`);
  }
  e = val('subject');
  if (e) {
    const parts = e.text.split(',').map((s) => s.trim());
    const words = parts.filter((s) => s !== '');
    if (words.length !== parts.length) diag.add('W220', where(e.addr));
    if (words.length === 0) diag.add('E216', where(e.addr));
    else meta.subject = words.join(',');
  }
  e = val('standardversion');
  if (e) {
    const text = e.text;
    const link = e.cell && e.cell.links.find((l) => /^https?:\/\//i.test(l));
    const settingUrl = (opts.standardUrl || '').trim();
    if (/^https?:\/\/\S+$/i.test(text)) {
      meta.standardversion = text;
    } else {
      const m = /(?:^|[^\d.])(\d+)(?:[.,](\d+))?\s*$/.exec(text);
      const version = m ? m[1] + '.' + (m[2] || '0') : null;
      if (version !== SUPPORTED_STANDARD) {
        diag.add('E217', where(e.addr), `«${preview(text)}»; конвертер формирует комплект по версии ${SUPPORTED_STANDARD}`);
      } else if (settingUrl) {
        meta.standardversion = settingUrl;
      } else if (link) {
        meta.standardversion = link;
      } else if (opts.scenario === 'parser') {
        diag.add('E218', { rule: 'Параметры: URL версии методических рекомендаций' }, 'для импорта через HTML-парсер значение standardversion должно быть ссылкой');
      } else {
        meta.standardversion = SUPPORTED_STANDARD;
      }
    }
  }
  if ((opts.standardUrl || '').trim() && !/^https?:\/\/\S+$/i.test(opts.standardUrl.trim())) {
    diag.add('E218', { rule: 'Параметры: URL версии методических рекомендаций' }, `«${preview(opts.standardUrl)}» не является HTTP(S) URL`);
    delete meta.standardversion;
  }
  return { meta, dates };
}

/** Адрес из цели гиперссылки mailto:адрес?параметры. */
function decodeMailto(link) {
  const raw = String(link).replace(/^mailto:/i, '').split('?')[0].trim();
  try {
    return decodeURIComponent(raw);
  } catch (e) {
    return raw;
  }
}

function fmtDate(ymd) {
  const p = (n, w) => String(n).padStart(w, '0');
  return `${p(ymd[2], 2)}.${p(ymd[1], 2)}.${p(ymd[0], 4)}`;
}

module.exports = { PASSPORT_FIELDS, SUPPORTED_STANDARD, readPassportSheet, validatePassport, isValidPhone, RE_IDENTIFIER, RE_EMAIL, preview };
