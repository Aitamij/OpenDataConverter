'use strict';
/**
 * Шаблоны набора данных.
 *
 * Шаблон описывает поля набора для одного формата конвертации. Набор данных содержит
 * только строку заголовков и записи, а наименования, описания и имена полей в файлах
 * набора и структуры всегда берутся из шаблона этого формата.
 *
 * Шаблон — таблица: столбец соответствует столбцу набора данных, строки — характеристики поля:
 *
 *   CSV    1 — russian description, 2 — english description
 *   JSON   1 — имя свойства, 2 — title, 3 — description
 *   XML    1 — name элемента xs:element, 2 — xs:documentation xml:lang="ru",
 *          3 — xs:documentation xml:lang="en"
 *
 * В задании и в настройках шаблон хранится матрицей строк: templates.csv = [[…ru], […en]].
 * Шаблон считается заданным, если в нём есть хотя бы один столбец с непустой ячейкой.
 *
 * Книга шаблона (ODS, XLS, XLSX) повторяет эту таблицу: лист называется CSV, JSON или XML,
 * столбец A — первое поле. Подписей строк в книге нет, поэтому шаблон CSV можно загрузить
 * и из книги набора данных прежнего вида (строка 1 — заголовки, строка 2 — описания).
 */

const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { openWorkbook, suitableSheets, BookError } = require('./workbook');
const { normalizeHeader, cellAddr, colName } = require('./values');
const { fieldIds, findInvalidXmlChar } = require('./serialize');

const TEMPLATE_FORMATS = ['csv', 'json', 'xml'];
const FORMAT_TITLE = { csv: 'CSV', json: 'JSON', xml: 'XML' };
/** Наибольшее число полей шаблона: ограничение редактора и настроек. */
const MAX_TEMPLATE_FIELDS = 500;
const MAX_CELL_LENGTH = 2000;

/**
 * Строки шаблона по форматам.
 *   key   — роль строки: name (имя поля), title (русское наименование), description (английское описание)
 *   label — подпись строки в редакторе
 */
const TEMPLATE_ROWS = {
  csv: [
    { key: 'title', label: 'russian description', hint: 'Русское наименование поля: заголовок столбца в файле набора и в структуре' },
    { key: 'description', label: 'english description', hint: 'Английское описание поля в структуре' },
  ],
  json: [
    { key: 'name', label: 'имя', hint: 'Имя свойства в файле набора и в JSON Schema. Пусто — f001, f002…' },
    { key: 'title', label: 'title', hint: 'Русское наименование поля' },
    { key: 'description', label: 'description', hint: 'Английское описание поля' },
  ],
  xml: [
    { key: 'name', label: 'name', hint: 'Имя элемента: <xs:element name="…">. Пусто — f001, f002…' },
    { key: 'title', label: 'xs:documentation xml:lang="ru"', hint: 'Русское наименование поля' },
    { key: 'description', label: 'xs:documentation xml:lang="en"', hint: 'Английское описание поля' },
  ],
};

/** Имя элемента XML: буква или «_», далее буквы, цифры, «.», «-», «_» (подмножество NCName). */
const RE_XML_NAME = /^[\p{L}_][\p{L}\p{N}._-]*$/u;
// Управляющие символы в имени свойства JSON не допускаются.
// eslint-disable-next-line no-control-regex
const RE_CONTROL = /[\u0000-\u001F\u007F]/;
const RE_INTEGER_KEY = /^(0|[1-9]\d*)$/;

const rowIndexOf = (format, key) => TEMPLATE_ROWS[format].findIndex((row) => row.key === key);

/** Приведение одного шаблона к матрице строк одинаковой длины без пустых столбцов в конце; ячейки — без крайних пробелов. */
function normalizeTemplate(format, raw) {
  const nrows = TEMPLATE_ROWS[format].length;
  const source = Array.isArray(raw) ? raw : raw && Array.isArray(raw.rows) ? raw.rows : [];
  const rows = [];
  let ncols = 0;
  for (let r = 0; r < nrows; r++) {
    const row = Array.isArray(source[r]) ? source[r].slice(0, MAX_TEMPLATE_FIELDS) : [];
    // Пробелы по краям ячейки не значимы: они отбрасываются без замечаний.
    const cells = row.map((v) => (v == null ? '' : String(v).replace(/\r\n?/g, '\n').trim().slice(0, MAX_CELL_LENGTH)));
    for (let c = cells.length - 1; c >= 0; c--) {
      if (cells[c].trim() !== '') {
        ncols = Math.max(ncols, c + 1);
        break;
      }
    }
    rows.push(cells);
  }
  return rows.map((cells) => {
    const out = cells.slice(0, ncols);
    while (out.length < ncols) out.push('');
    return out;
  });
}

