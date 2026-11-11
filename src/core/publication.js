'use strict';
/**
 * Имена файлов, метки версий и версионные записи паспорта (раздел 5 ТЗ).
 *
 * Сценарии:
 *   manual — ручная загрузка на Портал ОД: имена файлов из настроек, ссылки H, P, Q необязательны;
 *   parser — размещение на сайте поставщика для импорта HTML-парсером:
 *            data-<D>-structure-<S>.<формат> и structure-<S>.<расширение>, обе текущие ссылки обязательны.
 *
 * Метки версий D и S:
 *   1) заданные вручную в параметрах;
 *   2) из версионного имени файла в явной ссылке H паспорта;
 *   3) для S — последняя опубликованная структура из поля Q;
 *   4) текущее время (сервер времени, при недоступности — системные часы), см. clock.js.
 * Даты паспорта (created, modified, valid) берутся только из книги.
 *
 * Ссылки H, P и Q: прямая ссылка на файл либо каталог набора на сайте — тогда имя
 * формируемого файла дописывается к каталогу. Пустые P и Q заполняются автоматически:
 * текущие записи версий формируются из ссылки на данные и имён файлов.
 */

const { isValidYmd, ymdCompact } = require('./values');
const { parseDirectUrl, parseSiteUrl, parseBaseUrl, directoryOf, sameUrl, normalizeUrl, cellUrls, DATA_EXT, STRUCTURE_EXT, clip } = require('./urls');
const { describeClockSource } = require('./clock');

const STRUCTURE_EXT_OF = { csv: 'csv', xml: 'xsd', json: 'json' };
const PASSPORT_FILE = 'meta.csv';
const REPORT_FILE = 'validation-report.txt';

const RE_LABEL = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})$/;
const RE_DATA_KEY = /^data-(\d{8}T\d{4})-structure-(\d{8}T\d{4})$/;
const RE_STRUCTURE_KEY = /^structure-(\d{8}T\d{4})$/;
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

/** Метки D и S из версионного имени файла data-<D>-structure-<S>.<расширение>. */
function labelsFromFileName(fileName) {
  const m = RE_DATA_KEY.exec(splitName(fileName).stem);
  return m && isValidLabel(m[1]) && isValidLabel(m[2]) ? { D: m[1], S: m[2] } : null;
}

/** Метки из явной ссылки H паспорта, если она указывает на файл с версионным именем. */
function labelsFromDataUrl(passport) {
  const entry = passport && passport.fields ? passport.fields.dataUrl : null;
  if (!entry || !entry.cell) return null;
  const { urls } = cellUrls(entry.cell);
  if (urls.length !== 1) return null;
  const parsed = parseDirectUrl(urls[0]);
  return parsed.ok ? labelsFromFileName(parsed.fileName) : null;
}

/**
 * Нужно ли текущее время: хотя бы одна метка не задана вручную и не определяется
 * версионным именем файла в ссылке H.
 */
function needsClock(passport, settings) {
  if ((settings.dataLabel || '').trim() !== '' && (settings.structureLabel || '').trim() !== '') return false;
  return !labelsFromDataUrl(passport);
}

function defaultFileNames(format) {
  return { data: 'dataset.' + format, structure: 'structure.' + STRUCTURE_EXT_OF[format] };
}

function checkFileName(name, expectedExt, title, diag) {
  const rule = { rule: 'Параметры: ' + title };
  if (!/^[A-Za-z0-9А-Яа-яЁё _.()\-]{1,120}$/.test(name) || name.startsWith('.') || /[. ]$/.test(name) || RE_WINDOWS_RESERVED.test(name)) {
    diag.add('E501', rule, `«${clip(name)}»`);
    return false;
  }
  if (splitName(name).ext !== expectedExt) {
    diag.add('E502', rule, `«${name}»: ожидается расширение .${expectedExt}`);
    return false;
  }
  return true;
}

