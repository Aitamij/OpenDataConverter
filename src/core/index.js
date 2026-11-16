'use strict';
/**
 * Ядро конвертера: чтение книг, проверка, формирование и запись комплекта.
 * Не зависит от графического интерфейса и используется во всех сборках.
 */

const fs = require('fs');
const path = require('path');
const { Diagnostics } = require('./diagnostics');
const { openWorkbook, suitableSheets, fileSha256, BookError, SUPPORTED_EXT } = require('./workbook');
const { PASSPORT_FIELDS, readPassportSheet, validatePassport } = require('./passport');
const { readDatasetSheet } = require('./dataset');
const template = require('./template');
const { planPublication, planDataFiles, needsClock, isValidLabel, templateFileNames, STRUCTURE_EXT_OF, DEFAULT_BASE_NAMES, PASSPORT_FILE, REPORT_FILE } = require('./publication');
const { currentTime, labelFromDate } = require('./clock');
const serialize = require('./serialize');
const { verifyArtifacts } = require('./verify');
const { buildReport, SCENARIO_TITLE } = require('./report');
const { writeKit, WriteError, cleanupTemp, inspectTarget } = require('./writer');

const APP_VERSION = require('../../package.json').version;
const FORMATS = ['csv', 'xml', 'json'];
const SCENARIOS = ['manual', 'parser'];
const PREVIEW_ROWS = 20;
/** Минимальное число записей: § 6.2.3 (ручная загрузка) и § 6.3.2.2 (HTML-парсер) методических рекомендаций. */
const MIN_RECORDS = { manual: 2, parser: 10 };
const MIN_FIELDS = 2;
const DEFAULT_TEXT_COLUMNS = 'КЛАДР';
/** Режимы работы: комплект с паспортом либо только файлы набора и структуры (паспорт не выбран). */
const MODE_KIT = 'kit';
const MODE_DATA = 'data';
const MODE_TITLE = { [MODE_KIT]: 'комплект с паспортом', [MODE_DATA]: 'только набор и структура, паспорт не выбран' };

/** Режим задания: без книги паспорта формируются только файлы набора и структуры. */
function jobMode(settings) {
  return settings.passport.path === '' ? MODE_DATA : MODE_KIT;
}

/**
 * Тексты файла набора и файла структуры в заданном формате.
 * @param {object} dataset набор по шаблону формата (template.applyTemplates)
 */
function serializeDataset(dataset, format) {
  if (format === 'csv') return { data: serialize.datasetCsv(dataset), structure: serialize.structureCsv(dataset) };
  if (format === 'xml') return { data: serialize.datasetXml(dataset), structure: serialize.structureXsd(dataset) };
  return { data: serialize.datasetJson(dataset), structure: serialize.structureJsonSchema(dataset) };
}

class CancelledError extends Error {
  constructor() {
    super('Операция отменена');
    this.cancelled = true;
  }
}

/** Приведение параметров задания к полному виду со значениями по умолчанию. */
function normalizeJob(job) {
  const j = job || {};
  const str = (v) => (v == null ? '' : String(v));
  const manual = j.manual || {};
  return {
    format: FORMATS.includes(j.format) ? j.format : 'csv',
    scenario: SCENARIOS.includes(j.scenario) ? j.scenario : 'manual',
    passport: { path: str(j.passport && j.passport.path), sheet: str(j.passport && j.passport.sheet) },
    dataset: { path: str(j.dataset && j.dataset.path), sheet: str(j.dataset && j.dataset.sheet) },
    // Шаблоны набора данных по форматам: наименования, описания и имена полей (template.js).
    templates: template.normalizeTemplates(j.templates),
    textColumns: j.textColumns === undefined ? DEFAULT_TEXT_COLUMNS : str(j.textColumns).trim(),
    manual: { dataFileName: str(manual.dataFileName).trim(), structureFileName: str(manual.structureFileName).trim() },
    baseUrl: str(j.baseUrl).trim(),
    passportUrl: str(j.passportUrl).trim(),
    standardUrl: str(j.standardUrl).trim(),
    dataLabel: str(j.dataLabel).trim(),
    structureLabel: str(j.structureLabel).trim(),
    historyKeys: str(j.historyKeys).replace(/\r\n?/g, '\n'),
    previousStructurePath: str(j.previousStructurePath).trim(),
    // Решение пользователя о ссылке H без «/» в конце и без расширения: 'dir' — каталог, 'file' — файл.
    dataUrlMode: j.dataUrlMode === 'dir' || j.dataUrlMode === 'file' ? j.dataUrlMode : '',
    // Текущее время, уже полученное при проверке: выгрузка использует те же метки версий.
    clockLabel: isValidLabel(str(j.clockLabel)) ? str(j.clockLabel) : '',
    clockSource: j.clockSource === 'ntp' ? 'ntp' : 'system',
    clockServer: str(j.clockServer),
  };
}