/** Шаблоны всех форматов в полном виде: { csv, json, xml }, незаданный шаблон — строки нулевой длины. */
function normalizeTemplates(raw) {
  const out = {};
  for (const format of TEMPLATE_FORMATS) out[format] = normalizeTemplate(format, raw && raw[format]);
  return out;
}

const templateFieldCount = (matrix) => (matrix && matrix[0] ? matrix[0].length : 0);
const isTemplateSet = (matrix) => templateFieldCount(matrix) > 0;
/** Форматы с заданными шаблонами в порядке CSV, XML, JSON — в этом порядке записываются файлы. */
const templateFormats = (templates, order = ['csv', 'xml', 'json']) => order.filter((format) => isTemplateSet(templates[format]));

/**
 * Проверка шаблона и построение описания полей формата.
 *
 * @param {'csv'|'json'|'xml'} format
 * @param {string[][]} matrix строки шаблона (см. normalizeTemplate)
 * @param {import('./diagnostics').Diagnostics} diag
 * @returns {{format:string, ncols:number, ids:string[], headers:string[], descriptions:string[], defaultIds:number}|null}
 *   ids — имена полей XML и JSON (для CSV — условные f001…), headers — русские наименования,
 *   descriptions — английские описания; defaultIds — сколько имён подставлено по умолчанию.
 *   null — шаблон не задан.
 */
function validateTemplate(format, matrix, diag) {
  const ncols = templateFieldCount(matrix);
  if (ncols === 0) return null;
  const title = FORMAT_TITLE[format];
  const where = (r, c) => ({ book: 'Шаблон набора данных', sheet: title, cell: cellAddr(r, c) });
  const rTitle = rowIndexOf(format, 'title');
  const rDesc = rowIndexOf(format, 'description');
  const rName = rowIndexOf(format, 'name');

  const headers = [];
  const descriptions = [];
  const firstByNorm = new Map();
  for (let c = 0; c < ncols; c++) {
    const raw = matrix[rTitle][c];
    const text = raw.replace(/\s+/g, ' ').trim();
    headers.push(text);
    const norm = normalizeHeader(text);
    if (norm === '') {
      diag.add('E602', where(rTitle, c), `поле ${c + 1} (столбец ${colName(c)} набора данных)`);
    } else if (firstByNorm.has(norm)) {
      diag.add('E603', where(rTitle, c), `«${text}» совпадает с наименованием в ${cellAddr(rTitle, firstByNorm.get(norm))}`);
    } else {
      firstByNorm.set(norm, c);
      if (raw !== text) diag.add('W612', where(rTitle, c), `«${text}»`);
    }
    const desc = matrix[rDesc][c].trim();
    descriptions.push(desc);
    if (desc === '') diag.add('E604', where(rDesc, c), `поле «${text || c + 1}»`);
    if (format === 'xml') {
      for (const [r, value] of [[rTitle, text], [rDesc, desc]]) {
        const cp = findInvalidXmlChar(value);
        if (cp !== null) diag.add('E116', where(r, c), `символ U+${cp.toString(16).toUpperCase().padStart(4, '0')} нельзя записать в XML 1.0`);
      }
    }
  }

  // Имена полей: заданные в шаблоне, для пустых ячеек — f001, f002…
  const defaults = fieldIds(ncols);
  const ids = [];
  let defaultIds = 0;
  if (rName < 0) {
    ids.push(...defaults);
  } else {
    const firstByName = new Map();
    for (let c = 0; c < ncols; c++) {
      let name = matrix[rName][c].trim();
      if (name === '') {
        name = defaults[c];
        defaultIds++;
      } else if (format === 'xml' && (!RE_XML_NAME.test(name) || /^xml/i.test(name))) {
        diag.add('E605', where(rName, c), `«${name}»: имя элемента XML начинается с буквы или «_», содержит только буквы, цифры, «.», «-», «_» и не начинается с «xml»`);
      } else if (format === 'json' && RE_CONTROL.test(name)) {
        diag.add('E605', where(rName, c), `«${name.replace(RE_CONTROL, '?')}»: имя свойства JSON содержит управляющий символ`);
      } else if (format === 'json' && (RE_INTEGER_KEY.test(name) || name === '__proto__')) {
        // Свойства с именами-числами программы чтения JSON переставляют в начало объекта:
        // порядок полей записи перестал бы совпадать с порядком столбцов набора.
        diag.add('E605', where(rName, c), `«${name}»: имя свойства JSON не может быть целым числом или «__proto__»`);
      }
      if (firstByName.has(name)) {
        diag.add('E606', where(rName, c), `«${name}» совпадает с именем поля ${firstByName.get(name) + 1} (${cellAddr(rName, firstByName.get(name))})`);
      } else {
        firstByName.set(name, c);
      }
      ids.push(name);
    }
  }
  return { format, ncols, ids, headers, descriptions, defaultIds };
}

