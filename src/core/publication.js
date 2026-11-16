'use strict';
/**
 * Имена файлов, метки версий и версионные записи паспорта (раздел 5 ТЗ с уточнениями заказчика).
 *
 * Имена файлов в обоих сценариях строятся по одному шаблону:
 *   <набор>-<D>-<структура>-<S>.<формат>   и   <структура>-<S>.<расширение структуры>,
 * где <набор> и <структура> — основы имён (по умолчанию data и structure; при ручной загрузке
 * их можно задать в параметрах), D и S — метки версий ГГГГММДДTЧЧмм. Формат и метки
 * подставляются автоматически. Ключи записей в meta.csv всегда имеют вид
 * data-<D>-structure-<S> и structure-<S>.
 *
 * Сценарии:
 *   manual — ручная загрузка на Портал ОД: ссылки H, P, Q необязательны;
 *   parser — размещение на сайте поставщика для импорта HTML-парсером: основы имён
 *            фиксированы (data и structure), обе текущие ссылки обязательны.
 *
 * Ссылки на текущую версию:
 *   P2 — ссылка на текущую версию данных, Q2 — на текущую версию структуры;
 *   H  — ссылка на открытые данные: используется, только когда P2 пуста. Ссылки H и P2
 *        между собой не сверяются: версии могут лежать по другому пути.
 * Виды ссылок:
 *   каталог (адрес с «/» в конце)      — дописывается стандартное имя файла;
 *   файл с версионным именем           — из имени берутся метки версий;
 *   любая другая ссылка на файл        — записывается как есть.
 * Имена формируемых файлов и ключи записей meta.csv от ссылок не зависят: они всегда
 * строятся по шаблону. Если Q2 пуста, ссылка на структуру формируется рядом с файлом набора.
 * Ссылка H без «/» в конце и без расширения неоднозначна: пользователь выбирает, каталог это
 * или файл (параметр dataUrlMode); по умолчанию — файл.
 *
 * Метки версий D и S:
 *   1) заданные вручную в параметрах;
 *   2) из версионного имени файла в ссылке на текущую версию (P2, при пустой P2 — H; для S — ещё Q2);
 *   3) текущее время (сервер времени, при недоступности — системные часы), см. clock.js.
 * Метка прежней опубликованной структуры сама не подставляется: текущая версия всегда даёт
 * в meta.csv обе записи — данных и структуры.
 * Даты паспорта (created, modified, valid) берутся только из книги.
 *
 * Прошлые версии: ячейки P3…, Q3… (по одной ссылке, до первой пустой ячейки) и параметр
 * «исторические версии» — строки «ключ,URL», как в meta.csv.
 */

const { isValidYmd, ymdCompact } = require('./values');
const { parseDirectUrl, parseLink, parseBaseUrl, directoryOf, normalizeUrl, cellUrls, DATA_EXT, STRUCTURE_EXT, clip } = require('./urls');
const { describeClockSource } = require('./clock');

const STRUCTURE_EXT_OF = { csv: 'csv', xml: 'xsd', json: 'json' };
const PASSPORT_FILE = 'meta.csv';
const REPORT_FILE = 'validation-report.txt';
/** Основы имён файлов по умолчанию. */
const DEFAULT_BASE_NAMES = { data: 'data', structure: 'structure' };

const RE_LABEL = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})$/;
const RE_DATA_KEY = /^data-(\d{8}T\d{4})-structure-(\d{8}T\d{4})$/;
const RE_STRUCTURE_KEY = /^structure-(\d{8}T\d{4})$/;
/** Имена файлов версий с произвольными основами: <набор>-<D>-<структура>-<S> и <структура>-<S>. */
const RE_DATA_STEM = /^.+-(\d{8}T\d{4})-.+-(\d{8}T\d{4})$/;
const RE_STRUCTURE_STEM = /^.+-(\d{8}T\d{4})$/;
/** Метка в ключе, введённом пользователем: ГГГГММДДTЧЧмм, ГГГГ-ММ-ДД или ГГГГММДД. */
const USER_LABEL = '(\\d{8}T\\d{4}|\\d{4}-\\d{2}-\\d{2}|\\d{8})';
const RE_USER_DATA_KEY = new RegExp(`^.+?-${USER_LABEL}-.+?-${USER_LABEL}$`);
const RE_USER_STRUCTURE_KEY = new RegExp(`^.+?-${USER_LABEL}$`);
const RE_WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function isValidLabel(label) {
  const m = RE_LABEL.exec(label);
  return !!m && isValidYmd(+m[1], +m[2], +m[3]) && +m[4] < 24 && +m[5] < 60;
}

function splitName(fileName) {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot + 1).toLowerCase() };
}

/** Ключ версии данных по имени файла без расширения либо null. */
function dataKeyFromStem(stem) {
  const m = RE_DATA_STEM.exec(stem);
  return m && isValidLabel(m[1]) && isValidLabel(m[2]) ? { type: 'data', key: `data-${m[1]}-structure-${m[2]}`, D: m[1], S: m[2] } : null;
}

/** Ключ версии структуры по имени файла без расширения либо null. */
function structureKeyFromStem(stem) {
  if (RE_DATA_STEM.test(stem)) return null; // это имя файла набора, а не структуры
  const m = RE_STRUCTURE_STEM.exec(stem);
  return m && isValidLabel(m[1]) ? { type: 'structure', key: `structure-${m[1]}`, S: m[1] } : null;
}