/**
 * Сведения о книге для интерфейса: формат и список листов.
 * @returns {{ok:boolean, fileName:string, kind?:string, sheets?:object[], suitable?:string[], error?:{code:string,message:string}}}
 */
function inspectBook(filePath) {
  const fileName = path.basename(filePath);
  try {
    const book = openWorkbook(filePath);
    return { ok: true, fileName, kind: book.kind, sheets: book.sheets, suitable: suitableSheets(book) };
  } catch (e) {
    if (e instanceof BookError) return { ok: false, fileName, error: { code: e.code, message: e.message } };
    return { ok: false, fileName, error: { code: 'E105', message: `«${fileName}»: ${e.message}` } };
  }
}

/** Открытие книги и выбор листа с записью диагностики. */
function loadSource(source, title, diag) {
  const info = { path: source.path, fileName: source.path ? path.basename(source.path) : '', sheet: '', kind: '', sha256: '', model: null };
  if (!source.path) {
    diag.add('E101', { rule: title }, 'книга не выбрана');
    return info;
  }
  let book;
  try {
    book = openWorkbook(source.path);
  } catch (e) {
    const code = e instanceof BookError ? e.code : 'E105';
    diag.add(code, { book: info.fileName }, e instanceof BookError ? e.message.replace(/^«[^»]*»:\s*/, '') : e.message);
    return info;
  }
  info.kind = book.kind;
  info.sha256 = book.sha256;
  const suitable = suitableSheets(book);
  const visible = book.sheets.filter((s) => s.visible).map((s) => s.name);
  let sheetName = source.sheet;
  if (sheetName) {
    if (!visible.includes(sheetName)) {
      diag.add('E106', { book: info.fileName, sheet: sheetName }, `лист «${sheetName}»; видимые листы: ${visible.map((n) => '«' + n + '»').join(', ') || 'нет'}`);
      return info;
    }
  } else if (suitable.length === 1) {
    sheetName = suitable[0];
  } else if (suitable.length === 0) {
    diag.add('E108', { book: info.fileName });
    return info;
  } else {
    diag.add('E107', { book: info.fileName }, suitable.map((n) => '«' + n + '»').join(', '));
    return info;
  }
  info.sheet = sheetName;
  info.model = book.getSheet(sheetName);
  return info;
}

/**
 * Проверка задания без записи комплекта.
 *
 * Если книга паспорта не выбрана (пустой путь), проверяется только набор данных, а результат —
 * файлы набора и структуры во всех форматах без meta.csv (см. runDataCheck).
 *
 * @param {object} job    параметры задания (см. normalizeJob)
 * @param {object} [hooks] { onStage(text), isCancelled(), currentTime() }
 *   currentTime — необязательная замена источника времени: () => Promise<{ date, source, server }>
 * @returns {Promise<object>} результат; свойство artifacts (не перечислимое) содержит готовые файлы
 */