/**
 * Сопоставление набора данных с шаблонами.
 *
 * Число столбцов набора должно совпадать с числом полей каждого шаблона. Заголовки набора
 * сверяются с русскими наименованиями шаблонов: расхождение — предупреждение, в файлы идут
 * наименования шаблона. Если формируется несколько форматов и русские наименования в их
 * шаблонах различаются, заголовки набора не сверяются: для каждого формата берутся
 * наименования его шаблона, об этом выводится предупреждение.
 *
 * @param {object} dataset результат readDatasetSheet
 * @param {object[]} specs описания полей форматов (validateTemplate)
 * @param {object} ctx { diag, book, sheet }
 * @returns {Object<string, object>} наборы для сериализации по форматам: { csv: {…}, … }
 */
function applyTemplates(dataset, specs, ctx) {
  const { diag } = ctx;
  const where = (cell, rule) => ({ book: ctx.book, sheet: ctx.sheet, cell, rule });
  const views = {};
  const fitting = [];
  for (const spec of specs) {
    if (spec.ncols !== dataset.ncols) {
      diag.add('E607', where('', `шаблон ${FORMAT_TITLE[spec.format]}`), `в наборе данных столбцов ${dataset.ncols} (A–${colName(dataset.ncols - 1)}), в шаблоне ${FORMAT_TITLE[spec.format]} полей ${spec.ncols}`);
      continue;
    }
    fitting.push(spec);
    views[spec.format] = {
      format: spec.format,
      ncols: dataset.ncols,
      rows: dataset.rows,
      rowNumbers: dataset.rowNumbers,
      ids: spec.ids,
      headers: spec.headers,
      descriptions: spec.descriptions,
    };
  }
  if (fitting.length === 0) return views;

  const norm = (spec) => spec.headers.map(normalizeHeader);
  const first = norm(fitting[0]);
  const differing = [];
  for (let c = 0; c < dataset.ncols; c++) {
    if (fitting.some((spec) => normalizeHeader(spec.headers[c]) !== first[c])) differing.push(c);
  }
  const titles = fitting.map((spec) => FORMAT_TITLE[spec.format]).join(', ');
  if (differing.length > 0) {
    // Наименования в шаблонах разные: сверять заголовки набора не с чем.
    const sample = differing.slice(0, 5).map((c) => `${colName(c)}: ${fitting.map((spec) => `${FORMAT_TITLE[spec.format]} «${spec.headers[c]}»`).join(', ')}`).join('; ');
    diag.add(
      'W611',
      where('', `шаблоны ${titles}`),
      `различаются наименования полей — ${differing.length} из ${dataset.ncols} (${sample}${differing.length > 5 ? '; …' : ''}); заголовки набора данных с шаблонами не сверялись`
    );
    return views;
  }
  const what = fitting.length > 1 ? `шаблонов ${titles}` : `шаблона ${titles}`;
  for (let c = 0; c < dataset.ncols; c++) {
    if (normalizeHeader(dataset.headers[c]) !== first[c]) {
      const own = dataset.headers[c].replace(/\s+/g, ' ').trim();
      diag.add('W610', where(cellAddr(0, c)), `в наборе данных ${own === '' ? 'заголовок пуст' : `«${own}»`}, в файлы записано «${fitting[0].headers[c]}» из ${what}`);
    }
  }
  return views;
}

// ── Книга шаблона ────────────────────────────────────────────────────────

/** Строки шаблона с листа книги: первые строки листа, столбцы — до последней непустой ячейки. */
function matrixFromSheet(format, model) {
  const nrows = TEMPLATE_ROWS[format].length;
  const rows = [];
  for (let r = 0; r < nrows; r++) {
    const row = [];
    for (const [c, cell] of model.rowCells(r)) {
      if (c >= MAX_TEMPLATE_FIELDS) break;
      while (row.length < c) row.push('');
      row.push(cell.text);
    }
    rows.push(row);
  }
  return normalizeTemplate(format, rows);
}

