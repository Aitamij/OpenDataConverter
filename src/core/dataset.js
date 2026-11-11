'use strict';
/**
 * Разбор листа набора данных (раздел 2 ТЗ).
 *
 * Строка 1 — русские заголовки, строка 2 — английские описания тех же столбцов,
 * записи начинаются со строки 3. Все поля описываются как string.
 */

const { normalizeHeader, cellAddr, colName, colIndex } = require('./values');
const { checkSheetStructure } = require('./sheet-checks');

/**
 * Разбор настройки текстовых столбцов.
 * Элементы разделяются запятой, точкой с запятой или переводом строки.
 * Элемент из 1–3 латинских букв — буква столбца (G, AB); иначе — фрагмент заголовка.
 */
function parseTextColumnsSpec(spec) {
  const items = String(spec || '')
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  return items.map((item) => {
    if (/^[A-Za-z]{1,3}$/.test(item)) return { kind: 'letter', col: colIndex(item), text: item.toUpperCase() };
    return { kind: 'header', norm: normalizeHeader(item), text: item };
  });
}

/**
 * @param {import('./sheet-model').SheetModel} model
 * @param {object} ctx { diag, book, sheet }
 * @param {object} opts { textColumns: string }
 * @returns {{headers:string[], descriptions:string[], rows:string[][], rowNumbers:number[], ncols:number}|null}
 */
function readDatasetSheet(model, ctx, opts) {
  const { diag } = ctx;
  const where = (cell, rule) => ({ book: ctx.book, sheet: ctx.sheet, cell, rule });
  checkSheetStructure(model, ctx);

  // Число столбцов определяется последним непустым заголовком строки 1.
  let ncols = 0;
  for (const [c, cell] of model.rowCells(0)) {
    if (normalizeHeader(cell.text) !== '') ncols = Math.max(ncols, c + 1);
  }
  if (ncols === 0 || model.lastRow < 1) {
    diag.add('E312', where('', 'строки 1 и 2'));
    if (ncols === 0) return null;
  }

  const headers = [];
  const descriptions = [];
  const firstByNorm = new Map();
  for (let c = 0; c < ncols; c++) {
    const hCell = model.get(0, c);
    const hText = hCell ? hCell.text : '';
    const norm = normalizeHeader(hText);
    headers.push(hText);
    if (norm === '') {
      diag.add('E301', where(cellAddr(0, c)));
    } else if (firstByNorm.has(norm)) {
      diag.add('E302', where(cellAddr(0, c)), `«${hText.trim()}» совпадает с заголовком в ${cellAddr(0, firstByNorm.get(norm))}`);
    } else {
      firstByNorm.set(norm, c);
      if (hText !== hText.trim() || /[\r\n]/.test(hText)) diag.add('W309', where(cellAddr(0, c)), `«${hText.trim().replace(/\s+/g, ' ')}»`);
    }
    const dCell = model.get(1, c);
    const dText = dCell ? dCell.text : '';
    descriptions.push(dText);
    if (dText.trim() === '') diag.add('E303', where(cellAddr(1, c)), `столбец «${hText.trim()}»`);
  }

  // Текстовые столбцы.
  const textCols = new Set();
  for (const item of parseTextColumnsSpec(opts.textColumns)) {
    if (item.kind === 'letter') {
      if (item.col >= 0 && item.col < ncols) textCols.add(item.col);
      else diag.add('W310', { rule: 'Параметры: текстовые столбцы' }, `столбец ${item.text} находится за пределами шапки (A–${colName(ncols - 1)})`);
    } else {
      for (let c = 0; c < ncols; c++) {
        if (item.norm !== '' && normalizeHeader(headers[c]).includes(item.norm)) textCols.add(c);
      }
    }
  }

  const rows = [];
  const rowNumbers = [];
  const emptyRowsInside = [];
  for (let r = 0; r <= model.lastRow; r++) {
    const cells = model.rowCells(r);
    let hasInside = false;
    for (const [c, cell] of cells) {
      if (c >= ncols) {
        if (cell.text.trim() !== '') diag.add('E304', where(cellAddr(r, c)), `«${short(cell.text)}»`);
      } else {
        hasInside = true;
      }
    }
    if (r < 2) continue;
    if (!hasInside) {
      emptyRowsInside.push(r);
      continue;
    }
    const record = new Array(ncols).fill('');
    for (const [c, cell] of cells) {
      if (c >= ncols) continue;
      record[c] = cell.text;
      if (textCols.has(c) && cell.t !== 's') {
        diag.add('E306', where(cellAddr(r, c)), `в столбце «${headers[c].trim()}» значение ${cell.text} сохранено не как текст`);
      } else if (cell.t === 'n' && typeof cell.num === 'number' && Math.abs(cell.num) >= 1e15) {
        // Табличные редакторы хранят не более 15 значащих цифр: длинный код, введённый числом, уже мог быть округлён.
        diag.add('W313', where(cellAddr(r, c)), `в столбце «${headers[c].trim()}» число ${cell.text}`);
      }
    }
    rows.push(record);
    rowNumbers.push(r);
  }
  const lastRecordRow = rowNumbers.length ? rowNumbers[rowNumbers.length - 1] : -1;
  for (const r of emptyRowsInside) {
    if (r < lastRecordRow) diag.add('W305', where(`${r + 1}:${r + 1}`), `строка ${r + 1}`);
  }

  return { headers, descriptions, rows, rowNumbers, ncols, textColumns: Array.from(textCols).sort((a, b) => a - b) };
}

function short(s) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > 40 ? t.slice(0, 37) + '…' : t;
}

module.exports = { readDatasetSheet, parseTextColumnsSpec };