/** Метка из ключа, введённого пользователем, в каноническом виде ГГГГММДДTЧЧмм. */
function canonicalLabel(text) {
  if (/^\d{8}T\d{4}$/.test(text)) return text;
  return text.replace(/-/g, '') + 'T0000';
}

/**
 * Разбор ключа версии, введённого пользователем («имя без формата», как в meta.csv).
 * Допускаются произвольные основы имён и дата без времени: structure-2026-09-28 → structure-20260928T0000.
 * @returns {{type:'data'|'structure', key:string, D?:string, S:string}|null}
 */
function parseUserKey(text) {
  const raw = String(text || '').trim();
  let m = RE_USER_DATA_KEY.exec(raw);
  if (m) {
    const D = canonicalLabel(m[1]);
    const S = canonicalLabel(m[2]);
    return isValidLabel(D) && isValidLabel(S) ? { type: 'data', key: `data-${D}-structure-${S}`, D, S } : null;
  }
  m = RE_USER_STRUCTURE_KEY.exec(raw);
  if (m) {
    const S = canonicalLabel(m[1]);
    return isValidLabel(S) ? { type: 'structure', key: `structure-${S}`, S } : null;
  }
  return null;
}

/**
 * Строка «ключ,URL» (как в meta.csv) либо прежняя запись «URL = ключ».
 * @returns {{keyText:string, urlText:string}|null} null — строка не содержит ключа
 */