async function runCheck(job, hooks = {}) {
  const settings = normalizeJob(job);
  const diag = new Diagnostics();
  const stage = (text) => {
    if (hooks.isCancelled && hooks.isCancelled()) throw new CancelledError();
    if (hooks.onStage) hooks.onStage(text);
  };
  if (jobMode(settings) === MODE_DATA) return runDataCheck(settings, diag, stage, hooks);
  const format = settings.format;

  stage('Чтение книги паспорта');
  const pSrc = loadSource(settings.passport, 'Паспорт', diag);
  stage('Чтение книги набора данных');
  const dSrc = loadSource(settings.dataset, 'Набор данных', diag);

  let passport = null;
  let meta = {};
  let dates = {};
  let plan = null;
  const pCtx = { diag, book: pSrc.fileName, sheet: pSrc.sheet };
  if (pSrc.model) {
    stage('Проверка паспорта');
    passport = readPassportSheet(pSrc.model, pCtx);
    ({ meta, dates } = validatePassport(passport, pCtx, { scenario: settings.scenario, format, standardUrl: settings.standardUrl }));
    // Метки версий, не заданные вручную и не определяемые ссылкой H, берутся из текущего времени.
    let clock = null;
    if (settings.clockLabel) {
      clock = { label: settings.clockLabel, source: settings.clockSource, server: settings.clockServer };
    } else if (needsClock(passport, settings)) {
      stage('Получение текущего времени');
      const now = await (hooks.currentTime || currentTime)();
      clock = { label: labelFromDate(now.date), source: now.source === 'ntp' ? 'ntp' : 'system', server: now.server || '' };
    }
    plan = planPublication({ passport, meta, dates, settings, format, ctx: pCtx, clock });
  }

  // Шаблон выбранного формата обязателен: из него берутся наименования и имена полей.
  stage('Проверка шаблона набора данных');
  const spec = template.validateTemplate(format, settings.templates[format], diag);
  if (!spec) diag.add('E601', { rule: 'Шаблон набора данных' }, `формат ${format.toUpperCase()}: для конвертации с паспортом нужен шаблон выбранного формата`);

  let dataset = null;
  let views = {};
  const dCtx = { diag, book: dSrc.fileName, sheet: dSrc.sheet };
  if (dSrc.model) {
    stage('Проверка набора данных');
    dataset = readDatasetSheet(dSrc.model, dCtx, { textColumns: settings.textColumns, templateHeaders: spec ? [spec.headers] : [] });
    if (dataset) {
      if (spec) views = template.applyTemplates(dataset, [spec], dCtx);
      const minRecords = MIN_RECORDS[settings.scenario];
      if (dataset.rows.length < minRecords) {
        const basis = settings.scenario === 'parser' ? '§ 6.3.2.2 методических рекомендаций' : 'правило конвертера на основе § 6.2.3 методических рекомендаций';
        diag.add('E307', { book: dSrc.fileName, sheet: dSrc.sheet, rule: `минимум записей: ${minRecords}` }, `записей ${dataset.rows.length}, требуется не менее ${minRecords} (${basis})`);
      }
      if (dataset.ncols < MIN_FIELDS) {
        diag.add('E308', { book: dSrc.fileName, sheet: dSrc.sheet, rule: `минимум полей: ${MIN_FIELDS}` }, `полей ${dataset.ncols}`);
      }
      if (format === 'xml') checkXmlCharacters(dataset, dCtx);
    }
  }

  // ── Формирование файлов ────────────────────────────────────────────────
  // Имена файлов набора и структуры известны только после определения меток версий (план публикации).
  const fileNames = plan ? plan.fileNames : { passport: PASSPORT_FILE, data: null, structure: null, report: REPORT_FILE };
  let artifacts = null;
  let structureText = null;
  const view = views[format] || null; // набор с наименованиями и именами полей из шаблона
  if (view) {
    stage('Формирование файлов набора и структуры');
    const texts = serializeDataset(view, format);
    const dataText = texts.data;
    structureText = texts.structure;
    checkPreviousStructure(settings, plan, structureText, diag);
    if (plan && !diag.hasErrors() && fileNames.data && fileNames.structure) {
      const rows = serialize.metaRows(meta, plan.versionRows);
      const buffers = {
        passport: Buffer.from(serialize.toCsv(rows), 'utf8'),
        data: Buffer.from(dataText, 'utf8'),
        structure: Buffer.from(structureText, 'utf8'),
      };
      stage('Контрольное чтение сформированных файлов');
      const ok = await verifyArtifacts({
        format,
        dataset: view,
        metaRows: rows,
        buffers,
        names: fileNames,
        fail: (message, code) => diag.add(code || 'E510', { rule: 'контрольная проверка файлов' }, message),
      });
      if (ok && !diag.hasErrors()) artifacts = buffers;
    }
  }
  if (hooks.isCancelled && hooks.isCancelled()) throw new CancelledError();

  const result = {
    ok: !diag.hasErrors() && artifacts !== null,
    appVersion: APP_VERSION,
    mode: MODE_KIT,
    modeTitle: MODE_TITLE[MODE_KIT],
    settings,
    format,
    formats: [format],
    scenario: settings.scenario,
    scenarioTitle: SCENARIO_TITLE[settings.scenario],
    counts: {
      errors: diag.errors,
      warnings: diag.warnings,
      records: dataset ? dataset.rows.length : null,
      fields: dataset ? dataset.ncols : null,
    },
    diagnostics: diag.toList(),
    files: fileNames,
    outputs: [
      { role: 'passport', format: 'csv', name: fileNames.passport },
      { role: 'data', format, name: fileNames.data },
      { role: 'structure', format, name: fileNames.structure },
    ].filter((o) => o.name),
    kitDirName: plan ? plan.kitDirName : 'opendata-kit',
    labels: plan ? plan.labels : { D: null, S: null },
    labelSources: plan ? plan.labelSources : { D: null, S: null },
    labelCells: plan ? plan.labelCells : { D: '', S: '' },
    dataUrlChoice: plan ? plan.dataUrlChoice : null,
    baseNames: plan ? plan.baseNames : DEFAULT_BASE_NAMES,
    clock: plan ? plan.clock : null,
    notes: (plan ? plan.notes : []).concat(templateNotes([spec])),
    templates: templateSummary(settings.templates),
    registry: {
      identifier: meta.identifier || '',
      title: meta.title || '',
      url: plan ? plan.passportUrl || '' : '',
      format: meta.format || '',
    },
    sources: {
      passport: { path: pSrc.path, fileName: pSrc.fileName, sheet: pSrc.sheet, kind: pSrc.kind, sha256: pSrc.sha256 },
      dataset: { path: dSrc.path, fileName: dSrc.fileName, sheet: dSrc.sheet, kind: dSrc.kind, sha256: dSrc.sha256 },
    },
    preview: buildPreview(passport, meta, plan, dataset, views, [format]),
  };
  Object.defineProperty(result, 'artifacts', { value: artifacts, enumerable: false });
  return result;
}

