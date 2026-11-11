'use strict';
/**
 * Чтение книг OpenDocument Spreadsheet (ODS).
 *
 * Разбирается content.xml: листы и их видимость, скрытые строки и столбцы,
 * объединения, типизированные значения, формулы, гиперссылки.
 * Значения дат берутся из office:date-value без пересчёта через часовой пояс.
 */

const { unzipSync, strFromU8 } = require('fflate');
const { SaxesParser } = require('saxes');
const { SheetModel } = require('./sheet-model');
const { formatNumber, odsDateToValue, odsTimeToValue, normalizeNewlines } = require('./values');

const NS = {
  office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
  table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
  text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
  style: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
  draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
  xlink: 'http://www.w3.org/1999/xlink',
  calcext: 'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0',
};

const MAX_COLS = 16384;
const MAX_ROWS = 1048576;
/** Предел числа ячеек, создаваемых одной повторяющейся строкой: защита от «архивной бомбы» в content.xml. */
const MAX_REPEAT_FILL = 5000000;

/**
 * Константы TRUE()/FALSE() LibreOffice записывает как формулы: это способ хранения
 * логического значения, а не вычисление, поэтому формулой они не считаются.
 */
function isRealFormula(f) {
  if (f === undefined) return false;
  return !/^\s*(?:of:|oooc:)?=?\s*(?:TRUE|FALSE)\s*\(\s*\)\s*$/i.test(f);
}

class OdsError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // 'password' | 'corrupt'
  }
}

function attr(tag, uri, local) {
  for (const key in tag.attributes) {
    const a = tag.attributes[key];
    if (a.local === local && a.uri === uri) return a.value;
  }
  return undefined;
}

function intAttr(tag, uri, local, max) {
  const v = attr(tag, uri, local);
  if (v === undefined) return 1;
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, max);
}

/**
 * @param {Buffer} buf содержимое файла .ods
 * @returns {{sheets: {name:string, hidden:boolean, model:SheetModel}[]}}
 */
