'use strict';
/**
 * Единая модель листа для книг ODS, XLS и XLSX.
 *
 * В модели хранятся только непустые ячейки. Ячейка:
 *   { t, text, formula, links, kind?, ymd?, invalid? }
 *   t      — 's' текст, 'n' число, 'b' логическое, 'd' дата/время, 'e' ошибка ячейки
 *   text   — нормализованное строковое значение (раздел 2 ТЗ)
 *   kind   — для дат: 'date' | 'datetime' | 'time'
 *   ymd    — для дат: [год, месяц, день]
 *   invalid— значение не удалось преобразовать (например, 29.02.1900)
 */

class SheetModel {
  constructor(name) {
    this.name = name;
    /** @type {Map<number, Map<number, object>>} */
    this.cells = new Map();
    /** @type {{r1:number,c1:number,r2:number,c2:number}[]} */
    this.merges = [];
    /** @type {[number, number][]} диапазоны скрытых строк (включительно, с нуля) */
    this.hiddenRows = [];
    /** @type {[number, number][]} диапазоны скрытых столбцов */
    this.hiddenCols = [];
    this.lastRow = -1;
    this.lastCol = -1;
  }

  set(r, c, cell) {
    let row = this.cells.get(r);
    if (!row) {
      row = new Map();
      this.cells.set(r, row);
    }
    row.set(c, cell);
    if (r > this.lastRow) this.lastRow = r;
    if (c > this.lastCol) this.lastCol = c;
  }

  get(r, c) {
    const row = this.cells.get(r);
    return row ? row.get(c) : undefined;
  }

  get isEmpty() {
    return this.lastRow < 0;
  }

  /** Номера непустых строк по возрастанию. */
  rowIndexes() {
    return Array.from(this.cells.keys()).sort((a, b) => a - b);
  }

  /** Непустые ячейки строки: [[c, cell], …] по возрастанию столбца. */
  rowCells(r) {
    const row = this.cells.get(r);
    if (!row) return [];
    return Array.from(row.entries()).sort((a, b) => a[0] - b[0]);
  }
}

function inRanges(ranges, i) {
  for (const [a, b] of ranges) if (i >= a && i <= b) return true;
  return false;
}

module.exports = { SheetModel, inRanges };