/** Сведения о шаблонах для окна и отчёта: какие заданы и сколько в них полей. */
function templateSummary(templates) {
  const out = {};
  for (const format of template.TEMPLATE_FORMATS) out[format] = { set: template.isTemplateSet(templates[format]), fields: template.templateFieldCount(templates[format]) };
  return out;
}

/** Примечания об именах полей, не заданных в шаблоне. */
function templateNotes(specs) {
  const notes = [];
  for (const spec of specs) {
    if (!spec || spec.format === 'csv' || spec.defaultIds === 0) continue;
    const title = spec.format.toUpperCase();
    notes.push(spec.defaultIds === spec.ncols
      ? `Имена полей в шаблоне ${title} не заданы: использованы ${spec.ids[0]}…${spec.ids[spec.ncols - 1]}.`
      : `Имена части полей в шаблоне ${title} не заданы (${spec.defaultIds} из ${spec.ncols}): для них использованы имена вида ${serialize.fieldIds(spec.ncols)[0]}.`);
  }
  return notes;
}

/**
 * Проверка без паспорта: файлы набора и структуры в форматах, для которых заданы шаблоны.
 *
 * Действуют только параметры набора: основы имён файлов, метки версий и текстовые столбцы.
 * Сценарий, адреса публикации, версия методических рекомендаций, исторические версии и файл
 * прежней структуры относятся к паспорту и не используются. Минимум записей — как при ручной загрузке.
 *
 * @returns {Promise<object>} результат; artifacts — { csv|xml|json: { data: Buffer, structure: Buffer } }
 */