/**
 * Чтение шаблонов из книги.
 *
 * Листы с именами CSV, JSON и XML читаются как шаблоны этих форматов. Если таких листов нет,
 * единственный подходящий лист (или лист sheet) читается как шаблон формата fallbackFormat.
 *
 * @param {string} filePath
 * @param {object} [opts] { fallbackFormat, sheet }
 * @returns {{ok:boolean, fileName:string, templates?:object, loaded?:string[], sheets?:string[], error?:{code:string,message:string}}}
 *   templates содержит только прочитанные форматы; sheets — подходящие листы, если нужен выбор листа.
 */
function readTemplateBook(filePath, opts = {}) {
  const fileName = path.basename(filePath);
  const fail = (code, message, extra) => Object.assign({ ok: false, fileName, error: { code, message: `«${fileName}»: ${message}` } }, extra);
  let book;
  try {
    book = openWorkbook(filePath);
  } catch (e) {
    if (e instanceof BookError) return { ok: false, fileName, error: { code: e.code, message: e.message } };
    return fail('E105', e.message);
  }
  const visible = book.sheets.filter((s) => s.visible && !s.empty);
  const templates = {};
  const loaded = [];
  for (const format of TEMPLATE_FORMATS) {
    const sheet = visible.find((s) => s.name.trim().toLowerCase() === format);
    if (!sheet) continue;
    const matrix = matrixFromSheet(format, book.getSheet(sheet.name));
    if (isTemplateSet(matrix)) {
      templates[format] = matrix;
      loaded.push(format);
    }
  }
  if (loaded.length === 0) {
    const format = TEMPLATE_FORMATS.includes(opts.fallbackFormat) ? opts.fallbackFormat : 'csv';
    const suitable = suitableSheets(book);
    let sheetName = opts.sheet && suitable.includes(opts.sheet) ? opts.sheet : '';
    if (!sheetName) {
      if (suitable.length === 0) return fail('E108', 'в книге нет видимых листов с данными');
      // Несколько листов без имён форматов: читается первый, остальные перечисляются в сообщении.
      sheetName = suitable[0];
    }
    const matrix = matrixFromSheet(format, book.getSheet(sheetName));
    if (!isTemplateSet(matrix)) return fail('E608', `на листе «${sheetName}» первые строки пусты`);
    templates[format] = matrix;
    loaded.push(format);
    return { ok: true, fileName, templates, loaded, sheet: sheetName, otherSheets: suitable.filter((n) => n !== sheetName), named: false };
  }
  return { ok: true, fileName, templates, loaded, named: true };
}

const BOOK_TYPES = { xlsx: 'xlsx', xls: 'biff8', ods: 'ods' };

/**
 * Запись заданных шаблонов в книгу: по листу на формат (CSV, JSON, XML), все ячейки — текст.
 * Формат книги определяется расширением файла: .xlsx, .xls или .ods.
 * @returns {{ok:boolean, path?:string, saved?:string[], error?:string}}
 */
function writeTemplateBook(filePath, rawTemplates) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (!BOOK_TYPES[ext]) return { ok: false, error: `расширение «.${ext || '(нет)'}» не поддерживается: выберите XLSX, XLS или ODS` };
  const templates = normalizeTemplates(rawTemplates);
  const saved = TEMPLATE_FORMATS.filter((format) => isTemplateSet(templates[format]));
  if (saved.length === 0) return { ok: false, error: 'ни один шаблон не заполнен' };
  const wb = XLSX.utils.book_new();
  for (const format of saved) {
    const ws = {};
    const matrix = templates[format];
    const ncols = templateFieldCount(matrix);
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < ncols; c++) {
        if (matrix[r][c] !== '') ws[XLSX.utils.encode_cell({ r, c })] = { t: 's', v: matrix[r][c], z: '@' };
      }
    }
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: matrix.length - 1, c: ncols - 1 } });
    ws['!cols'] = Array.from({ length: ncols }, () => ({ wch: 28 }));
    XLSX.utils.book_append_sheet(wb, ws, FORMAT_TITLE[format]);
  }
  try {
    const data = XLSX.write(wb, { bookType: BOOK_TYPES[ext], type: 'buffer', compression: true });
    fs.writeFileSync(filePath, data);
  } catch (e) {
    return { ok: false, error: e.code || e.message };
  }
  return { ok: true, path: filePath, saved };
}

module.exports = {
  TEMPLATE_FORMATS,
  TEMPLATE_ROWS,
  FORMAT_TITLE,
  MAX_TEMPLATE_FIELDS,
  normalizeTemplate,
  normalizeTemplates,
  templateFieldCount,
  isTemplateSet,
  templateFormats,
  validateTemplate,
  applyTemplates,
  readTemplateBook,
  writeTemplateBook,
};
