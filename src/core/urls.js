'use strict';
/**
 * Работа со ссылками паспорта (раздел 5 ТЗ, «Правила работы со ссылками»).
 *
 * Используются только абсолютные HTTP(S) URL. Ссылка на каталог и путь вида
 * файл.csv/другой-файл.csv не считаются прямыми ссылками. Эквивалентные
 * Unicode- и ASCII-представления IDN-домена считаются одним адресом.
 */

const DATA_EXT = ['csv', 'xml', 'json'];
const STRUCTURE_EXT = ['csv', 'xsd', 'json'];
const FILE_LIKE_SEGMENT = /\.(csv|xml|json|xsd)$/i;

/**
 * Разбор прямой ссылки на файл.
 * @returns {{ok:boolean, original:string, href?:string, fileName?:string, ext?:string, problems:{code:string,message:string}[]}}
 */
function parseDirectUrl(text) {
  const original = String(text == null ? '' : text).trim();
  const problems = [];
  const fail = (code, message) => {
    problems.push({ code, message });
    return { ok: false, original, problems };
  };
  if (!/^https?:\/\//i.test(original) || /\s/.test(original)) {
    return fail('E401', `«${clip(original)}»`);
  }
  let url;
  try {
    url = new URL(original);
  } catch (e) {
    return fail('E401', `«${clip(original)}»`);
  }
  if (!url.hostname) return fail('E401', `«${clip(original)}»`);
  if (url.username || url.password || url.search || url.hash || /[?#]/.test(original)) {
    return fail('E404', `«${clip(original)}»`);
  }
  const rawSegments = url.pathname.split('/').slice(1);
  const segments = rawSegments.map((s) => {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  });
  const last = segments.length ? segments[segments.length - 1] : '';
  for (let i = 0; i < segments.length - 1; i++) {
    if (FILE_LIKE_SEGMENT.test(segments[i])) {
      return fail('E403', `в адресе «${clip(original)}» сегмент «${segments[i]}» является именем файла, но за ним следует «${segments.slice(i + 1).join('/') || '/'}»`);
    }
  }
  const dot = last.lastIndexOf('.');
  if (last === '' || dot <= 0 || dot === last.length - 1) {
    return fail('E402', `«${clip(original)}»`);
  }
  return {
    ok: true,
    original,
    href: url.href,
    fileName: last,
    ext: last.slice(dot + 1).toLowerCase(),
    problems,
  };
}

/** Нормализованная форма URL для сравнения (IDN → ASCII, регистр схемы и узла). */
function normalizeUrl(text) {
  try {
    return new URL(String(text).trim()).href;
  } catch (e) {
    return String(text).trim();
  }
}

function sameUrl(a, b) {
  return normalizeUrl(a) === normalizeUrl(b);
}

/**
 * Разбор базового URL каталога набора. Возвращает адрес с завершающим «/».
 */
function parseBaseUrl(text) {
  const original = String(text == null ? '' : text).trim();
  if (original === '') return { ok: true, empty: true };
  if (!/^https?:\/\//i.test(original) || /\s/.test(original)) return { ok: false };
  let url;
  try {
    url = new URL(original);
  } catch (e) {
    return { ok: false };
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash || /[?#]/.test(original)) return { ok: false };
  return { ok: true, base: original.endsWith('/') ? original : original + '/' };
}

/**
 * Список URL ячейки с учётом гиперссылок.
 * Если у ячейки есть цель гиперссылки, используется она; когда текст ячейки тоже
 * является URL и расходится с целью, возвращается проблема E406.
 * @param {object|undefined} cell ячейка модели листа
 * @returns {{urls:string[], problems:{code:string,message:string}[]}}
 */
function cellUrls(cell) {
  const problems = [];
  if (!cell) return { urls: [], problems };
  const lines = String(cell.text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const links = (cell.links || []).map((s) => String(s).trim()).filter((s) => s !== '');
  if (links.length === 0) return { urls: lines, problems };
  const isUrl = (s) => /^https?:\/\//i.test(s);
  const urlLines = lines.filter(isUrl);
  if (urlLines.length === 0) {
    // Текст ячейки — подпись; адресом является цель гиперссылки.
    return { urls: dedupe(links), problems };
  }
  for (const link of links) {
    if (!urlLines.some((l) => sameUrl(l, link))) {
      problems.push({ code: 'E406', message: `текст «${clip(urlLines.join(' '))}», цель гиперссылки «${clip(link)}»` });
    }
  }
  return { urls: lines, problems };
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const k = normalizeUrl(s);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function clip(s) {
  const t = String(s);
  return t.length > 140 ? t.slice(0, 137) + '…' : t;
}

module.exports = { parseDirectUrl, parseBaseUrl, normalizeUrl, sameUrl, cellUrls, DATA_EXT, STRUCTURE_EXT, clip };
