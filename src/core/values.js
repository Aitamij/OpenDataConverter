'use strict';
/**
 * Нормализация значений ячеек (раздел 2 ТЗ, «Чтение значений»).
 *
 * Числа → десятичная строка с точкой без группировки;
 * логические → true / false; даты → YYYY-MM-DD;
 * дата со временем → YYYY-MM-DDTHH:MM:SS без часового пояса.
 * Все вычисления выполняются в целых числах и UTC, поэтому результат
 * не зависит от часового пояса и локали компьютера.
 */

const MS_PER_DAY = 86400000;

function pad(n, width) {
  let s = String(Math.abs(n));
  while (s.length < width) s = '0' + s;
  return (n < 0 ? '-' : '') + s;
}

/** Десятичная запись числа без экспоненты и группировки. null — если число не конечно. */
function formatNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n === 0) return '0';
  if (Number.isSafeInteger(n)) return String(n);
  // 15 значащих цифр — точность, которую показывают и сохраняют табличные редакторы.
  let s = n.toPrecision(15);
  let sign = '';
  if (s[0] === '-') {
    sign = '-';
    s = s.slice(1);
  }
  let mantissa = s;
  let exp = 0;
  const ei = s.indexOf('e');
  if (ei >= 0) {
    mantissa = s.slice(0, ei);
    exp = parseInt(s.slice(ei + 1), 10);
  }
  const dot = mantissa.indexOf('.');
  const intDigits = dot >= 0 ? mantissa.slice(0, dot) : mantissa;
  const fracDigits = dot >= 0 ? mantissa.slice(dot + 1) : '';
  let digits = intDigits + fracDigits;
  let pos = intDigits.length + exp;
  if (pos <= 0) {
    digits = '0'.repeat(1 - pos) + digits;
    pos = 1;
  }
  if (pos > digits.length) digits += '0'.repeat(pos - digits.length);
  const ip = digits.slice(0, pos).replace(/^0+(?=\d)/, '');
  const fp = digits.slice(pos).replace(/0+$/, '');
  const out = ip + (fp ? '.' + fp : '');
  return out === '0' ? '0' : sign + out;
}

function isValidYmd(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  const dim = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= dim[m - 1];
}

function ymdToIso(y, m, d) {
  return pad(y, 4) + '-' + pad(m, 2) + '-' + pad(d, 2);
}

function hmsToText(totalSeconds) {
  const sign = totalSeconds < 0 ? '-' : '';
  const t = Math.abs(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return sign + pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2);
}

/**
 * Разбор формата числа: есть ли в нём компоненты даты и времени.
 * Используется для ячеек XLS/XLSX, где дата хранится числом.
 */
function classifyDateFormat(fmt) {
  if (!fmt || typeof fmt !== 'string') return { hasDate: false, hasTime: false };
  // Убираем литералы в кавычках, экранированные символы и секции в квадратных скобках (кроме [h], [m], [s]).
  let f = fmt.replace(/"[^"]*"/g, '').replace(/\\./g, '');
  const elapsed = /\[(h+|m+|s+)\]/i.test(f);
  f = f.replace(/\[[^\]]*\]/g, '');
  const hasTime = elapsed || /[hs]/i.test(f) || /AM\/PM|A\/P/i.test(f);
  const hasYD = /[yd]/i.test(f);
  const hasMonthOnly = /m/i.test(f) && !hasTime;
  return { hasDate: hasYD || hasMonthOnly, hasTime };
}

/**
 * Порядковый номер даты табличного редактора → нормализованное значение.
 * @returns {{kind:'date'|'datetime'|'time', text:string, ymd?:[number,number,number]}|null}
 */
function serialToValue(serial, fmt, date1904) {
  if (typeof serial !== 'number' || !Number.isFinite(serial)) return null;
  const cls = classifyDateFormat(fmt);
  const totalSeconds = Math.round(serial * 86400);
  if (!cls.hasDate) {
    // Только время (в том числе длительность свыше 24 часов).
    return { kind: 'time', text: hmsToText(totalSeconds) };
  }
  if (totalSeconds < 0) return null;
  const days = Math.floor(totalSeconds / 86400);
  const secs = totalSeconds - days * 86400;
  let epoch;
  if (date1904) {
    epoch = Date.UTC(1904, 0, 1);
  } else {
    if (days < 1) {
      // «Нулевой» день системы 1900: значение содержит только время.
      return { kind: 'time', text: hmsToText(totalSeconds) };
    }
    if (days === 60) return null; // несуществующее 29.02.1900
    epoch = days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  }
  const dt = new Date(epoch + days * MS_PER_DAY);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  if (!isValidYmd(y, m, d)) return null;
  const date = ymdToIso(y, m, d);
  if (secs === 0) return { kind: 'date', text: date, ymd: [y, m, d] };
  return { kind: 'datetime', text: date + 'T' + hmsToText(secs), ymd: [y, m, d] };
}