async function runDataCheck(jobSettings, diag, stage, hooks) {
  const settings = Object.assign({}, jobSettings, { scenario: 'manual' });
  // Формируются только форматы с заданными шаблонами: один шаблон — два файла, три шаблона — шесть.
  const formats = template.templateFormats(settings.templates, FORMATS);
  stage('Проверка шаблонов набора данных');
  const specs = formats.map((format) => template.validateTemplate(format, settings.templates[format], diag));
  if (formats.length === 0) diag.add('E601', { rule: 'Шаблон набора данных' }, 'ни для одного формата: без паспорта файлы формируются в форматах, для которых заданы шаблоны');

  stage('Чтение книги набора данных');
  const dSrc = loadSource(settings.dataset, 'Набор данных', diag);

  let clock = null;
  if (settings.clockLabel) {
    clock = { label: settings.clockLabel, source: settings.clockSource, server: settings.clockServer };
  } else if (settings.dataLabel === '' || settings.structureLabel === '') {
    stage('Получение текущего времени');
    const now = await (hooks.currentTime || currentTime)();
    clock = { label: labelFromDate(now.date), source: now.source === 'ntp' ? 'ntp' : 'system', server: now.server || '' };
  }
  const plan = planDataFiles({ settings, clock, diag, formats });

  let dataset = null;
  let views = {};
  const dCtx = { diag, book: dSrc.fileName, sheet: dSrc.sheet };
  if (dSrc.model) {
    stage('Проверка набора данных');
    dataset = readDatasetSheet(dSrc.model, dCtx, { textColumns: settings.textColumns, templateHeaders: specs.map((spec) => spec.headers) });
    if (dataset) {
      if (specs.length) views = template.applyTemplates(dataset, specs, dCtx);
      const minRecords = MIN_RECORDS.manual;
      if (dataset.rows.length < minRecords) {
        diag.add('E307', { book: dSrc.fileName, sheet: dSrc.sheet, rule: `минимум записей: ${minRecords}` }, `записей ${dataset.rows.length}, требуется не менее ${minRecords} (правило конвертера на основе § 6.2.3 методических рекомендаций)`);
      }
      if (dataset.ncols < MIN_FIELDS) {
        diag.add('E308', { book: dSrc.fileName, sheet: dSrc.sheet, rule: `минимум полей: ${MIN_FIELDS}` }, `полей ${dataset.ncols}`);
      }
      if (formats.includes('xml')) checkXmlCharacters(dataset, dCtx);
    }
  }

  const outputs = [];
  for (const format of formats) {
    const names = plan.fileNames[format];
    if (!names) continue;
    outputs.push({ role: 'data', format, name: names.data });
    outputs.push({ role: 'structure', format, name: names.structure });
  }

  let artifacts = null;
  if (dataset && formats.length > 0 && !diag.hasErrors() && outputs.length === formats.length * 2 && formats.every((format) => views[format])) {
    stage('Формирование файлов набора и структуры');
    const built = {};
    let ok = true;
    for (const format of formats) {
      const texts = serializeDataset(views[format], format);
      const buffers = { data: Buffer.from(texts.data, 'utf8'), structure: Buffer.from(texts.structure, 'utf8') };
      stage(`Контрольное чтение сформированных файлов: ${format.toUpperCase()}`);
      const verified = await verifyArtifacts({
        format,
        dataset: views[format],
        metaRows: null,
        buffers,
        names: plan.fileNames[format],
        fail: (message, code) => diag.add(code || 'E510', { rule: 'контрольная проверка файлов' }, message),
      });
      ok = ok && verified;
      built[format] = buffers;
    }
    if (ok && !diag.hasErrors()) artifacts = built;
  }
  if (hooks.isCancelled && hooks.isCancelled()) throw new CancelledError();

  const result = {
    ok: !diag.hasErrors() && artifacts !== null,
    appVersion: APP_VERSION,
    mode: MODE_DATA,
    modeTitle: MODE_TITLE[MODE_DATA],
    settings,
    format: '',
    formats,
    scenario: '',
    scenarioTitle: '',
    counts: {
      errors: diag.errors,
      warnings: diag.warnings,
      records: dataset ? dataset.rows.length : null,
      fields: dataset ? dataset.ncols : null,
    },
    diagnostics: diag.toList(),
    files: { passport: null, data: null, structure: null, report: REPORT_FILE },
    outputs,
    // Каталог результата называется по основе имени файла набора.
    kitDirName: (plan.baseNames && plan.baseNames.data) || DEFAULT_BASE_NAMES.data,
    labels: plan.labels,
    labelSources: plan.labelSources,
    labelCells: { D: '', S: '' },
    dataUrlChoice: null,
    baseNames: plan.baseNames || DEFAULT_BASE_NAMES,
    clock: plan.clock,
    notes: plan.notes.concat(templateNotes(specs)),
    templates: templateSummary(settings.templates),
    registry: { identifier: '', title: '', url: '', format: '' },
    sources: {
      passport: null,
      dataset: { path: dSrc.path, fileName: dSrc.fileName, sheet: dSrc.sheet, kind: dSrc.kind, sha256: dSrc.sha256 },
    },
    preview: buildPreview(null, {}, null, dataset, views, formats),
  };
  Object.defineProperty(result, 'artifacts', { value: artifacts, enumerable: false });
  return result;
}