/** Разбор настройки «соответствия исторических ссылок»: строки вида «URL = ключ». */
function parseHistoryKeys(text, diag) {
  const map = new Map(); // нормализованный URL → { key, url, used }
  const lines = String(text || '').split('\n');
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line === '') return;
    const rule = { rule: `Параметры: соответствия исторических ссылок, строка ${i + 1}` };
    const m = /^(\S+)\s*(?:=>|->|=|\s)\s*(data-\d{8}T\d{4}-structure-\d{8}T\d{4}|structure-\d{8}T\d{4})$/.exec(line);
    if (!m) {
      diag.add('E417', rule, `«${clip(line)}»`);
      return;
    }
    const parsed = parseDirectUrl(m[1]);
    if (!parsed.ok) {
      for (const p of parsed.problems) diag.add(p.code, rule, p.message);
      return;
    }
    const labels = m[2].match(/\d{8}T\d{4}/g);
    if (!labels.every(isValidLabel)) {
      diag.add('E411', rule, `«${m[2]}»`);
      return;
    }
    if (map.has(parsed.href) && map.get(parsed.href).key !== m[2]) {
      diag.add('E416', rule, `для ссылки «${clip(m[1])}» заданы разные ключи`);
      return;
    }
    map.set(parsed.href, { key: m[2], url: m[1], used: false, line: i + 1 });
  });
  return map;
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

  const plan = {
    labels: { D: null, S: null },
    labelSources: { D: null, S: null },
    clock: null,
    fileNames: { passport: PASSPORT_FILE, data: null, structure: null, report: REPORT_FILE },
    versionRows: [],
    currentDataUrl: null,
    currentStructureUrl: null,
    structureReused: false,
    passportUrl: null,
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

  // ── Чтение ссылочных полей паспорта ────────────────────────────────────
  /** @param {boolean} allowDir допускается каталог на сайте (поля H, P и Q) */
  function readUrls(entry, allowedExt, single, allowDir) {
    const out = [];
    if (!entry || !entry.cell) return out;
    const { urls, problems } = cellUrls(entry.cell);
    for (const p of problems) diag.add(p.code, cellWhere(entry), p.message);
    if (single && urls.length > 1) {
      diag.add('E401', cellWhere(entry), `в поле «${entry.field.header}» ожидается одна ссылка, указано ${urls.length}`);
    }
    urls.forEach((text, i) => {
      const parsed = allowDir ? parseSiteUrl(text) : parseDirectUrl(text);
      const rule = urls.length > 1 ? `строка ${i + 1} в ячейке` : '';
      if (!parsed.ok) {
        for (const p of parsed.problems) diag.add(p.code, cellWhere(entry, rule), p.message);
        return;
      }
      if (parsed.kind === 'dir') {
        // Каталог на сайте: имя формируемого файла дописывается при конвертировании.
        parsed.entry = entry;
        parsed.rule = rule;
        out.push(parsed);
        return;
      }
      if (!allowedExt.includes(parsed.ext)) {
        diag.add('E405', cellWhere(entry, rule), `«${parsed.fileName}»: допустимы расширения ${allowedExt.map((e) => '.' + e).join(', ')}`);
        return;
      }
      parsed.entry = entry;
      parsed.rule = rule;
      out.push(parsed);
    });
    return out;
  }

  const isDir = (u) => u.kind === 'dir';
  const isFile = (u) => u.kind !== 'dir';
  const hList = readUrls(f.dataUrl, DATA_EXT, true, true);
  const hOne = hList.length === 1 ? hList[0] : null;
  const H = hOne && isFile(hOne) ? hOne : null; // явная ссылка на файл набора
  const hDir = hOne && isDir(hOne) ? hOne : null; // каталог набора на сайте
  const pAll = readUrls(f.dataVersions, DATA_EXT, false, true);
  const pList = pAll.filter(isFile);
  const pDirs = pAll.filter(isDir);
  const qAll = readUrls(f.structureVersions, STRUCTURE_EXT, false, true);
  const qList = qAll.filter(isFile);
  const qDirs = qAll.filter(isDir);

  // Поле J: текстовое описание, имя файла структуры либо прямой URL структуры.
  let jUrl = null;
  let jFileName = null;
  const jEntry = f.structureDesc;
  if (jEntry && jEntry.cell) {
    const hasHttpLink = jEntry.cell.links.some((l) => /^https?:\/\//i.test(l));
    if (hasHttpLink || /^https?:\/\//i.test(jEntry.text)) {
      const list = readUrls(jEntry, STRUCTURE_EXT, true, false);
      if (list.length === 1) jUrl = list[0];
    } else if (/^[^\s/\\]+\.[A-Za-z0-9]{1,5}$/.test(jEntry.text)) {
      jFileName = jEntry.text;
    }
  }

  const history = parseHistoryKeys(settings.historyKeys, diag);

  // ── Разбор версий из P и Q ─────────────────────────────────────────────
  const structures = new Map(); // key → { key, S, url, href, ext, where }
  const dataVersions = new Map(); // key → { key, D, S, url, href, ext, where }

  function keyFor(parsed, re, manualCurrentName, manualCurrentKey) {
    const { stem } = splitName(parsed.fileName);
    if (re.test(stem)) return stem;
    const mapped = history.get(parsed.href);
    if (mapped) {
      mapped.used = true;
      if (re.test(mapped.key)) return mapped.key;
      diag.add('E417', ruleWhere(`Параметры: соответствия исторических ссылок, строка ${mapped.line}`), `ключ «${mapped.key}» не подходит для ссылки «${clip(parsed.original)}»`);
      return null;
    }
    if (manualCurrentName && parsed.fileName === manualCurrentName && manualCurrentKey) return manualCurrentKey;
    diag.add('E414', cellWhere(parsed.entry, parsed.rule), `«${clip(parsed.original)}»`);
    return null;
  }

  // ── Метки версий ───────────────────────────────────────────────────────
  // Порядок источников: параметры → версионное имя файла в ссылке H → (для S) последняя
  // опубликованная структура из Q → текущее время.
  const hLabels = H ? labelsFromFileName(H.fileName) : null;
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
  } else if (hLabels) {
    D = hLabels.D;
    sources.D = 'passport';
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
    else if (sources.D === 'passport') diag.add('E412', cellWhere(H.entry), text);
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
  } else if (hLabels) {
    S = hLabels.S;
    sources.S = 'passport';
  } else {
    const published = latestPublishedStructure();
    if (published) {
      S = published;
      sources.S = 'published';
    } else if (clockLabel && (!D || clockLabel <= D)) {
      S = clockLabel;
      sources.S = 'clock';
      clockUsed = true;
    } else if (D) {
      // Метка D задана вручную и раньше текущего времени: первая структура получает ту же метку.
      S = D;
      sources.S = 'data';
    } else {
      S = null;
    }
  }

  /** Последняя опубликованная структура из Q (не позднее метки D). */
  function latestPublishedStructure() {
    const known = [];
    for (const q of qList) {
      const m = RE_STRUCTURE_KEY.exec(splitName(q.fileName).stem) || RE_STRUCTURE_KEY.exec((history.get(q.href) || {}).key || '');
      if (m && isValidLabel(m[1])) known.push(m[1]);
    }
    const eligible = known.filter((s) => !D || s <= D).sort();
    return eligible.length ? eligible[eligible.length - 1] : null;
  }

  if (D && S && S > D) {
    diag.add('E413', ruleWhere('Параметры: метки версий'), `S = ${S}, D = ${D}`);
  }
  plan.labels = { D, S };
  plan.labelSources = sources;
  plan.clock = clockUsed ? clock : null;
  const curDataKey = D && S ? `data-${D}-structure-${S}` : null;
  const curStructKey = S ? `structure-${S}` : null;

  // ── Имена файлов ───────────────────────────────────────────────────────
  if (parser) {
    plan.fileNames.data = curDataKey ? `${curDataKey}.${format}` : null;
    plan.fileNames.structure = curStructKey ? `${curStructKey}.${structExt}` : null;
  } else {
    const defaults = defaultFileNames(format);
    const dataName = (settings.manual.dataFileName || '').trim() || defaults.data;
    const structName = (settings.manual.structureFileName || '').trim() || defaults.structure;
    const okData = checkFileName(dataName, format, 'имя файла набора', diag);
    const okStruct = checkFileName(structName, structExt, 'имя файла структуры', diag);
    const reserved = [PASSPORT_FILE, REPORT_FILE];
    const lower = (s) => s.toLowerCase();
    if (okData && okStruct && lower(dataName) === lower(structName)) {
      diag.add('E503', ruleWhere('Параметры: имена файлов'), `«${dataName}»`);
    }
    for (const [name, ok] of [[dataName, okData], [structName, okStruct]]) {
      if (ok && reserved.map(lower).includes(lower(name))) {
        diag.add('E503', ruleWhere('Параметры: имена файлов'), `имя «${name}» занято служебным файлом комплекта`);
      }
    }
    plan.fileNames.data = okData ? dataName : null;
    plan.fileNames.structure = okStruct ? structName : null;
  }
  const names = plan.fileNames;

  // ── Версии структуры из Q ──────────────────────────────────────────────
  function addVersion(map, version, where) {
    const prev = map.get(version.key);
    if (prev) {
      if (prev.href === version.href) diag.add('W420', where, `«${clip(version.url)}»`);
      else diag.add('E416', where, `ключу ${version.key} соответствуют разные ссылки: «${clip(prev.url)}» и «${clip(version.url)}»`);
      return;
    }
    map.set(version.key, version);
  }

  for (const q of qList) {
    const key = keyFor(q, RE_STRUCTURE_KEY, parser ? null : names.structure, curStructKey);
    if (!key) continue;
    const label = RE_STRUCTURE_KEY.exec(key)[1];
    const where = cellWhere(q.entry, q.rule);
    if (!isValidLabel(label)) {
      diag.add('E411', where, `«${key}»`);
      continue;
    }
    addVersion(structures, { key, S: label, url: q.original, href: q.href, ext: q.ext, fileName: q.fileName, where }, where);
  }
  for (const p of pList) {
    const key = keyFor(p, RE_DATA_KEY, parser ? null : names.data, curDataKey);
    if (!key) continue;
    const m = RE_DATA_KEY.exec(key);
    const where = cellWhere(p.entry, p.rule);
    if (!isValidLabel(m[1]) || !isValidLabel(m[2])) {
      diag.add('E411', where, `«${key}»`);
      continue;
    }
    addVersion(dataVersions, { key, D: m[1], S: m[2], url: p.original, href: p.href, ext: p.ext, fileName: p.fileName, where }, where);
  }
  for (const [, h] of history) {
    if (!h.used) diag.add('W425', ruleWhere(`Параметры: соответствия исторических ссылок, строка ${h.line}`), `«${clip(h.url)}»`);
  }

  // ── Текущая ссылка на данные ───────────────────────────────────────────
  if (names.data) {
    const candidates = [];
    if (base) candidates.push({ title: 'базовый URL + имя файла', url: base + names.data, where: ruleWhere('Параметры: публичный базовый URL') });
    if (H) {
      if (H.fileName !== names.data) {
        diag.add('E407', cellWhere(H.entry), `в ссылке указан файл «${H.fileName}», формируется «${names.data}»`);
      } else {
        candidates.push({ title: 'ячейка ' + H.entry.addr, url: H.original, where: cellWhere(H.entry) });
      }
    }
    if (hDir) {
      candidates.push({ title: `каталог из ячейки ${hDir.entry.addr} + имя файла`, url: hDir.base + names.data, where: cellWhere(hDir.entry) });
    }
    for (const d of pDirs) {
      candidates.push({ title: `каталог из ячейки ${d.entry.addr} + имя файла`, url: d.base + names.data, where: cellWhere(d.entry, d.rule) });
    }
    const fromP = curDataKey ? dataVersions.get(curDataKey) : null;
    if (fromP) {
      if (fromP.fileName !== names.data) {
        diag.add('E407', fromP.where, `для версии ${curDataKey} указан файл «${fromP.fileName}», формируется «${names.data}»`);
      } else {
        candidates.push({ title: 'версии данных (ячейка ' + fromP.where.cell + ')', url: fromP.url, where: fromP.where });
      }
    }
    if (candidates.length) {
      const chosen = candidates[0];
      for (const c of candidates.slice(1)) {
        if (!sameUrl(c.url, chosen.url)) {
          diag.add('E407', c.where, `«${clip(c.url)}» (${c.title}) расходится с «${clip(chosen.url)}» (${chosen.title})`);
        }
      }
      plan.currentDataUrl = chosen.url;
    }
  }
  if (parser && !plan.currentDataUrl && names.data) {
    diag.add('E409', f.dataUrl ? cellWhere(f.dataUrl) : ruleWhere('паспорт'), `ожидается ссылка на файл «${names.data}» или на каталог набора`);
  }

  // Адрес паспорта для записи реестра: если не задан в параметрах — meta.csv в каталоге набора.
  if (!plan.passportUrl && (settings.passportUrl || '').trim() === '' && plan.currentDataUrl) {
    plan.passportUrl = directoryOf(plan.currentDataUrl) + PASSPORT_FILE;
  }
  if (parser && !plan.passportUrl && (settings.passportUrl || '').trim() === '') {
    diag.add('W422', ruleWhere('Параметры: адрес паспорта'));
  }

  // ── Текущая ссылка на структуру ────────────────────────────────────────
  if (names.structure) {
    const candidates = [];
    if (base) candidates.push({ title: 'базовый URL + имя файла', url: base + names.structure, where: ruleWhere('Параметры: публичный базовый URL') });
    if (jUrl) {
      if (jUrl.fileName !== names.structure) {
        diag.add('E219', cellWhere(jEntry), `в ссылке указан файл «${jUrl.fileName}», формируется «${names.structure}»`);
      } else {
        candidates.push({ title: 'ячейка ' + jEntry.addr, url: jUrl.original, where: cellWhere(jEntry) });
      }
    } else if (jFileName && jFileName !== names.structure) {
      diag.add('E219', cellWhere(jEntry), `указано имя «${jFileName}», формируется «${names.structure}»`);
    }
    const fromQ = curStructKey ? structures.get(curStructKey) : null;
    if (fromQ) {
      if (fromQ.fileName !== names.structure) {
        diag.add('E408', fromQ.where, `для версии ${curStructKey} указан файл «${fromQ.fileName}», формируется «${names.structure}»`);
      } else {
        candidates.push({ title: 'версии структуры (ячейка ' + fromQ.where.cell + ')', url: fromQ.url, where: fromQ.where });
        plan.structureReused = true;
      }
    }
    for (const d of qDirs) {
      candidates.push({ title: `каталог из ячейки ${d.entry.addr} + имя файла`, url: d.base + names.structure, where: cellWhere(d.entry, d.rule) });
    }
    if (candidates.length === 0 && plan.currentDataUrl) {
      // Ссылка на структуру в паспорте не указана: файл структуры размещается рядом с файлом набора.
      candidates.push({ title: 'каталог текущей ссылки на данные + имя файла', url: directoryOf(plan.currentDataUrl) + names.structure, where: ruleWhere('текущая версия структуры') });
    }
    if (candidates.length) {
      const chosen = candidates[0];
      for (const c of candidates.slice(1)) {
        if (!sameUrl(c.url, chosen.url)) {
          diag.add('E408', c.where, `«${clip(c.url)}» (${c.title}) расходится с «${clip(chosen.url)}» (${chosen.title})`);
        }
      }
      plan.currentStructureUrl = chosen.url;
    }
  }
  if (parser && !plan.currentStructureUrl && names.structure) {
    diag.add('E410', f.structureVersions ? cellWhere(f.structureVersions) : ruleWhere('паспорт'), `ожидается ссылка на файл «${names.structure}» или на каталог набора`);
  }

  // ── Сведение текущей пары и истории ────────────────────────────────────
  if (plan.currentStructureUrl && curStructKey) {
    structures.set(curStructKey, {
      key: curStructKey,
      S,
      url: plan.currentStructureUrl,
      href: normalizeUrl(plan.currentStructureUrl),
      ext: structExt,
      fileName: names.structure,
      where: ruleWhere('текущая версия структуры'),
      current: true,
    });
  }
  if (plan.currentDataUrl && curDataKey) {
    dataVersions.set(curDataKey, {
      key: curDataKey,
      D,
      S,
      url: plan.currentDataUrl,
      href: normalizeUrl(plan.currentDataUrl),
      ext: format,
      fileName: names.data,
      where: f.dataUrl && f.dataUrl.text ? cellWhere(f.dataUrl) : ruleWhere('текущая версия данных'),
      current: true,
    });
  }

  const byD = new Map();
  for (const v of dataVersions.values()) {
    const sKey = `structure-${v.S}`;
    const st = structures.get(sKey);
    if (!st) {
      // Для текущей версии в режиме HTML-парсера отсутствие структуры уже отражено ошибкой E410.
      if (!(v.current && parser)) diag.add('E415', v.where, `для ${v.key} не найдена запись ${sKey}`);
    } else if (STRUCTURE_EXT_OF[v.ext] !== st.ext) {
      diag.add('E405', v.where, `набор «${v.fileName}» и структура «${st.fileName}» имеют несоответствующие друг другу форматы`);
    }
    if (v.S > v.D) diag.add('E413', v.where, `в ключе ${v.key} метка структуры позже метки данных`);
    const same = byD.get(v.D);
    if (same && same.key !== v.key) {
      diag.add('E416', v.where, `версия данных ${v.D} указана с разными структурами: ${same.key} и ${v.key}`);
    } else {
      byD.set(v.D, v);
    }
    if (!v.current) {
      if (D && v.D > D) diag.add('E427', v.where, `${v.key} новее текущей метки D = ${D}`);
      if (v.ext !== format) diag.add('W421', v.where, `«${v.fileName}»`);
      if (S && v.S > S && (!D || v.D <= D)) diag.add('W428', v.where, `${v.key}: структура ${v.S} новее текущей ${S}`);
    }
  }

  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  const dataSorted = Array.from(dataVersions.values()).sort((a, b) => desc(a.D, b.D) || desc(a.S, b.S));
  const structSorted = Array.from(structures.values()).sort((a, b) => desc(a.S, b.S));
  plan.versionRows = dataSorted.map((v) => [v.key, v.url]).concat(structSorted.map((v) => [v.key, v.url]));
  plan.dataVersions = dataSorted.map((v) => ({ key: v.key, url: v.url, current: !!v.current }));
  plan.structureVersions = structSorted.map((v) => ({ key: v.key, url: v.url, current: !!v.current }));

  if (!parser && plan.versionRows.length === 0) {
    plan.notes.push('Публичные URL не заданы: версионные строки data-… и structure-… в meta.csv опущены.');
  }
  const auto = [];
  if (pAll.length === 0 && plan.currentDataUrl && curDataKey) auto.push(curDataKey);
  if (qAll.length === 0 && plan.currentStructureUrl && curStructKey) auto.push(curStructKey);
  if (auto.length) {
    plan.notes.push(`Поля версий в паспорте не заполнены: ${auto.length > 1 ? 'записи' : 'запись'} ${auto.join(' и ')} в meta.csv ${auto.length > 1 ? 'сформированы' : 'сформирована'} автоматически.`);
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

module.exports = { planPublication, needsClock, labelsFromDataUrl, defaultFileNames, isValidLabel, STRUCTURE_EXT_OF, PASSPORT_FILE, REPORT_FILE, RE_DATA_KEY, RE_STRUCTURE_KEY };
