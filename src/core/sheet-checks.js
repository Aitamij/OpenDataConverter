'use strict';
/**
 * Общие проверки листа: объединения, скрытые строки и столбцы с данными,
 * формулы, ошибки ячеек (раздел 2 ТЗ). Любое из этих состояний блокирует экспорт.
 */

const { cellAddr, colName } = require('./values');
const { inRanges } = require('./sheet-model');

function checkSheetStructure(model, ctx) {
  const { diag } = ctx;
  const where = (cell) => ({ book: ctx.book, sheet: ctx.sheet, cell });
  if (model.isEmpty) return;

  for (const m of model.merges) {
    if (m.r1 > model.lastRow || m.c1 > model.lastCol) continue; // объединение вне используемого диапазона
    diag.add('E110', where(cellAddr(m.r1, m.c1) + ':' + cellAddr(m.r2, m.c2)));
  }

  const usedCols = new Set();
  for (const r of model.rowIndexes()) {
    const cells = model.rowCells(r);
    if (cells.length === 0) continue;
    if (inRanges(model.hiddenRows, r)) {
      diag.add('E111', where(`${r + 1}:${r + 1}`), `строка ${r + 1}`);
    }
    for (const [c, cell] of cells) {
      usedCols.add(c);
      const addr = cellAddr(r, c);
      if (cell.formula) diag.add('E113', where(addr));
      else if (cell.t === 'e') diag.add('E114', where(addr), cell.text);
      else if (cell.invalid) diag.add('E115', where(addr), `«${cell.text}»`);
      if (cell.t === 's' && typeof cell.text.isWellFormed === 'function' && !cell.text.isWellFormed()) {
        diag.add('E116', where(addr), 'непарный суррогатный символ Unicode');
      }
    }
  }
  for (const c of Array.from(usedCols).sort((a, b) => a - b)) {
    if (inRanges(model.hiddenCols, c)) {
      diag.add('E112', where(`${colName(c)}:${colName(c)}`), `столбец ${colName(c)}`);
    }
  }
}

module.exports = { checkSheetStructure };