/** Символы, которые нельзя записать в XML 1.0. */
function checkXmlCharacters(dataset, ctx) {
  const { cellAddr } = require('./values');
  const report = (text, cell) => {
    const cp = serialize.findInvalidXmlChar(text);
    if (cp !== null) {
      ctx.diag.add('E116', { book: ctx.book, sheet: ctx.sheet, cell }, `символ U+${cp.toString(16).toUpperCase().padStart(4, '0')} нельзя записать в XML 1.0`);
    }
  };
  // Наименования и описания полей проверяются в шаблоне XML; здесь — только значения записей.
  dataset.rows.forEach((row, i) => row.forEach((v, c) => report(v, cellAddr(dataset.rowNumbers[i], c))));
}

/** Сверка с файлом прежней структуры, если версия структуры используется повторно. */
function checkPreviousStructure(settings, plan, structureText, diag) {
  if (!settings.previousStructurePath) return;
  const rule = { rule: 'Параметры: файл прежней структуры' };
  let previous;
  try {
    previous = fs.readFileSync(settings.previousStructurePath);
  } catch (e) {
    diag.add('E429', rule, `«${settings.previousStructurePath}»: ${e.code || e.message}`);
    return;
  }
  if (!plan || !plan.structureReused) return; // выпускается новая версия структуры — сверка не требуется
  if (!previous.equals(Buffer.from(structureText, 'utf8'))) {
    diag.add('E423', rule, `сформированная структура не совпадает с файлом «${path.basename(settings.previousStructurePath)}», а метка S = ${plan.labels.S} уже опубликована`);
  }
}