function readOds(buf) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
      filter: (f) => f.name === 'content.xml' || f.name === 'META-INF/manifest.xml',
    });
  } catch (e) {
    throw new OdsError('corrupt', 'архив книги не читается (' + e.message + ')');
  }
  const manifest = files['META-INF/manifest.xml'];
  if (manifest && /encryption-data/.test(strFromU8(manifest))) {
    throw new OdsError('password', 'книга ODS зашифрована');
  }
  const content = files['content.xml'];
  if (!content) throw new OdsError('corrupt', 'в книге отсутствует content.xml');

  const xml = Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('utf8');
  const parser = new SaxesParser({ xmlns: true, position: false });

  const tableStyles = new Map(); // имя стиля листа → display
  let currentStyle = null;
  const sheets = [];
  let sheet = null; // { name, hidden, model }
  let tableDepth = 0; // вложенные таблицы внутри ячеек не поддерживаются и игнорируются
  let row = 0;
  let col = 0;
  let colCursor = 0; // для table:table-column
  let inRow = false;
  let rowRepeat = 1;
  let rowHidden = false;
  let rowCells = null; // [{c, n, cell}]
  let cell = null; // текущая ячейка
  let ignoreDepth = 0; // содержимое комментариев и графических объектов
  let para = null; // текущий абзац: { text }

  function startCell(tag, covered) {
    cell = {
      covered,
      repeat: intAttr(tag, NS.table, 'number-columns-repeated', MAX_COLS),
      colSpan: intAttr(tag, NS.table, 'number-columns-spanned', MAX_COLS),
      rowSpan: intAttr(tag, NS.table, 'number-rows-spanned', MAX_ROWS),
      type: attr(tag, NS.office, 'value-type'),
      calcType: attr(tag, NS.calcext, 'value-type'),
      value: attr(tag, NS.office, 'value'),
      dateValue: attr(tag, NS.office, 'date-value'),
      timeValue: attr(tag, NS.office, 'time-value'),
      boolValue: attr(tag, NS.office, 'boolean-value'),
      stringValue: attr(tag, NS.office, 'string-value'),
      formula: isRealFormula(attr(tag, NS.table, 'formula')),
      paragraphs: [],
      links: [],
    };
  }

  function finishCell() {
    const c = cell;
    cell = null;
    const out = buildCell(c);
    if (!c.covered && (c.colSpan > 1 || c.rowSpan > 1)) {
      sheet.model.merges.push({ r1: row, c1: col, r2: row + c.rowSpan - 1, c2: col + c.colSpan - 1 });
    }
    if (out) rowCells.push({ c: col, n: c.repeat, cell: out });
    col += c.repeat;
  }

  function buildCell(c) {
    const text = normalizeNewlines(c.paragraphs.join('\n'));
    const base = { formula: c.formula, links: c.links };
    if (c.calcType === 'error') {
      return Object.assign(base, { t: 'e', text: text || '#ERR' });
    }
    switch (c.type) {
      case 'float':
      case 'percentage':
      case 'currency': {
        const n = Number(c.value);
        const s = formatNumber(n);
        if (s === null) return Object.assign(base, { t: 'n', text: String(c.value), invalid: true });
        return Object.assign(base, { t: 'n', text: s, num: n });
      }
      case 'date': {
        const v = odsDateToValue(c.dateValue);
        if (!v) return Object.assign(base, { t: 'd', text: String(c.dateValue || text), invalid: true });
        return Object.assign(base, { t: 'd', text: v.text, kind: v.kind, ymd: v.ymd });
      }
      case 'time': {
        const v = odsTimeToValue(c.timeValue);
        if (!v) return Object.assign(base, { t: 'd', text: String(c.timeValue || text), invalid: true });
        return Object.assign(base, { t: 'd', text: v.text, kind: v.kind });
      }
      case 'boolean':
        return Object.assign(base, { t: 'b', text: c.boolValue === 'true' ? 'true' : 'false' });
      default: {
        const s = c.stringValue !== undefined ? normalizeNewlines(c.stringValue) : text;
        if (s === '' && !c.formula) return null;
        return Object.assign(base, { t: 's', text: s });
      }
    }
  }

  function finishRow() {
    inRow = false;
    if (rowCells.length > 0) {
      let width = 0;
      for (const rc of rowCells) width += rc.n;
      if (rowRepeat * width > MAX_REPEAT_FILL) {
        throw new OdsError('corrupt', `лист «${sheet.name}», строка ${row + 1}: повторяющийся диапазон слишком велик (${rowRepeat} × ${width} ячеек)`);
      }
      for (let i = 0; i < rowRepeat; i++) {
        for (const rc of rowCells) {
          for (let k = 0; k < rc.n; k++) sheet.model.set(row + i, rc.c + k, rc.cell);
        }
      }
    }
    if (rowHidden) sheet.model.hiddenRows.push([row, row + rowRepeat - 1]);
    row += rowRepeat;
    rowCells = null;
  }

  parser.on('error', (e) => {
    throw new OdsError('corrupt', 'content.xml не является корректным XML (' + e.message + ')');
  });

  parser.on('opentag', (tag) => {
    const uri = tag.uri;
    const name = tag.local;
    if (ignoreDepth > 0) {
      ignoreDepth++;
      return;
    }
    if (uri === NS.style) {
      if (name === 'style') {
        currentStyle = attr(tag, NS.style, 'family') === 'table' ? attr(tag, NS.style, 'name') : null;
      } else if (name === 'table-properties' && currentStyle) {
        tableStyles.set(currentStyle, attr(tag, NS.table, 'display'));
      }
      return;
    }
    if (uri === NS.table) {
      if (name === 'table') {
        tableDepth++;
        if (tableDepth === 1) {
          const styleName = attr(tag, NS.table, 'style-name');
          sheet = {
            name: attr(tag, NS.table, 'name') || 'Лист' + (sheets.length + 1),
            hidden: tableStyles.get(styleName) === 'false',
            model: null,
          };
          sheet.model = new SheetModel(sheet.name);
          row = 0;
          colCursor = 0;
        }
        return;
      }
      if (tableDepth !== 1 || !sheet) return;
      if (name === 'table-column' && !inRow) {
        const n = intAttr(tag, NS.table, 'number-columns-repeated', MAX_COLS);
        const vis = attr(tag, NS.table, 'visibility');
        if (vis && vis !== 'visible') sheet.model.hiddenCols.push([colCursor, colCursor + n - 1]);
        colCursor += n;
      } else if (name === 'table-row') {
        inRow = true;
        rowRepeat = intAttr(tag, NS.table, 'number-rows-repeated', MAX_ROWS);
        const vis = attr(tag, NS.table, 'visibility');
        rowHidden = !!vis && vis !== 'visible';
        rowCells = [];
        col = 0;
      } else if (inRow && !cell && (name === 'table-cell' || name === 'covered-table-cell')) {
        startCell(tag, name === 'covered-table-cell');
      }
      return;
    }
    if (!cell) return;
    if (uri === NS.office && name === 'annotation') {
      ignoreDepth = 1;
      return;
    }
    if (uri === NS.draw) {
      ignoreDepth = 1;
      return;
    }
    if (uri === NS.text) {
      if (name === 'p' || name === 'h') {
        para = { text: '' };
      } else if (para) {
        if (name === 's') {
          const n = Math.min(parseInt(attr(tag, NS.text, 'c') || '1', 10) || 1, 1000000);
          para.text += ' '.repeat(n);
        } else if (name === 'tab') {
          para.text += '\t';
        } else if (name === 'line-break') {
          para.text += '\n';
        } else if (name === 'a') {
          const href = attr(tag, NS.xlink, 'href');
          if (href) cell.links.push(href);
        }
      }
    }
  });

  parser.on('closetag', (tag) => {
    if (ignoreDepth > 0) {
      ignoreDepth--;
      return;
    }
    const uri = tag.uri;
    const name = tag.local;
    if (uri === NS.style) {
      if (name === 'style') currentStyle = null;
      return;
    }
    if (uri === NS.table) {
      if (name === 'table') {
        if (tableDepth === 1 && sheet) {
          sheets.push(sheet);
          sheet = null;
        }
        tableDepth--;
        return;
      }
      if (tableDepth !== 1 || !sheet) return;
      if (name === 'table-row' && inRow) finishRow();
      else if (cell && (name === 'table-cell' || name === 'covered-table-cell')) finishCell();
      return;
    }
    if (cell && uri === NS.text && (name === 'p' || name === 'h') && para) {
      cell.paragraphs.push(para.text);
      para = null;
    }
  });

  parser.on('text', (text) => {
    // Текст абзаца переносится без изменений — так же, как его читает LibreOffice Calc:
    // пробелы по краям и переводы строк внутри значения сохраняются.
    if (para && ignoreDepth === 0) para.text += text;
  });

  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof OdsError) throw e;
    throw new OdsError('corrupt', 'content.xml не читается (' + e.message + ')');
  }
  if (sheets.length === 0) throw new OdsError('corrupt', 'в книге нет листов');
  return { sheets };
}

module.exports = { readOds, OdsError };