/** Значение office:date-value из ODS → нормализованное значение. */
function odsDateToValue(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:[.,](\d+))?)?(?:Z|[+-]\d{2}:\d{2})?$/.exec(String(text || '').trim());
  if (!m) return null;
  let y = +m[1];
  let mo = +m[2];
  let d = +m[3];
  if (!isValidYmd(y, mo, d)) return null;
  if (m[4] === undefined) return { kind: 'date', text: ymdToIso(y, mo, d), ymd: [y, mo, d] };
  const H = +m[4];
  const M = +m[5];
  const S = +m[6];
  if (H > 24 || M > 59 || S > 60) return null;
  let secs = H * 3600 + M * 60 + S;
  if (m[7] && Number('0.' + m[7]) >= 0.5) secs += 1;
  if (secs >= 86400) {
    const dt = new Date(Date.UTC(y, mo - 1, d) + MS_PER_DAY);
    y = dt.getUTCFullYear();
    mo = dt.getUTCMonth() + 1;
    d = dt.getUTCDate();
    secs -= 86400;
  }
  const date = ymdToIso(y, mo, d);
  if (secs === 0) return { kind: 'date', text: date, ymd: [y, mo, d] };
  return { kind: 'datetime', text: date + 'T' + hmsToText(secs), ymd: [y, mo, d] };
}

/** Значение office:time-value из ODS (PT10H30M00S) → HH:MM:SS. */
function odsTimeToValue(text) {
  const m = /^(-)?P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:[.,]\d+)?)S)?$/.exec(String(text || '').trim());
  if (!m) return null;
  const secs = (+(m[2] || 0)) * 86400 + (+(m[3] || 0)) * 3600 + (+(m[4] || 0)) * 60 + Math.round(Number(String(m[5] || '0').replace(',', '.')));
  return { kind: 'time', text: hmsToText(m[1] ? -secs : secs) };
}

/**
 * Разбор даты паспорта из текста: DD.MM.YYYY либо YYYY-MM-DD.
 * @returns {[number,number,number]|null}
 */
function parseDateText(text) {
  const s = String(text || '').trim();
  let m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  if (m) {
    const y = +m[3];
    const mo = +m[2];
    const d = +m[1];
    return isValidYmd(y, mo, d) ? [y, mo, d] : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const y = +m[1];
    const mo = +m[2];
    const d = +m[3];
    return isValidYmd(y, mo, d) ? [y, mo, d] : null;
  }
  return null;
}

function ymdCompact(ymd) {
  return pad(ymd[0], 4) + pad(ymd[1], 2) + pad(ymd[2], 2);
}

function ymdCompare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Переводы строк внутри значения приводятся к LF, чтобы результат не зависел от формата книги. */
function normalizeNewlines(s) {
  return s.indexOf('\r') >= 0 ? s.replace(/\r\n?/g, '\n') : s;
}

/** Нормализация заголовка для сопоставления: крайние пробелы, повторные пробелы, регистр. */
function normalizeHeader(s) {
  return String(s == null ? '' : s)
    .replace(/[\s ]+/g, ' ')
    .trim()
    .toLocaleLowerCase('ru-RU');
}

/** Номер столбца (с нуля) → буквы A, B, …, AA. */
function colName(c) {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Буквы столбца → номер с нуля; -1 при ошибке. */
function colIndex(name) {
  const s = String(name || '').trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) return -1;
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function cellAddr(r, c) {
  return colName(c) + (r + 1);
}

module.exports = {
  formatNumber,
  isValidYmd,
  ymdToIso,
  ymdCompact,
  ymdCompare,
  classifyDateFormat,
  serialToValue,
  odsDateToValue,
  odsTimeToValue,
  parseDateText,
  normalizeNewlines,
  normalizeHeader,
  colName,
  colIndex,
  cellAddr,
};