function buildPreview(passport, meta, plan, dataset, views = {}, formats = []) {
  const preview = { passport: [], meta: [], headers: [], sourceHeaders: [], descriptions: [], rows: [], totalRows: 0, previewLimit: PREVIEW_ROWS, structure: [], structures: {} };
  if (passport) {
    for (const field of PASSPORT_FIELDS) {
      const entry = passport.fields[field.id];
      const past = (entry && entry.history) || []; // ссылки на прошлые версии в ячейках ниже строки 2
      let target = field.key || '';
      if (field.id === 'dataUrl') target = 'текущая запись data-…-structure-…';
      if (field.id === 'structureDesc') target = 'текущая запись structure-… (описание — в предпросмотре)';
      if (field.id === 'dataVersions') target = 'записи data-…-structure-…';
      if (field.id === 'structureVersions') target = 'записи structure-…';
      preview.passport.push({
        n: field.n,
        header: field.header,
        cell: entry ? (past.length ? `${entry.addr}:${past[past.length - 1].addr}` : entry.addr) : '',
        value: entry ? [entry.text].concat(past.map((h) => h.text)).filter((t) => t !== '').join('\n') : '',
        found: !!entry,
        target,
        metaValue: field.key && meta[field.key] !== undefined ? meta[field.key] : '',
      });
    }
    if (plan) preview.meta = serialize.metaRows(meta, plan.versionRows);
  }
  if (dataset) {
    // Заголовки предпросмотра — наименования из шаблона первого формируемого формата;
    // sourceHeaders — заголовки строки 1 книги набора.
    const primary = formats.map((format) => views[format]).find(Boolean) || null;
    preview.sourceHeaders = dataset.headers;
    preview.headers = primary ? primary.headers : dataset.headers;
    preview.descriptions = primary ? primary.descriptions : [];
    preview.rows = dataset.rows.slice(0, PREVIEW_ROWS);
    preview.totalRows = dataset.rows.length;
    for (const format of formats) {
      const view = views[format];
      if (!view) continue;
      // В структуре CSV имени поля нет: его место занимает русское наименование.
      preview.structures[format] = view.headers.map((h, i) => ({ n: i + 1, id: format === 'csv' ? '' : view.ids[i], ru: h, en: view.descriptions[i], format: serialize.FIELD_FORMAT }));
    }
    preview.structure = (primary && preview.structures[primary.format]) || [];
  }
  return preview;
}

/** Текст отчёта для режима «Проверить» и для сохранения отчёта при ошибках. */
function buildCheckReport(result, startedAt) {
  return buildReport({ result, run: { appVersion: APP_VERSION, startedAt: startedAt || new Date(), operation: 'check' } });
}