function parseKeyedLine(line) {
  const text = String(line || '').trim();
  const unquote = (v) => v.replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim();
  let m = /^([^,\s]+)\s*,\s*("?https?:\/\/.*)$/i.exec(text);
  if (m) return { keyText: m[1], urlText: unquote(m[2]) };
  m = /^(https?:\/\/\S+)\s+(?:=>|->|=)?\s*(\S+)$/i.exec(text);
  if (m) return { keyText: m[2], urlText: m[1] };
  return null;
}

/** Метки D и S из версионного имени файла <набор>-<D>-<структура>-<S>.<расширение>. */
function labelsFromFileName(fileName) {
  const key = dataKeyFromStem(splitName(fileName).stem);
  return key ? { D: key.D, S: key.S } : null;
}

/**
 * Метки из первой ссылки ячейки.
 * @returns {{D:string,S:string}|null|undefined} undefined — ячейка пуста, null — меток в ссылке нет
 */
function labelsOfCell(entry) {
  if (!entry || !entry.cell) return undefined;
  const { urls } = cellUrls(entry.cell);
  if (urls.length === 0) return undefined;
  const keyed = parseKeyedLine(urls[0]);
  if (keyed) {
    const key = parseUserKey(keyed.keyText);
    return key && key.type === 'data' ? { D: key.D, S: key.S } : null;
  }
  const parsed = parseLink(urls[0]);
  return parsed.ok && parsed.kind === 'file' ? labelsFromFileName(parsed.fileName) : null;
}

/** Метки из ссылки на текущую версию данных: P2, а при пустой P2 — H. */
function labelsFromDataUrl(passport) {
  const fields = passport && passport.fields ? passport.fields : {};
  const fromVersions = labelsOfCell(fields.dataVersions);
  if (fromVersions !== undefined) return fromVersions;
  return labelsOfCell(fields.dataUrl) || null;
}

/**
 * Нужно ли текущее время: хотя бы одна метка не задана вручную и не определяется
 * версионным именем файла в ссылке на текущую версию данных.
 */
function needsClock(passport, settings) {
  if ((settings.dataLabel || '').trim() !== '' && (settings.structureLabel || '').trim() !== '') return false;
  return !labelsFromDataUrl(passport);
}

/** Имена файлов по шаблону; метки, которые ещё не известны, заменяются обозначениями <D> и <S>. */
function templateFileNames(format, bases, labels) {
  const b = bases || DEFAULT_BASE_NAMES;
  const D = (labels && labels.D) || '<D>';
  const S = (labels && labels.S) || '<S>';
  return { data: `${b.data}-${D}-${b.structure}-${S}.${format}`, structure: `${b.structure}-${S}.${STRUCTURE_EXT_OF[format]}` };
}

/**
 * Основа имени файла из параметров: без метки и без формата.
 * Расширение, указанное по привычке (data.csv), отбрасывается.
 * @returns {string|null} null — имя недопустимо (диагностика E501 записана)
 */
function readBaseName(raw, fallback, title, diag) {
  let name = String(raw || '').trim();
  if (name === '') return fallback;
  name = name.replace(/\.(csv|xml|json|xsd)$/i, '').trim();
  const bad = !/^[A-Za-z0-9А-Яа-яЁё _.()\-]{1,80}$/.test(name) || name.startsWith('.') || /[. ]$/.test(name) || RE_WINDOWS_RESERVED.test(name);
  if (bad) {
    diag.add('E501', { rule: 'Параметры: ' + title }, `«${clip(String(raw).trim())}»`);
    return null;
  }
  return name;
}

/**
 * Параметр «исторические версии»: строки «ключ,URL» (как в meta.csv) или «URL = ключ».
 * @returns {object[]} записи { type, key, D, S, url, href, ext, fileName, line, rule, used }
 */
function parseHistory(text, diag) {
  const out = [];
  String(text || '')
    .split('\n')
    .forEach((raw, i) => {
      const line = raw.trim();
      if (line === '') return;
      const rule = { rule: `Параметры: исторические версии, строка ${i + 1}` };
      const keyed = parseKeyedLine(line);
      const key = keyed ? parseUserKey(keyed.keyText) : null;
      if (!keyed || !key) {
        diag.add('E417', rule, `«${clip(line)}»`);
        return;
      }
      const parsed = parseLink(keyed.urlText);
      if (!parsed.ok) {
        for (const p of parsed.problems) diag.add(p.code, rule, p.message);
        return;
      }
      out.push(Object.assign({}, key, { url: parsed.original, href: parsed.href, ext: parsed.kind === 'file' ? parsed.ext : '', fileName: parsed.fileName, line: i + 1, rule, used: false }));
    });
  return out;
}

/**
 * @param {object} p
 * @param {object} p.passport   результат readPassportSheet
 * @param {object} p.meta       значения meta.csv из validatePassport
 * @param {object} p.dates      { created, modified, valid } как [y, m, d]
 * @param {object} p.settings   нормализованные параметры задания
 * @param {string} p.format     csv | xml | json
 * @param {object} p.ctx        { diag, book, sheet } — контекст паспорта
 * @param {object} [p.clock]    текущее время для меток: { label, source: 'ntp'|'system', server }
 */
function planPublication({ passport, meta, dates, settings, format, ctx, clock }) {
  const { diag } = ctx;
  const f = passport.fields;
  const parser = settings.scenario === 'parser';
  const structExt = STRUCTURE_EXT_OF[format];
  const cellWhere = (entry, extra) => ({ book: ctx.book, sheet: ctx.sheet, cell: entry ? entry.addr : '', rule: extra || '' });
  const ruleWhere = (rule) => ({ rule });
  /** Имя файла версии либо её адрес, если имени в адресе нет. */
  const nameOf = (v) => v.fileName || clip(v.url);

  const plan = {
    labels: { D: null, S: null },
    labelSources: { D: null, S: null },
    labelCells: { D: '', S: '' },
    clock: null,
    baseNames: { data: DEFAULT_BASE_NAMES.data, structure: DEFAULT_BASE_NAMES.structure },
    fileNames: { passport: PASSPORT_FILE, data: null, structure: null, report: REPORT_FILE },
    versionRows: [],
    currentDataUrl: null,
    currentStructureUrl: null,
    structureReused: false,
    passportUrl: null,
    dataUrlChoice: null,
    kitDirName: meta.identifier || 'opendata-kit',
    structureDescription: f.structureDesc ? f.structureDesc.text : '',
    notes: [],
  };

  // ── Базовый URL и адрес паспорта ───────────────────────────────────────
  let base = null;
  const baseParsed = parseBaseUrl(settings.baseUrl);
  if (!baseParsed.ok) diag.add('E418', ruleWhere('Параметры: публичный базовый URL'), `«${clip(settings.baseUrl)}»`);
  else if (!baseParsed.empty) base = baseParsed.base;

  if ((settings.passportUrl || '').trim() !== '') {
    const pu = parseDirectUrl(settings.passportUrl);
    if (!pu.ok) {
      for (const p of pu.problems) diag.add('E419', ruleWhere('Параметры: адрес паспорта'), p.message);
    } else if (pu.fileName !== PASSPORT_FILE) {
      diag.add('E419', ruleWhere('Параметры: адрес паспорта'), `файл паспорта должен называться ${PASSPORT_FILE}, указано «${pu.fileName}»`);
    } else {
      plan.passportUrl = pu.original;
    }
  } else if (base) {
    plan.passportUrl = base + PASSPORT_FILE;
  }

  // ── Исторические версии из параметров ──────────────────────────────────
  const history = parseHistory(settings.historyKeys, diag);
  const historyByHref = new Map();
  for (const h of history) {
    const prev = historyByHref.get(h.href);
    if (prev && prev.key !== h.key) diag.add('E416', h.rule, `для ссылки «${clip(h.url)}» заданы разные ключи: ${prev.key} и ${h.key}`);
    else if (!prev) historyByHref.set(h.href, h);
  }

  // ── Чтение ссылочных полей паспорта ────────────────────────────────────
  /**
   * Ссылки одной ячейки. Первая ссылка ячейки строки 2 — текущая версия (slot 'current'),
   * остальные строки той же ячейки и ячейки ниже — прошлые версии (slot 'history').
   * Элемент: { parsed, key (ключ версии, если он определён), explicit (ключ задан явно), where, entry, slot }.
   */
  function readCell(entry, type, allowedExt, slot) {
    const out = [];
    if (!entry || !entry.cell) return out;
    const { urls, problems } = cellUrls(entry.cell);
    for (const p of problems) diag.add(p.code, cellWhere(entry), p.message);
    urls.forEach((text, i) => {
      const rule = urls.length > 1 ? `строка ${i + 1} в ячейке` : '';
      const where = cellWhere(entry, rule);
      const keyed = parseKeyedLine(text);
      let explicitKey = null;
      if (keyed) {
        explicitKey = parseUserKey(keyed.keyText);
        if (!explicitKey || explicitKey.type !== type) {
          diag.add('E417', where, `«${clip(text)}»: ожидается ключ вида ${type === 'data' ? 'data-ГГГГММДДTЧЧмм-structure-ГГГГММДДTЧЧмм' : 'structure-ГГГГММДДTЧЧмм'}`);
          return;
        }
      }
      const parsed = parseLink(keyed ? keyed.urlText : text);
      if (!parsed.ok) {
        for (const p of parsed.problems) diag.add(p.code, where, p.message);
        return;
      }
      // Ключ версии: явный в ячейке → из параметров → из версионного имени файла.
      let key = explicitKey;
      let explicit = !!explicitKey;
      if (!key) {
        const mapped = historyByHref.get(parsed.href);
        if (mapped) {
          if (mapped.type !== type) {
            diag.add('E417', mapped.rule, `ключ «${mapped.key}» не подходит для ссылки «${clip(parsed.original)}» из ячейки ${entry.addr}`);
            return;
          }
          key = mapped;
          explicit = true;
          mapped.used = true;
        }
      }
      if (parsed.kind === 'file' && !explicit && !allowedExt.includes(parsed.ext)) {
        diag.add('E405', where, `«${parsed.fileName}»: допустимы расширения ${allowedExt.map((e) => '.' + e).join(', ')}`);
        return;
      }
      if (!key && parsed.kind === 'file') {
        const stem = splitName(parsed.fileName).stem;
        key = type === 'data' ? dataKeyFromStem(stem) : structureKeyFromStem(stem);
      }
      out.push({
        parsed,
        key: key ? { type: key.type, key: key.key, D: key.D, S: key.S } : null,
        explicit,
        where,
        entry,
        slot: slot === 'current' && i === 0 ? 'current' : 'history',
      });
    });
    return out;
  }
  /** Ссылки поля со списком версий: ячейка строки 2 и ячейки прошлых версий ниже неё. */
  function readField(entry, type, allowedExt) {
    let out = readCell(entry, type, allowedExt, 'current');
    for (const h of (entry && entry.history) || []) out = out.concat(readCell(h, type, allowedExt, 'history'));
    return out;
  }

  const hItems = readCell(f.dataUrl, 'data', DATA_EXT, 'current');
  if (hItems.length > 1) diag.add('E401', cellWhere(f.dataUrl), `в поле «${f.dataUrl.field.header}» ожидается одна ссылка, указано ${hItems.length}`);
  const hItem = hItems.length === 1 ? hItems[0] : null;
  const pItems = readField(f.dataVersions, 'data', DATA_EXT);
  const qItems = readField(f.structureVersions, 'structure', STRUCTURE_EXT);
  const pCurrent = pItems.find((x) => x.slot === 'current') || null; // P2
  const qCurrent = qItems.find((x) => x.slot === 'current') || null; // Q2

  // Поле J: текстовое описание, имя файла структуры либо URL структуры.
  let jItem = null;
  let jFileName = null;
  const jEntry = f.structureDesc;
  if (jEntry && jEntry.cell) {
    const hasHttpLink = jEntry.cell.links.some((l) => /^https?:\/\//i.test(l));
    if (hasHttpLink || /^https?:\/\//i.test(jEntry.text)) {
      const list = readCell(jEntry, 'structure', STRUCTURE_EXT, 'current');
      if (list.length > 1) diag.add('E401', cellWhere(jEntry), `в поле «${jEntry.field.header}» ожидается одна ссылка, указано ${list.length}`);
      if (list.length === 1) {
        if (list[0].parsed.kind === 'dir') diag.add('E402', cellWhere(jEntry), `«${clip(list[0].parsed.original)}»`);
        else jItem = list[0];
      }
    } else if (/^[^\s/\\]+\.[A-Za-z0-9]{1,5}$/.test(jEntry.text)) {
      jFileName = jEntry.text;
    }
  }

  // ── Ссылки на текущую версию ───────────────────────────────────────────
  // Вид ссылки на текущую версию:
  //   versioned — версионное имя файла или явный ключ: из него берутся метки версий;
  //   dir       — каталог (адрес с «/» в конце): дописывается стандартное имя файла;
  //   asis      — любая другая ссылка на файл: записывается как есть; ключ записи и имя
  //               формируемого файла остаются стандартными.
  function currentSpec(item) {
    const { parsed } = item;
    if (item.key) return { mode: 'versioned', item, url: parsed.original, key: item.key };
    if (parsed.kind === 'dir') return { mode: 'dir', item, base: parsed.base };
    return { mode: 'asis', item, url: parsed.original };
  }
  const pSpec = pCurrent ? currentSpec(pCurrent) : null;
  const qSpec = qCurrent ? currentSpec(qCurrent) : null;

  // Ссылка H используется, только когда текущая версия не указана в P2.
  let hSpec = null;
  if (hItem && !pSpec) {
    const { parsed } = hItem;
    if (hItem.key) {
      hSpec = { mode: 'versioned', item: hItem, url: parsed.original, key: hItem.key };
    } else if (parsed.kind === 'dir') {
      hSpec = { mode: 'dir', item: hItem, base: parsed.base };
    } else if (parsed.kind === 'opaque' && !parsed.hasQuery) {
      // Адрес без «/» в конце и без расширения: каталог это или файл, решает пользователь.
      const mode = settings.dataUrlMode === 'dir' || settings.dataUrlMode === 'file' ? settings.dataUrlMode : '';
      plan.dataUrlChoice = { cell: hItem.entry.addr, url: parsed.original, mode };
      if (mode === 'dir') {
        hSpec = { mode: 'dir', item: hItem, base: parsed.original + '/' };
        plan.notes.push(`Ссылка ${hItem.entry.addr} принята как каталог: при конвертации к ней добавлены «/» и имя файла.`);
      } else {
        hSpec = { mode: 'asis', item: hItem, url: parsed.original };
        diag.add('W432', hItem.where, `«${clip(parsed.original)}»`);
      }
    } else {
      hSpec = { mode: 'asis', item: hItem, url: parsed.original };
    }
  } else if (hItem && pSpec) {
    plan.notes.push(`Текущая версия данных взята из ячейки ${pSpec.item.entry.addr}; ссылка из ${hItem.entry.addr} в meta.csv не записывается.`);
  }
  const dataSpec = pSpec || hSpec;

  // ── Метки версий ───────────────────────────────────────────────────────
  // Порядок источников: параметры → версионное имя файла в ссылке на текущую версию данных
  // (P2, при пустой P2 — H) → для S: версионное имя в Q2 → текущее время.
  const linkLabels = dataSpec && dataSpec.mode === 'versioned' ? { D: dataSpec.key.D, S: dataSpec.key.S } : null;
  const clockLabel = clock && isValidLabel(clock.label) ? clock.label : null;
  const sources = { D: null, S: null };
  let clockUsed = false;

  let D = (settings.dataLabel || '').trim();
  if (D !== '') {
    if (isValidLabel(D)) {
      sources.D = 'manual';
    } else {
      diag.add('E411', ruleWhere('Параметры: метка версии данных (D)'), `«${clip(D)}»`);
      D = null;
    }
  } else if (linkLabels) {
    D = linkLabels.D;
    sources.D = 'passport';
    plan.labelCells.D = dataSpec.item.entry.addr;
  } else if (clockLabel) {
    D = clockLabel;
    sources.D = 'clock';
    clockUsed = true;
  } else {
    D = null;
  }
  if (D && dates.modified && D.slice(0, 8) !== ymdCompact(dates.modified)) {
    const text = `метка ${D}, дата последнего изменения ${ymdCompact(dates.modified)}${f.modified ? ' (' + f.modified.addr + ')' : ''}`;
    if (sources.D === 'clock') diag.add('W430', f.modified ? cellWhere(f.modified) : ruleWhere('метка версии данных (D)'), text);
    else if (sources.D === 'passport') diag.add('E412', dataSpec.item.where, text);
    else diag.add('E412', ruleWhere('Параметры: метка версии данных (D)'), text);
  }

  let S = (settings.structureLabel || '').trim();
  if (S !== '') {
    if (isValidLabel(S)) {
      sources.S = 'manual';
    } else {
      diag.add('E411', ruleWhere('Параметры: метка версии структуры (S)'), `«${clip(S)}»`);
      S = null;
    }
  } else if (linkLabels) {
    S = linkLabels.S;
    sources.S = 'passport';
    plan.labelCells.S = dataSpec.item.entry.addr;
  } else if (qSpec && qSpec.mode === 'versioned') {
    S = qSpec.key.S;
    sources.S = 'passport';
    plan.labelCells.S = qSpec.item.entry.addr;
  } else {
    // Метка S без явного источника — всегда новая: в meta.csv добавляются обе записи текущей
    // версии (данные и структура). Метка прежней опубликованной структуры сама не подставляется:
    // чтобы выпустить данные с прежней структурой, её метку задают в параметрах или версионной ссылкой.
    if (clockLabel && (!D || clockLabel <= D)) {
      S = clockLabel;
      sources.S = 'clock';
      clockUsed = true;
    } else if (D) {
      // Метка D раньше текущего времени: структура получает ту же метку.
      S = D;
      sources.S = 'data';
    } else {
      S = null;
    }
  }

  if (D && S && S > D) {
    diag.add('E413', ruleWhere('Параметры: метки версий'), `S = ${S}, D = ${D}`);
  }
  plan.labels = { D, S };
  plan.labelSources = sources;
  plan.clock = clockUsed ? clock : null;

  // ── Имена файлов и ключи текущих записей ───────────────────────────────
  // Шаблон: <набор>-<D>-<структура>-<S>.<формат> и <структура>-<S>.<расширение>.
  // Основы имён задаются только при ручной загрузке; для HTML-парсера они фиксированы.
  // Ссылки паспорта на имена файлов и ключи записей не влияют.
  const dataBase = parser ? DEFAULT_BASE_NAMES.data : readBaseName(settings.manual.dataFileName, DEFAULT_BASE_NAMES.data, 'имя файла набора', diag);
  const structBase = parser ? DEFAULT_BASE_NAMES.structure : readBaseName(settings.manual.structureFileName, DEFAULT_BASE_NAMES.structure, 'имя файла структуры', diag);
  if (dataBase && structBase) {
    plan.baseNames = { data: dataBase, structure: structBase };
    if (D && S) plan.fileNames.data = `${dataBase}-${D}-${structBase}-${S}.${format}`;
    if (S) plan.fileNames.structure = `${structBase}-${S}.${structExt}`;
  }
  const names = plan.fileNames;
  const curDataKey = D && S ? `data-${D}-structure-${S}` : null;
  const curStructKey = S ? `structure-${S}` : null;
  /** Предупреждение: в ссылке на текущую версию видно имя файла, и оно отличается от формируемого. */
  const warnOtherName = (item, expected) => {
    const { parsed } = item;
    if (parsed.kind === 'file' && expected && parsed.fileName !== expected) {
      diag.add('W431', item.where, `в ссылке указан файл «${parsed.fileName}», формируется «${expected}»`);
    }
  };

  // ── Прошлые версии из паспорта и параметров ────────────────────────────
  const structures = new Map(); // key → { key, S, url, href, ext, fileName, where }
  const dataVersions = new Map(); // key → { key, D, S, url, href, ext, fileName, where }

  function addVersion(map, version, where) {
    const prev = map.get(version.key);
    if (prev) {
      if (prev.href === version.href) diag.add('W420', where, `«${clip(version.url)}»`);
      else diag.add('E416', where, `ключу ${version.key} соответствуют разные ссылки: «${clip(prev.url)}» и «${clip(version.url)}»`);
      return;
    }
    map.set(version.key, version);
  }
  function addPast(items, map) {
    for (const item of items) {
      if (item.slot === 'current') continue; // текущая версия разбирается отдельно
      const { parsed, where } = item;
      if (!item.key) {
        diag.add('E414', where, `«${clip(parsed.original)}»`);
        continue;
      }
      addVersion(map, { key: item.key.key, D: item.key.D, S: item.key.S, url: parsed.original, href: parsed.href, ext: parsed.kind === 'file' ? parsed.ext : '', fileName: parsed.fileName, where }, where);
    }
  }
  addPast(qItems, structures);
  addPast(pItems, dataVersions);
  // Исторические версии из параметров, которых нет в паспорте, добавляются как есть.
  for (const h of history) {
    if (h.used || historyByHref.get(h.href) !== h) continue;
    addVersion(h.type === 'data' ? dataVersions : structures, { key: h.key, D: h.D, S: h.S, url: h.url, href: h.href, ext: h.ext, fileName: h.fileName, where: h.rule }, h.rule);
  }

  // ── Текущая ссылка на данные ───────────────────────────────────────────
  // Источники по порядку: P2 → H (только при пустой P2) → запись с ключом текущей версии
  // среди исторических версий → базовый URL. Ссылки из разных источников между собой не сверяются.
  // dataDirKnown: известен каталог, в котором лежит формируемый файл набора, — рядом можно
  // разместить структуру и паспорт.
  let dataDirKnown = false;
  let dataWhere = ruleWhere('текущая версия данных');
  if (names.data) {
    if (dataSpec) {
      const item = dataSpec.item;
      dataWhere = item.where;
      if (dataSpec.mode === 'dir') {
        plan.currentDataUrl = dataSpec.base + names.data;
        dataDirKnown = true;
      } else {
        plan.currentDataUrl = dataSpec.url;
        dataDirKnown = item.parsed.kind === 'file' && item.parsed.fileName === names.data;
        warnOtherName(item, names.data);
      }
    } else if (curDataKey && dataVersions.has(curDataKey)) {
      const known = dataVersions.get(curDataKey);
      plan.currentDataUrl = known.url;
      dataWhere = known.where;
    } else if (base) {
      plan.currentDataUrl = base + names.data;
      dataDirKnown = true;
      dataWhere = ruleWhere('Параметры: публичный базовый URL');
    }
  }
  if (parser && !plan.currentDataUrl && names.data) {
    diag.add('E409', f.dataUrl ? cellWhere(f.dataUrl) : ruleWhere('паспорт'), `ожидается ссылка на файл «${names.data}» или на каталог набора`);
  }

  // Адрес паспорта для записи реестра: если не задан в параметрах — meta.csv рядом с файлом набора.
  // Если ссылка на данные задана файлом, а не каталогом, каталог берётся из её адреса
  // (всё до последней «/»), и об этом выводится предупреждение — как для ссылки на структуру.
  if (!plan.passportUrl && (settings.passportUrl || '').trim() === '' && plan.currentDataUrl) {
    plan.passportUrl = directoryOf(plan.currentDataUrl) + PASSPORT_FILE;
    if (!dataDirKnown) {
      diag.add('W434', dataWhere, `адрес паспорта не задан, сформирован адрес «${clip(plan.passportUrl)}»`);
    }
  }
  if (parser && !plan.passportUrl && (settings.passportUrl || '').trim() === '') {
    diag.add('W422', ruleWhere('Параметры: адрес паспорта'));
  }

  // ── Текущая ссылка на структуру ────────────────────────────────────────
  // Источники по порядку: Q2 → ссылка из J → опубликованная структура с тем же ключом →
  // базовый URL → каталог ссылки на данные (если он известен).
  let structWhere = ruleWhere('текущая версия структуры');
  if (names.structure) {
    if (qSpec) {
      const item = qSpec.item;
      structWhere = item.where;
      if (qSpec.mode === 'dir') {
        plan.currentStructureUrl = qSpec.base + names.structure;
      } else {
        plan.currentStructureUrl = qSpec.url;
        warnOtherName(item, names.structure);
      }
    } else if (jItem) {
      plan.currentStructureUrl = jItem.parsed.original;
      structWhere = cellWhere(jEntry);
      warnOtherName(jItem, names.structure);
    } else if (curStructKey && structures.has(curStructKey)) {
      const known = structures.get(curStructKey);
      plan.currentStructureUrl = known.url;
      structWhere = known.where;
      plan.structureReused = true;
    } else if (base) {
      plan.currentStructureUrl = base + names.structure;
      structWhere = ruleWhere('Параметры: публичный базовый URL');
    } else if (plan.currentDataUrl) {
      // Ссылка на структуру не указана: формируется стандартная ссылка — файл структуры рядом
      // с файлом набора. Если ссылка на данные задана файлом, а не каталогом, каталог берётся
      // из её адреса (всё до последней «/»), и об этом выводится предупреждение.
      plan.currentStructureUrl = directoryOf(plan.currentDataUrl) + names.structure;
      if (!dataDirKnown) {
        const cell = f.structureVersions ? f.structureVersions.addr : 'Q2';
        diag.add('W433', f.structureVersions ? cellWhere(f.structureVersions) : ruleWhere('паспорт'), `ячейка ${cell} пуста, сформирована ссылка «${clip(plan.currentStructureUrl)}»`);
      }
    }
    if (!jItem && jFileName && jFileName !== names.structure) {
      diag.add('W431', cellWhere(jEntry), `в поле указано имя «${jFileName}», формируется «${names.structure}»`);
    }
  }
  if (parser && !plan.currentStructureUrl && names.structure) {
    diag.add('E410', f.structureVersions ? cellWhere(f.structureVersions) : ruleWhere('паспорт'), `ожидается ссылка на файл «${names.structure}» или на каталог набора`);
  }

  // ── Сведение текущей пары и истории ────────────────────────────────────
  function setCurrent(map, version) {
    const prev = map.get(version.key);
    if (prev && prev.href !== version.href) {
      diag.add('E416', version.where, `ключу ${version.key} соответствуют разные ссылки: «${clip(prev.url)}» (прошлые версии) и «${clip(version.url)}» (текущая версия)`);
    }
    map.set(version.key, version);
  }
  if (plan.currentStructureUrl && curStructKey) {
    setCurrent(structures, { key: curStructKey, S, url: plan.currentStructureUrl, href: normalizeUrl(plan.currentStructureUrl), ext: structExt, fileName: names.structure, where: structWhere, current: true });
  }
  if (plan.currentDataUrl && curDataKey) {
    setCurrent(dataVersions, { key: curDataKey, D, S, url: plan.currentDataUrl, href: normalizeUrl(plan.currentDataUrl), ext: format, fileName: names.data, where: dataWhere, current: true });
  }

  const byD = new Map();
  for (const v of dataVersions.values()) {
    if (v.current) continue; // текущая пара описана ссылками строки 2 и не сверяется с историей
    const sKey = `structure-${v.S}`;
    const st = structures.get(sKey);
    if (!st) {
      diag.add('E415', v.where, `для ${v.key} не найдена запись ${sKey}`);
    } else if (v.ext && st.ext && STRUCTURE_EXT_OF[v.ext] !== st.ext) {
      // Формат сверяется, только когда он виден в адресе обеих ссылок.
      diag.add('E405', v.where, `набор «${nameOf(v)}» и структура «${nameOf(st)}» имеют несоответствующие друг другу форматы`);
    }
    if (v.S > v.D) diag.add('E413', v.where, `в ключе ${v.key} метка структуры позже метки данных`);
    const same = byD.get(v.D);
    if (same && same.key !== v.key) {
      diag.add('E416', v.where, `версия данных ${v.D} указана с разными структурами: ${same.key} и ${v.key}`);
    } else {
      byD.set(v.D, v);
    }
    if (D && v.D > D) diag.add('E427', v.where, `${v.key} новее текущей метки D = ${D}`);
    if (v.ext && v.ext !== format) diag.add('W421', v.where, `«${nameOf(v)}»`);
    if (S && v.S > S && (!D || v.D <= D)) diag.add('W428', v.where, `${v.key}: структура ${v.S} новее текущей ${S}`);
  }

  // Порядок строк: текущая версия, затем прошлые от новых к старым.
  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  const currentFirst = (a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0);
  const dataSorted = Array.from(dataVersions.values()).sort((a, b) => currentFirst(a, b) || desc(a.D, b.D) || desc(a.S, b.S));
  const structSorted = Array.from(structures.values()).sort((a, b) => currentFirst(a, b) || desc(a.S, b.S));
  plan.versionRows = dataSorted.map((v) => [v.key, v.url]).concat(structSorted.map((v) => [v.key, v.url]));
  plan.dataVersions = dataSorted.map((v) => ({ key: v.key, url: v.url, current: !!v.current }));
  plan.structureVersions = structSorted.map((v) => ({ key: v.key, url: v.url, current: !!v.current }));

  if (!parser && plan.versionRows.length === 0) {
    plan.notes.push('Публичные URL не заданы: версионные строки data-… и structure-… в meta.csv опущены.');
  }
  const auto = [];
  if (!pSpec && plan.currentDataUrl && curDataKey) auto.push(curDataKey);
  if (!qSpec && plan.currentStructureUrl && curStructKey) auto.push(curStructKey);
  if (auto.length) {
    plan.notes.push(`Текущая версия в строке 2 столбцов версий не указана: ${auto.length > 1 ? 'записи' : 'запись'} ${auto.join(' и ')} в meta.csv ${auto.length > 1 ? 'сформированы' : 'сформирована'} автоматически.`);
  }
  if (plan.clock) {
    const which = [sources.D === 'clock' ? 'D' : null, sources.S === 'clock' ? 'S' : null].filter(Boolean).join(' и ');
    plan.notes.push(`Метка ${which} получена по текущему времени (${describeClockSource(plan.clock)}). Чтобы повторный запуск дал те же имена и ключи версий, задайте метки в «Параметрах».`);
  }
  if (plan.structureReused) {
    plan.notes.push(`Структура ${curStructKey} уже опубликована: файл структуры в комплекте должен совпадать с размещённым и повторной выкладки не требует.`);
  }
  return plan;
}

/**
 * План формирования файлов набора и структуры без паспорта.
 *
 * Паспорт не выбран: meta.csv не формируется, ссылки и прошлые версии не используются.
 * Файлы набора и структуры выпускаются в форматах formats (для которых заданы шаблоны набора)
 * под именами по общему шаблону имён.
 * Метки версий: заданные в параметрах, иначе текущее время; основы имён — из параметров.
 *
 * @param {object} p { settings, clock, diag, formats }
 * @returns {object} { labels, labelSources, baseNames, fileNames: {csv,xml,json → {data, structure}}, clock, notes }
 */
function planDataFiles({ settings, clock, diag, formats }) {
  const ruleWhere = (rule) => ({ rule });
  const clockLabel = clock && isValidLabel(clock.label) ? clock.label : null;
  const sources = { D: null, S: null };
  let clockUsed = false;

  let D = (settings.dataLabel || '').trim();
  if (D !== '') {
    if (isValidLabel(D)) {
      sources.D = 'manual';
    } else {
      diag.add('E411', ruleWhere('Параметры: метка версии данных (D)'), `«${clip(D)}»`);
      D = null;
    }
  } else if (clockLabel) {
    D = clockLabel;
    sources.D = 'clock';
    clockUsed = true;
  } else {
    D = null;
  }

  let S = (settings.structureLabel || '').trim();
  if (S !== '') {
    if (isValidLabel(S)) {
      sources.S = 'manual';
    } else {
      diag.add('E411', ruleWhere('Параметры: метка версии структуры (S)'), `«${clip(S)}»`);
      S = null;
    }
  } else if (clockLabel && (!D || clockLabel <= D)) {
    S = clockLabel;
    sources.S = 'clock';
    clockUsed = true;
  } else if (D) {
    // Метка D раньше текущего времени: структура получает ту же метку.
    S = D;
    sources.S = 'data';
  } else {
    S = null;
  }
  if (D && S && S > D) {
    diag.add('E413', ruleWhere('Параметры: метки версий'), `S = ${S}, D = ${D}`);
  }

  const dataBase = readBaseName(settings.manual.dataFileName, DEFAULT_BASE_NAMES.data, 'имя файла набора', diag);
  const structBase = readBaseName(settings.manual.structureFileName, DEFAULT_BASE_NAMES.structure, 'имя файла структуры', diag);
  const plan = {
    labels: { D, S },
    labelSources: sources,
    baseNames: dataBase && structBase ? { data: dataBase, structure: structBase } : null,
    fileNames: {},
    clock: clockUsed ? clock : null,
    notes: [],
  };
  if (plan.baseNames && D && S) {
    for (const format of formats) {
      plan.fileNames[format] = {
        data: `${dataBase}-${D}-${structBase}-${S}.${format}`,
        structure: `${structBase}-${S}.${STRUCTURE_EXT_OF[format]}`,
      };
    }
  }
  plan.notes.push(formats.length
    ? `Паспорт не выбран: формируются только файлы набора и структуры в форматах, для которых заданы шаблоны (${formats.map((x) => x.toUpperCase()).join(', ')}); meta.csv не формируется.`
    : 'Паспорт не выбран: файлы набора и структуры формируются в форматах, для которых заданы шаблоны; сейчас не задан ни один шаблон.');
  if (plan.clock) {
    const which = [sources.D === 'clock' ? 'D' : null, sources.S === 'clock' ? 'S' : null].filter(Boolean).join(' и ');
    plan.notes.push(`Метка ${which} получена по текущему времени (${describeClockSource(plan.clock)}). Чтобы повторный запуск дал те же имена файлов, задайте метки в «Параметрах».`);
  }
  return plan;
}

module.exports = {
  planPublication,
  planDataFiles,
  needsClock,
  labelsFromDataUrl,
  templateFileNames,
  parseUserKey,
  parseKeyedLine,
  isValidLabel,
  STRUCTURE_EXT_OF,
  DEFAULT_BASE_NAMES,
  PASSPORT_FILE,
  REPORT_FILE,
  RE_DATA_KEY,
  RE_STRUCTURE_KEY,
};
