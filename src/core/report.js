'use strict';
/**
 * Отчёт о проверке validation-report.txt (раздел 6 ТЗ).
 * Кодировка UTF-8, окончания строк CRLF. Сведения о запуске и путях допускаются
 * только в отчёте; паспорт, набор и структура от них не зависят.
 */

const { LEVEL_TEXT } = require('./diagnostics');
const { toCsv } = require('./serialize');
const { describeClockSource } = require('./clock');

/** Первая строка отчёта; по ней приложение узнаёт собственный комплект. */
const REPORT_SIGNATURE = 'Отчёт о проверке — Конвертер открытых данных';
const KIT_SECTION = '[Файлы комплекта]';

const SCENARIO_TITLE = { manual: 'Ручная загрузка', parser: 'Импорт через HTML-парсер' };

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalTime(date) {
  const offMin = -date.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const off = `${sign}${pad2(Math.floor(Math.abs(offMin) / 60))}:${pad2(Math.abs(offMin) % 60)}`;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())} (UTC${off})`;
}

function diagnosticWhere(d) {
  const parts = [];
  if (d.book) parts.push(d.book);
  if (d.sheet) parts.push(`лист «${d.sheet}»`);
  if (d.cell) parts.push(`ячейка ${d.cell}`);
  if (d.rule) parts.push(d.rule);
  return parts.join(', ');
}

/**
 * @param {object} p
 * @param {object} p.result     результат проверки (runCheck)
 * @param {object} p.run        { appVersion, startedAt: Date, operation: 'check'|'export', kitDir?: string }
 * @param {{name:string,size:number,sha256:string}[]} [p.kitFiles] файлы комплекта (при выгрузке)
 */
function buildReport({ result, run, kitFiles }) {
  const L = [];
  const s = result.settings;
  L.push(REPORT_SIGNATURE);
  L.push(`Версия приложения: ${run.appVersion}`);
  L.push(`Дата и время запуска: ${formatLocalTime(run.startedAt)}`);
  L.push(`Операция: ${run.operation === 'export' ? 'формирование комплекта' : 'проверка без записи комплекта'}`);
  L.push('');
  L.push('[Источники]');
  for (const [title, src] of [['Паспорт', result.sources.passport], ['Набор данных', result.sources.dataset]]) {
    if (!src) continue;
    L.push(`${title}: ${src.path}`);
    L.push(`  лист: ${src.sheet ? '«' + src.sheet + '»' : 'не определён'}; формат книги: ${src.kind ? src.kind.toUpperCase() : 'не определён'}; SHA-256: ${src.sha256 || 'не вычислен'}`);
  }
  L.push('');
  L.push('[Параметры]');
  L.push(`Сценарий подготовки: ${SCENARIO_TITLE[s.scenario]}`);
  L.push(`Формат набора: ${s.format.toUpperCase()}`);
  if (s.scenario === 'parser') {
    L.push(`Публичный базовый URL: ${s.baseUrl || 'не задан'}`);
    L.push(`Адрес паспорта: ${s.passportUrl || (s.baseUrl ? 'по базовому URL' : 'не задан')}`);
  } else {
    L.push(`Основа имени файла набора: ${(result.baseNames && result.baseNames.data) || 'data'}`);
    L.push(`Основа имени файла структуры: ${(result.baseNames && result.baseNames.structure) || 'structure'}`);
  }
  L.push(`URL версии методических рекомендаций: ${s.standardUrl || 'не задан'}`);
  const labelSource = (which) => {
    const source = result.labelSources ? result.labelSources[which] : null;
    if (source === 'manual') return ' (задана в параметрах)';
    if (source === 'passport') return ' (из имени файла в ссылке на открытые данные)';
    if (source === 'published') return ' (последняя опубликованная структура из паспорта)';
    if (source === 'data') return ' (совпадает с меткой D)';
    if (source === 'clock') return ` (текущее время: ${describeClockSource(result.clock)})`;
    return '';
  };
  L.push(`Метка версии данных (D): ${result.labels.D || 'не определена'}${labelSource('D')}`);
  L.push(`Метка версии структуры (S): ${result.labels.S || 'не определена'}${labelSource('S')}`);
  L.push(`Текстовые столбцы: ${s.textColumns || 'не заданы'}`);
  if (s.historyKeys.trim()) {
    L.push('Исторические версии:');
    for (const line of s.historyKeys.split('\n')) if (line.trim()) L.push('  ' + line.trim());
  }
  if (s.previousStructurePath) L.push(`Файл прежней структуры для сверки: ${s.previousStructurePath}`);
  L.push('');
  L.push('[Итог]');
  const c = result.counts;
  if (result.ok) {
    L.push(run.operation === 'export' ? 'Результат: ошибок нет, комплект сформирован.' : 'Результат: ошибок нет, комплект готов к выгрузке.');
  } else {
    L.push('Результат: обнаружены ошибки, комплект не сформирован.');
  }
  L.push(`Записей: ${c.records === null ? 'не определено' : c.records}; полей: ${c.fields === null ? 'не определено' : c.fields}`);
  L.push(`Ошибок: ${c.errors}; предупреждений: ${c.warnings}`);
  if (run.kitDir) L.push(`Каталог комплекта: ${run.kitDir}`);
  for (const note of result.notes) L.push(`Примечание: ${note}`);
  L.push('');
  L.push(KIT_SECTION);
  if (kitFiles && kitFiles.length) {
    for (const f of kitFiles) L.push(`${f.name}; ${f.size} байт; SHA-256 ${f.sha256}`);
    L.push(`${result.files.report}`);
  } else {
    for (const name of [result.files.passport, result.files.data, result.files.structure, result.files.report]) {
      if (name) L.push(`${name}; не записан`);
    }
  }
  L.push('');
  L.push('[Запись реестра наборов]');
  const reg = result.registry;
  if (reg.identifier && reg.title && reg.format) {
    L.push('Добавьте запись в существующий реестр поставщика (колонки property,title,value,format):');
    L.push(`  Идентификатор: ${reg.identifier}`);
    L.push(`  Название: ${reg.title}`);
    L.push(`  URL паспорта: ${reg.url || 'не определён — задайте публичный базовый URL или адрес паспорта'}`);
    L.push(`  Формат: ${reg.format}`);
    if (reg.url) L.push('  Строка CSV: ' + toCsv([[reg.identifier, reg.title, reg.url, reg.format]]).trimEnd());
  } else {
    L.push('Запись не сформирована: в паспорте не определены идентификатор, название или формат.');
  }
  L.push('');
  L.push('[Диагностика]');
  if (result.diagnostics.length === 0) {
    L.push('Замечаний нет.');
  } else {
    result.diagnostics.forEach((d, i) => {
      L.push(`${i + 1}. ${LEVEL_TEXT[d.level]} ${d.code} — ${diagnosticWhere(d) || 'общее правило'}`);
      L.push(`   Причина: ${d.message}`);
      L.push(`   Способ исправления: ${d.fix}`);
    });
  }
  if (run.writeProblem) {
    L.push('');
    L.push('[Запись результата]');
    L.push(run.writeProblem);
  }
  L.push('');
  return L.join('\r\n');
}

/** Имена файлов прежнего комплекта из его отчёта; null — если это не отчёт приложения. */
function parseKitFileList(reportText) {
  const lines = String(reportText).split(/\r?\n/);
  if (lines[0] !== REPORT_SIGNATURE) return null;
  const start = lines.indexOf(KIT_SECTION);
  if (start < 0) return null;
  const names = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === '' || line.startsWith('[')) break;
    names.push(line.split(';')[0].trim());
  }
  return names.filter((n) => n !== '');
}

module.exports = { buildReport, parseKitFileList, REPORT_SIGNATURE, SCENARIO_TITLE, diagnosticWhere };