/** Отметка времени выгрузки для имени каталога комплекта: ГГГГММДДTЧЧммсс по часам компьютера. */
function kitStamp(date) {
  const p = (n, width = 2) => String(n).padStart(width, '0');
  return `${p(date.getFullYear(), 4)}${p(date.getMonth() + 1)}${p(date.getDate())}T${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/** Имя каталога, которого ещё нет в папке результата: при совпадении добавляется номер. */
function freeKitDirName(outDir, name) {
  if (!outDir) return name;
  let candidate = name;
  for (let n = 2; n < 1000; n++) {
    let exists;
    try {
      exists = fs.existsSync(path.join(outDir, candidate));
    } catch (e) {
      exists = false;
    }
    if (!exists) return candidate;
    candidate = `${name}-${n}`;
  }
  return candidate;
}

/**
 * Формирование комплекта: повторная проверка источников и запись.
 *
 * @param {object} job
 * @param {object} opts { outDir, checked: { passportSha256, datasetSha256, clockLabel, clockSource, clockServer } }
 * @param {object} [hooks] { onStage, isCancelled, onTemp, beforeCommit, fs }
 * @returns {Promise<{status:string, result?:object, dir?:string, files?:object[], conflict?:object, writeError?:object}>}
 */
async function runExport(job, opts, hooks = {}) {
  const settings = normalizeJob(job);
  const startedAt = opts.startedAt || new Date();
  const stage = (text) => {
    if (hooks.isCancelled && hooks.isCancelled()) throw new CancelledError();
    if (hooks.onStage) hooks.onStage(text);
  };

  // Перед записью источники должны соответствовать проверенной версии.
  if (opts.checked) {
    stage('Сверка источников с проверенной версией');
    const changed = [];
    const sources = [['набора данных', settings.dataset, opts.checked.datasetSha256]];
    if (jobMode(settings) === MODE_KIT) sources.unshift(['паспорта', settings.passport, opts.checked.passportSha256]);
    for (const [title, src, expected] of sources) {
      let actual = null;
      try {
        actual = fileSha256(src.path);
      } catch (e) {
        actual = null;
      }
      if (!expected || actual !== expected) changed.push(`книга ${title} «${path.basename(src.path)}»`);
    }
    if (changed.length) {
      return { status: 'source-changed', message: `После проверки изменились источники: ${changed.join(', ')}. Повторите проверку.` };
    }
  }

  // Время, полученное при проверке, используется повторно: имена файлов и ключи версий
  // совпадают с показанными пользователю перед выгрузкой.
  if (opts.checked && isValidLabel(String(opts.checked.clockLabel || ''))) {
    settings.clockLabel = String(opts.checked.clockLabel);
    settings.clockSource = opts.checked.clockSource === 'ntp' ? 'ntp' : 'system';
    settings.clockServer = String(opts.checked.clockServer || '');
  }

  const result = await runCheck(settings, hooks);
  if (!result.ok) return { status: 'invalid', result };

  const a = result.artifacts;
  // Без паспорта записываются файлы набора и структуры всех форматов, с паспортом — комплект.
  const kitFiles = result.mode === MODE_DATA
    ? result.outputs.map((o) => ({ name: o.name, data: a[o.format][o.role] }))
    : [
      { name: result.files.passport, data: a.passport },
      { name: result.files.data, data: a.data },
      { name: result.files.structure, data: a.structure },
    ];
  const crypto = require('crypto');
  const listed = kitFiles.map((f) => ({ name: f.name, size: f.data.length, sha256: crypto.createHash('sha256').update(f.data).digest('hex') }));
  // Результат всегда записывается в новый каталог: к идентификатору набора (без паспорта —
  // к основе имени файла набора) добавляются дата и время выгрузки с точностью до секунды.
  // Существующие каталоги не заменяются.
  result.kitDirName = freeKitDirName(opts.outDir || '', `${result.kitDirName}-${kitStamp(startedAt)}`);
  const kitDir = path.join(opts.outDir || '', result.kitDirName);
  const reportText = buildReport({ result, run: { appVersion: APP_VERSION, startedAt, operation: 'export', kitDir }, kitFiles: listed });
  kitFiles.push({ name: result.files.report, data: Buffer.from(reportText, 'utf8') });

  stage('Запись файлов во временный каталог');
  try {
    const written = writeKit({
      outDir: opts.outDir,
      kitName: result.kitDirName,
      files: kitFiles,
      replace: false,
      fs: hooks.fs,
      hooks: {
        onTemp: hooks.onTemp,
        isCancelled: hooks.isCancelled,
        beforeCommit: () => {
          if (hooks.beforeCommit) hooks.beforeCommit();
          if (hooks.onStage) hooks.onStage('Публикация готового комплекта');
        },
      },
    });
    if (written.status === 'cancelled') throw new CancelledError();
    if (written.status === 'conflict') return { status: 'conflict', result, conflict: written };
    return { status: 'written', result, dir: written.dir, files: written.files, replaced: written.replaced, reportText };
  } catch (e) {
    if (e instanceof WriteError) {
      return { status: 'write-error', result, writeError: { code: e.code, message: e.message } };
    }
    throw e;
  }
}

module.exports = {
  APP_VERSION,
  FORMATS,
  SCENARIOS,
  SUPPORTED_EXT,
  STRUCTURE_EXT_OF,
  DEFAULT_TEXT_COLUMNS,
  MIN_RECORDS,
  template,
  readTemplateBook: template.readTemplateBook,
  writeTemplateBook: template.writeTemplateBook,
  MODE_KIT,
  MODE_DATA,
  PREVIEW_ROWS,
  normalizeJob,
  inspectBook,
  runCheck,
  runExport,
  buildCheckReport,
  templateFileNames,
  DEFAULT_BASE_NAMES,
  cleanupTemp,
  inspectTarget,
  CancelledError,
};
