'use strict';
/**
 * Модульные проверки ядра: нормализация значений, сериализация, ссылки,
 * поля паспорта, чтение листов и запись комплекта.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const core = require('../src/core');
const values = require('../src/core/values');
const serialize = require('../src/core/serialize');
const urls = require('../src/core/urls');
const { isValidPhone, RE_EMAIL, RE_IDENTIFIER, PASSPORT_FIELDS } = require('../src/core/passport');
const { parseTextColumnsSpec } = require('../src/core/dataset');
const { isValidLabel } = require('../src/core/publication');
const { CATALOG, Diagnostics } = require('../src/core/diagnostics');
const { readCsv } = require('../src/core/verify');
const { writeKit, inspectTarget } = require('../src/core/writer');
const { parseKitFileList, REPORT_SIGNATURE } = require('../src/core/report');
const h = require('./helpers');

const checkFixture = (job, ...args) => core.runCheck(h.withSampleTemplates(job), ...args);
const exportFixture = (job, ...args) => core.runExport(h.withSampleTemplates(job), ...args);

process.env.ODC_NO_NTP = '1';

// ── Значения ───────────────────────────────────────────────────────────────

test('числа: десятичная строка с точкой, без группировки и экспоненты', () => {
  const cases = [
    [0, '0'],
    [-0, '0'],
    [42, '42'],
    [-15, '-15'],
    [1.5, '1.5'],
    [0.1 + 0.2, '0.3'],
    [1234567.891, '1234567.891'],
    [1.5e-7, '0.00000015'],
    [1e21, '1000000000000000000000'],
    [-0.000001, '-0.000001'],
    [2900000100000, '2900000100000'],
    [4.35 * 100, '435'],
  ];
  for (const [n, s] of cases) assert.equal(values.formatNumber(n), s, String(n));
  assert.equal(values.formatNumber(NaN), null);
  assert.equal(values.formatNumber(Infinity), null);
});

test('даты табличного редактора: дата, дата со временем, время, система 1904', () => {
  assert.deepEqual(values.serialToValue(45366, 'dd.mm.yyyy', false), { kind: 'date', text: '2024-03-15', ymd: [2024, 3, 15] });
  assert.equal(values.serialToValue(45366.5, 'dd.mm.yyyy hh:mm', false).text, '2024-03-15T12:00:00');
  assert.deepEqual(values.serialToValue(0.5, 'hh:mm', false), { kind: 'time', text: '12:00:00' });
  assert.equal(values.serialToValue(59, 'dd.mm.yyyy', false).text, '1900-02-28');
  assert.equal(values.serialToValue(60, 'dd.mm.yyyy', false), null, 'несуществующее 29.02.1900');
  assert.equal(values.serialToValue(61, 'dd.mm.yyyy', false).text, '1900-03-01');
  assert.equal(values.serialToValue(0, 'dd.mm.yyyy', true).text, '1904-01-01');
  assert.equal(values.serialToValue(1.5, '[h]:mm:ss', false).text, '36:00:00');
  // Округление до секунды может перенести значение на следующие сутки.
  assert.equal(values.serialToValue(45366.999999, 'dd.mm.yyyy hh:mm:ss', false).text, '2024-03-16');
});

test('даты ODS читаются без пересчёта через часовой пояс', () => {
  assert.equal(values.odsDateToValue('2024-03-15').text, '2024-03-15');
  assert.equal(values.odsDateToValue('2024-03-15T00:00:00').text, '2024-03-15');
  assert.equal(values.odsDateToValue('2024-03-15T10:30:00').text, '2024-03-15T10:30:00');
  assert.equal(values.odsDateToValue('2024-02-30'), null);
  assert.equal(values.odsTimeToValue('PT08H05M00S').text, '08:05:00');
});

test('даты паспорта из текста: ДД.ММ.ГГГГ и ГГГГ-ММ-ДД, только существующие', () => {
  assert.deepEqual(values.parseDateText('15.03.2024'), [2024, 3, 15]);
  assert.deepEqual(values.parseDateText(' 2024-03-15 '), [2024, 3, 15]);
  assert.equal(values.parseDateText('31.02.2024'), null);
  assert.equal(values.parseDateText('29.02.2023'), null);
  assert.deepEqual(values.parseDateText('29.02.2024'), [2024, 2, 29]);
  assert.equal(values.parseDateText('15/03/2024'), null);
  assert.equal(values.parseDateText('5.3.2024'), null);
});

test('заголовки сопоставляются без учёта регистра, крайних и повторных пробелов', () => {
  assert.equal(values.normalizeHeader('  Наименование \n набора   ОД '), 'наименование набора од');
  assert.equal(values.normalizeHeader('ФОРМАТ набора ОД'), 'формат набора од');
  assert.equal(values.colName(0), 'A');
  assert.equal(values.colName(25), 'Z');
  assert.equal(values.colName(26), 'AA');
  assert.equal(values.colIndex('g'), 6);
  assert.equal(values.colIndex('AA'), 26);
  assert.equal(values.cellAddr(1, 13), 'N2');
});

// ── Сериализация ───────────────────────────────────────────────────────────

test('CSV: кавычки, запятые, переносы, крайние пробелы и завершающее пустое поле', () => {
  const rows = [
    ['a', '', ''],
    ['', '', 'x'],
    [' a', 'b ', 'c\nd'],
    ['q"q', 'a,b', ''],
    [''],
  ];
  const text = serialize.toCsv(rows);
  assert.equal(text, 'a,,""\r\n,,x\r\n" a","b ","c\nd"\r\n"q""q","a,b",""\r\n""\r\n');
  assert.ok(!/,\r\n/.test(text), 'запись не оканчивается запятой');
  assert.deepEqual(readCsv(text), rows, 'стандартный парсер возвращает исходные значения');
});

test('идентификаторы полей f001… и их ширина', () => {
  assert.deepEqual(serialize.fieldIds(3), ['f001', 'f002', 'f003']);
  assert.equal(serialize.fieldIds(1000)[999], 'f1000');
  assert.equal(serialize.fieldIds(1000)[0], 'f0001');
});

test('XML: экранирование и недопустимые символы', () => {
  const ds = { ncols: 2, headers: ['А & Б', '<тег>'], descriptions: ['A & B', 'tag'], rows: [['a<b>&"c"', ''], [' пробелы ', 'строка 1\nстрока 2']] };
  const xml = serialize.datasetXml(ds);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<dataset>\n/);
  assert.match(xml, /<f001>a&lt;b&gt;&amp;"c"<\/f001>\n\s+<f002><\/f002>/);
  const xsd = serialize.structureXsd(ds);
  assert.match(xsd, /<xs:documentation xml:lang="ru">А &amp; Б<\/xs:documentation>/);
  assert.match(xsd, /<xs:documentation xml:lang="en">tag<\/xs:documentation>/);
  assert.equal(serialize.findInvalidXmlChar('текст\tс табуляцией\nи 😀'), null);
  assert.equal(serialize.findInvalidXmlChar('a\u0001b'), 1);
  assert.equal(serialize.findInvalidXmlChar('￾'), 0xfffe);
});

test('JSON Schema Draft 4: массив объектов, required, запрет дополнительных полей', () => {
  const ds = { ncols: 2, headers: ['Название', 'Адрес'], descriptions: ['Name', 'Address'], rows: [['a', 'b']] };
  const schema = JSON.parse(serialize.structureJsonSchema(ds));
  assert.equal(schema.$schema, 'http://json-schema.org/draft-04/schema#');
  assert.equal(schema.type, 'array');
  assert.equal(schema.items.type, 'object');
  assert.equal(schema.items.additionalProperties, false);
  assert.deepEqual(schema.items.required, ['f001', 'f002']);
  assert.deepEqual(schema.items.properties.f001, { title: 'Название', description: 'Name', type: 'string' });
  assert.deepEqual(JSON.parse(serialize.datasetJson(ds)), [{ f001: 'a', f002: 'b' }]);
});

test('meta.csv: порядок характеристик и версионные строки', () => {
  const rows = serialize.metaRows({ identifier: 'x', title: 'T', standardversion: '4.0', format: 'csv' }, [['data-20240101T0000-structure-20240101T0000', 'https://e.ru/d.csv']]);
  assert.deepEqual(rows, [
    ['property', 'value'],
    ['standardversion', '4.0'],
    ['identifier', 'x'],
    ['title', 'T'],
    ['format', 'csv'],
    ['data-20240101T0000-structure-20240101T0000', 'https://e.ru/d.csv'],
  ]);
});

// ── Ссылки ─────────────────────────────────────────────────────────────────

test('прямые ссылки: только абсолютные HTTP(S) URL на файл', () => {
  const code = (u) => {
    const p = urls.parseDirectUrl(u);
    return p.ok ? 'ok' : p.problems[0].code;
  };
  assert.equal(code('https://example.ru/opendata/a.csv'), 'ok');
  assert.equal(code('ftp://example.ru/a.csv'), 'E401');
  assert.equal(code('example.ru/a.csv'), 'E401');
  assert.equal(code('https://example.ru/opendata/'), 'E402');
  assert.equal(code('https://example.ru'), 'E402');
  assert.equal(code('https://example.ru/a.csv/b.csv'), 'E403');
  assert.equal(code('https://example.ru/a.csv?download=1'), 'E404');
  assert.equal(code('https://user:pw@example.ru/a.csv'), 'E404');
  assert.equal(code('https://example.ru/dir.v2/b.csv'), 'ok', 'точка в имени каталога допустима');
  assert.equal(urls.parseDirectUrl('https://example.ru/a/B.CSV').ext, 'csv');
});

test('Unicode- и ASCII-представления IDN-домена считаются одним адресом', () => {
  assert.ok(urls.sameUrl('http://пример.рф/данные/набор.csv', 'http://xn--e1afmkfd.xn--p1ai/%D0%B4%D0%B0%D0%BD%D0%BD%D1%8B%D0%B5/%D0%BD%D0%B0%D0%B1%D0%BE%D1%80.csv'));
  assert.ok(urls.sameUrl('HTTPS://Example.RU/a.csv', 'https://example.ru:443/a.csv'));
  assert.ok(!urls.sameUrl('https://example.ru/a.csv', 'https://example.ru/b.csv'));
});

test('цель гиперссылки ячейки: подпись, совпадение и расхождение с текстом', () => {
  const target = 'https://example.ru/a.csv';
  assert.deepEqual(urls.cellUrls({ text: 'Скачать', links: [target] }), { urls: [target], problems: [] });
  assert.deepEqual(urls.cellUrls({ text: target, links: [target] }).problems, []);
  assert.equal(urls.cellUrls({ text: 'https://example.ru/b.csv', links: [target] }).problems[0].code, 'E406');
  assert.deepEqual(urls.cellUrls({ text: ' https://e.ru/1.csv \n\nhttps://e.ru/2.csv', links: [] }).urls, ['https://e.ru/1.csv', 'https://e.ru/2.csv']);
});

test('метки версий ГГГГММДДTЧЧмм', () => {
  assert.ok(isValidLabel('20240315T0000'));
  assert.ok(isValidLabel('20240229T2359'));
  assert.ok(!isValidLabel('20230229T0000'));
  assert.ok(!isValidLabel('20240315T2400'));
  assert.ok(!isValidLabel('2024-03-15T00-00'));
});

// ── Паспорт ────────────────────────────────────────────────────────────────

test('паспорт содержит 18 полей, 14 из них — прямые ключи meta.csv', () => {
  assert.equal(PASSPORT_FIELDS.length, 18);
  assert.equal(PASSPORT_FIELDS.filter((f) => f.key).length, 14);
  assert.deepEqual(PASSPORT_FIELDS.filter((f) => !f.key).map((f) => f.n), [8, 10, 16, 17]);
});

test('идентификатор, телефон и электронная почта', () => {
  for (const ok of ['7712345678-showrooms', 'showrooms', 'szn2024', '771234567890-ab']) assert.ok(RE_IDENTIFIER.test(ok), ok);
  for (const bad of ['7712345678-Showrooms', '77-showrooms', 'show_rooms', '1abc', 'два слова', 'show rooms']) assert.ok(!RE_IDENTIFIER.test(bad), bad);

  for (const ok of ['74951234567', '+74951234567', '+7 (495) 123-45-67 доб. 101', '(495) 621-55-72', '8 800 100-00-00', '+7(495)1234567#12']) assert.ok(isValidPhone(ok), ok);
  for (const bad of ['123-45-67', 'тел. 123', '+7 (495) 123-45-67abc', '']) assert.ok(!isValidPhone(bad), bad);

  for (const ok of ['ivanov@example.ru', 'a.b-c+d@sub.example.com', 'ivanov@пример.рф']) assert.ok(RE_EMAIL.test(ok), ok);
  for (const bad of ['a@b', 'a b@c.ru', '.a@b.ru', 'mailto:a@b.ru', 'a@b.ru, c@d.ru']) assert.ok(!RE_EMAIL.test(bad), bad);
});

function manualJob(passport, dataset, extra = {}) {
  return { format: 'csv', scenario: 'manual', passport: { path: passport }, dataset: { path: dataset }, ...extra };
}

test('паспорт: заголовки в произвольном порядке и с другим регистром сопоставляются по названию', async () => {
  const dir = h.tmpDir();
  const XLSX = require('xlsx');
  const src = XLSX.read(fs.readFileSync(h.sample('Паспорт-ручной.xlsx')), { cellNF: true });
  const ws = src.Sheets[src.SheetNames[0]];
  const cols = [];
  for (let c = 0; c < 18; c++) cols.push([ws[XLSX.utils.encode_cell({ r: 0, c })], ws[XLSX.utils.encode_cell({ r: 1, c })]]);
  cols.reverse();
  const rows = [cols.map(([hd]) => '  ' + String(hd.v).toUpperCase().replace(/ /g, '  ') + ' '), cols.map(([, v]) => (v ? { t: v.t, v: v.v, z: v.z } : null))];
  const passport = h.makeBook(path.join(dir, 'Паспорт.xlsx'), rows, 'Паспорт');
  const res = await checkFixture(manualJob(passport, h.sample('Таблица.xlsx')));
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const meta = Object.fromEntries(readCsv(res.artifacts.passport.toString('utf8')).slice(1));
  assert.equal(meta.identifier, '7701234567-szn');
  assert.equal(meta.modified, '20240315');
  const field = res.preview.passport.find((f) => f.n === 1);
  assert.equal(field.cell, 'R2', 'идентификатор найден в последнем столбце');
});

test('паспорт: пропуск, дубликат, неизвестный заголовок и лишняя строка — ошибки', async () => {
  const dir = h.tmpDir();
  const passport = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'Паспорт.xlsx'), {
    B1: 'Идентификационный номер', // дубликат A1, «Наименование набора ОД» пропущено
    S1: 'Примечание',
    S2: 'лишнее',
    A3: 'вторая строка значений',
  });
  const res = await checkFixture(manualJob(passport, h.sample('Таблица.xlsx')));
  assert.equal(res.ok, false);
  assert.equal(h.find(res, 'E202')[0].cell, 'B1');
  assert.match(h.find(res, 'E201')[0].message, /Наименование набора ОД/);
  assert.equal(h.find(res, 'E203')[0].cell, 'S1');
  assert.equal(h.find(res, 'E205')[0].cell, 'A3');
});

test('паспорт: даты текстом, телефон числом, версия методички в разных записях', async () => {
  const dir = h.tmpDir();
  const edits = { K2: '10.01.2023', L2: '2024-03-15', N2: '31.12.2024', F2: 74951234567, R2: 'Методические рекомендации 4.0' };
  const res = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p1.xlsx'), edits), h.sample('Таблица.xlsx')));
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const meta = Object.fromEntries(readCsv(res.artifacts.passport.toString('utf8')).slice(1));
  assert.equal(meta.created, '20230110');
  assert.equal(meta.modified, '20240315');
  assert.equal(meta.valid, '20241231');
  assert.equal(meta.publisherphone, '74951234567');
  assert.equal(meta.standardversion, '4.0');

  const numeric = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p2.xlsx'), { R2: 4 }), h.sample('Таблица.xlsx')));
  assert.equal(numeric.ok, true, 'число 4 в ячейке версии читается как 4.0');

  const bad = await checkFixture(
    manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p3.xlsx'), { K2: '31.02.2023', C2: 'Коротко', A2: 'Набор Данных', R2: '3.0', I2: 'XLSX' }), h.sample('Таблица.xlsx'))
  );
  assert.equal(h.find(bad, 'E209')[0].cell, 'K2');
  assert.equal(h.find(bad, 'E208')[0].cell, 'C2');
  assert.equal(h.find(bad, 'E207')[0].cell, 'A2');
  assert.equal(h.find(bad, 'E217')[0].cell, 'R2');
  assert.equal(h.find(bad, 'E214')[0].cell, 'I2');
});

test('паспорт: created ≤ modified < valid', async () => {
  const dir = h.tmpDir();
  const later = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'a.xlsx'), { K2: h.dateCell(2024, 3, 16) }), h.sample('Таблица.xlsx')));
  assert.equal(h.find(later, 'E210').length, 1);
  const same = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'b.xlsx'), { K2: h.dateCell(2024, 3, 15) }), h.sample('Таблица.xlsx')));
  assert.equal(same.ok, true, 'created = modified допустимо');
  const before = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'c.xlsx'), { N2: h.dateCell(2024, 3, 14) }), h.sample('Таблица.xlsx')));
  assert.equal(h.find(before, 'E211')[0].cell, 'N2');
});

test('электронная почта: префикс mailto убирается, используется цель гиперссылки', async () => {
  const dir = h.tmpDir();
  // Даты заданы текстом: копия книги записывается тестовой библиотекой, которая не во всех форматах сохраняет формат даты.
  const dates = { K2: '10.01.2023', L2: '15.03.2024', N2: '31.12.2024' };
  const check = async (name, cell) => {
    const passport = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, name), Object.assign({ G2: cell }, dates));
    const res = await checkFixture(manualJob(passport, h.sample('Таблица.xlsx')));
    const meta = res.artifacts ? Object.fromEntries(readCsv(res.artifacts.passport.toString('utf8')).slice(1)) : {};
    return { res, mbox: meta.publishermbox };
  };
  for (const ext of ['xlsx', 'xls', 'ods']) {
    assert.equal((await check(`prefix.${ext}`, 'mailto:ivanov@example.ru')).mbox, 'ivanov@example.ru', ext);
    assert.equal((await check(`same.${ext}`, h.linkCell('ivanov@example.ru', 'mailto:ivanov@example.ru'))).mbox, 'ivanov@example.ru', ext);
    assert.equal((await check(`caption.${ext}`, h.linkCell('Написать ответственному', 'mailto:petrov@example.ru'))).mbox, 'petrov@example.ru', ext);
    const mismatch = await check(`mismatch.${ext}`, h.linkCell('ivanov@example.ru', 'mailto:petrov@example.ru'));
    assert.equal(h.find(mismatch.res, 'E221')[0].cell, 'G2', ext);
  }
  assert.equal(h.find((await check('bad.xlsx', 'ivanov(at)example.ru')).res, 'E212')[0].cell, 'G2');
});

test('ключевые слова: одна ячейка CSV, запятая, порядок сохраняется', async () => {
  const dir = h.tmpDir();
  const res = await checkFixture(manualJob(h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p.xlsx'), { O2: '  труд ,занятость,  центр занятости ,, вакансии ' }), h.sample('Таблица.xlsx')));
  assert.equal(res.ok, true);
  assert.equal(h.find(res, 'W220').length, 1, 'пустой элемент перечня — предупреждение');
  const text = res.artifacts.passport.toString('utf8');
  assert.match(text, /\r\nsubject,"труд,занятость,центр занятости,вакансии"\r\n/);
});

// ── Набор данных ───────────────────────────────────────────────────────────

test('настройка текстовых столбцов: буквы и фрагменты заголовков', () => {
  assert.deepEqual(parseTextColumnsSpec('G; ab,КЛАДР\nпочтовый индекс'), [
    { kind: 'letter', col: 6, text: 'G' },
    { kind: 'letter', col: 27, text: 'AB' },
    { kind: 'header', norm: 'кладр', text: 'КЛАДР' },
    { kind: 'header', norm: 'почтовый индекс', text: 'почтовый индекс' },
  ]);
});

const smallTemplates = h.templatesFromRows(['Название', 'Код', 'Сумма'], ['Name', 'Code', 'Amount']);

function datasetRows(extra = []) {
  return [
    ['Название', 'Код', 'Сумма'],
    ['Первый', '001', 10],
    ['Второй', '002', 20.5],
  ].concat(extra);
}

test('набор: число в столбце, заданном буквой, блокирует экспорт с адресом ячейки', async () => {
  const dir = h.tmpDir();
  const dataset = h.makeBook(path.join(dir, 'd.xlsx'), datasetRows([['Третий', 3, 30]]));
  const res = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates, textColumns: 'B' }));
  assert.equal(res.ok, false);
  assert.deepEqual(h.find(res, 'E306').map((d) => d.cell), ['B4']);
  const free = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates, textColumns: '' }));
  assert.equal(free.ok, true, 'без настройки число переносится десятичной строкой');
  assert.equal(readCsv(free.artifacts.data.toString('utf8'))[3][1], '3');
});

test('набор: пустое и прочерк различаются, пустые ячейки внутри записей сохраняются', async () => {
  const dir = h.tmpDir();
  const dataset = h.makeBook(path.join(dir, 'd.xlsx'), datasetRows([[null, '-', null], ['Четвёртый', null, null]]));
  const res = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates }));
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const text = res.artifacts.data.toString('utf8');
  assert.match(text, /\r\n,-,""\r\nЧетвёртый,,""\r\n$/);
});

test('набор: пустой и повторный заголовки дают предупреждения, значения за шапкой — ошибку', async () => {
  const dir = h.tmpDir();
  const dataset = h.makeBook(path.join(dir, 'd.xlsx'), [
    ['Название', null, ' название '],
    ['Первый', '001', 10, 'за шапкой'],
    ['Второй', '002', 20, null, 'за шапкой'],
  ]);
  const res = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates }));
  assert.equal(res.ok, false);
  assert.deepEqual(h.errorCodes(res), ['E304', 'E304']);
  assert.deepEqual(h.find(res, 'E304').map(d => d.cell), ['D2', 'E3']);
  assert.deepEqual(h.find(res, 'W610').map(d => d.cell), ['B1', 'C1']);
});

test('набор: минимум 2 записи и 2 поля для ручной загрузки, 10 записей для HTML-парсера', async () => {
  const dir = h.tmpDir();
  const one = h.makeBook(path.join(dir, 'one.xlsx'), [['Название', 'Код'], ['Первый', '001']]);
  assert.equal(h.find(await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), one, { templates: h.templatesFromRows(['Название', 'Код'], ['Name', 'Code']) })), 'E307').length, 1);
  const narrow = h.makeBook(path.join(dir, 'narrow.xlsx'), [['Название'], ['Первый'], ['Второй']]);
  assert.equal(h.find(await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), narrow, { templates: h.templatesFromRows(['Название'], ['Name']) })), 'E308').length, 1);
  assert.deepEqual(core.MIN_RECORDS, { manual: 2, parser: 10 });
});

test('набор: число длиннее 15 значащих цифр — предупреждение с адресом ячейки', async () => {
  const dir = h.tmpDir();
  const dataset = h.makeBook(path.join(dir, 'd.xlsx'), datasetRows([['Счёт', '003', 40702810900000012345]]));
  const res = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates }));
  assert.equal(res.ok, true);
  assert.deepEqual(h.find(res, 'W313').map((d) => d.cell), ['C4']);
});

test('набор: символ, недопустимый в XML, блокирует только экспорт XML', async () => {
  const dir = h.tmpDir();
  const dataset = h.makeBook(path.join(dir, 'd.xlsx'), datasetRows([['Сбой\u0002', '003', 1]]));
  const passportXml = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p-xml.xlsx'), { I2: 'XML' });
  const xml = await checkFixture(manualJob(passportXml, dataset, { format: 'xml', templates: smallTemplates }));
  assert.equal(h.find(xml, 'E116')[0].cell, 'A4');
  const csv = await checkFixture(manualJob(h.sample('Паспорт-ручной.xlsx'), dataset, { templates: smallTemplates }));
  assert.equal(csv.ok, true);
});

// ── Книги ──────────────────────────────────────────────────────────────────

test('книги: несоответствие расширения содержимому, пароль, повреждение, пустой файл', () => {
  const code = (name) => {
    const info = core.inspectBook(h.caseFile(name));
    return info.ok ? 'ok' : info.error.code;
  };
  assert.equal(code('xlsx_named.xls'), 'E103');
  assert.equal(code('ods_named.xlsx'), 'E103');
  assert.equal(code('xls_named.ods'), 'E103');
  assert.equal(code('text_named.xls'), 'E103');
  assert.equal(code('corrupt.xlsx'), 'E105');
  assert.equal(code('empty.xlsx'), 'E105');
  for (const ext of ['xlsx', 'xls', 'ods']) assert.equal(code(`password.${ext}`), 'E104', ext);
  assert.equal(core.inspectBook(path.join(h.CASES, 'нет-такого.xlsx')).error.code, 'E101');
  assert.equal(core.inspectBook(path.join(h.CASES, 'книга.csv')).error.code, 'E102');
});

test('книги: подходящие листы — видимые и непустые', () => {
  for (const ext of ['xlsx', 'xls', 'ods']) {
    const two = core.inspectBook(h.caseFile(`two_sheets.${ext}`));
    assert.deepEqual(two.suitable, ['Таблица', 'Архив'], ext);
    assert.equal(two.sheets.find((s) => s.name === 'Служебный').visible, false, ext);
    const one = core.inspectBook(h.caseFile(`one_data_sheet.${ext}`));
    assert.deepEqual(one.suitable, ['Таблица'], ext);
  }
});

// ── Каталог диагностик ─────────────────────────────────────────────────────

test('каждая диагностика имеет причину и способ исправления; уровень определяется кодом', () => {
  for (const [code, entry] of Object.entries(CATALOG)) {
    assert.match(code, /^[EW]\d{3}$/);
    assert.ok(entry.title && entry.fix, code);
  }
  const d = new Diagnostics();
  d.add('E113', { book: 'Таблица.xlsx', sheet: 'Лист1', cell: 'J5' });
  d.add('E113', { book: 'Таблица.xlsx', sheet: 'Лист1', cell: 'J5' });
  d.add('W305', { book: 'Таблица.xlsx', sheet: 'Лист1', cell: '4:4' }, 'строка 4');
  assert.equal(d.errors, 1, 'повтор одного сообщения не учитывается дважды');
  assert.equal(d.warnings, 1);
  const [first] = d.toList();
  assert.deepEqual(Object.keys(first), ['code', 'level', 'book', 'sheet', 'cell', 'rule', 'message', 'fix']);
  assert.equal(first.level, 'error');
});

// ── Запись комплекта ───────────────────────────────────────────────────────

function kitFiles(reportNames) {
  const report = [REPORT_SIGNATURE, '', '[Файлы комплекта]'].concat(reportNames, ['validation-report.txt', '', '[Диагностика]', '']).join('\r\n');
  return [
    { name: 'meta.csv', data: Buffer.from('property,value\r\n') },
    { name: 'dataset.csv', data: Buffer.from('a,b\r\n1,2\r\n') },
    { name: 'validation-report.txt', data: Buffer.from(report) },
  ];
}

test('запись: комплект появляется целиком, временный каталог не остаётся', () => {
  const out = h.tmpDir();
  const res = writeKit({ outDir: out, kitName: 'kit', files: kitFiles(['meta.csv; 16 байт', 'dataset.csv; 10 байт']) });
  assert.equal(res.status, 'written');
  assert.deepEqual(fs.readdirSync(out), ['kit']);
  assert.deepEqual(fs.readdirSync(res.dir).sort(), ['dataset.csv', 'meta.csv', 'validation-report.txt']);
  assert.deepEqual(parseKitFileList(fs.readFileSync(path.join(res.dir, 'validation-report.txt'), 'utf8')), ['meta.csv', 'dataset.csv', 'validation-report.txt']);
  assert.equal(inspectTarget(res.dir).state, 'app-kit');
});

test('запись: чужой каталог не заменяется, прежний комплект заменяется только явно, посторонние файлы сохраняются', () => {
  const out = h.tmpDir();
  fs.mkdirSync(path.join(out, 'foreign'));
  fs.writeFileSync(path.join(out, 'foreign', 'важное.txt'), 'не трогать');
  const refused = writeKit({ outDir: out, kitName: 'foreign', files: kitFiles(['meta.csv', 'dataset.csv']), replace: true });
  assert.equal(refused.status, 'conflict');
  assert.equal(refused.replaceable, false);
  assert.equal(fs.readFileSync(path.join(out, 'foreign', 'важное.txt'), 'utf8'), 'не трогать');

  const files = kitFiles(['meta.csv', 'dataset.csv']);
  assert.equal(writeKit({ outDir: out, kitName: 'kit', files }).status, 'written');
  fs.writeFileSync(path.join(out, 'kit', 'заметки.txt'), 'мои заметки');
  const conflict = writeKit({ outDir: out, kitName: 'kit', files });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.replaceable, true);
  const newer = files.map((f) => (f.name === 'dataset.csv' ? { name: f.name, data: Buffer.from('a,b\r\n3,4\r\n') } : f));
  const replaced = writeKit({ outDir: out, kitName: 'kit', files: newer, replace: true });
  assert.equal(replaced.status, 'written');
  assert.equal(replaced.replaced, true);
  assert.equal(fs.readFileSync(path.join(out, 'kit', 'dataset.csv'), 'utf8'), 'a,b\r\n3,4\r\n');
  assert.equal(fs.readFileSync(path.join(out, 'kit', 'заметки.txt'), 'utf8'), 'мои заметки', 'посторонний файл сохранён');
  assert.deepEqual(fs.readdirSync(out).sort(), ['foreign', 'kit'], 'временные и резервные каталоги удалены');
});

test('запись: причина ошибки — нет доступа, нет места, папка не существует', () => {
  const out = h.tmpDir();
  const files = kitFiles(['meta.csv', 'dataset.csv']);
  const failing = (sysCode) =>
    Object.assign({}, fs, {
      writeSync: () => {
        throw Object.assign(new Error(sysCode), { code: sysCode });
      },
    });
  assert.throws(() => writeKit({ outDir: out, kitName: 'k1', files, fs: failing('ENOSPC') }), (e) => e.code === 'E521');
  assert.throws(() => writeKit({ outDir: out, kitName: 'k2', files, fs: failing('EACCES') }), (e) => e.code === 'E520');
  assert.throws(() => writeKit({ outDir: path.join(out, 'нет'), kitName: 'k3', files }), (e) => e.code === 'E525');
  assert.deepEqual(fs.readdirSync(out), [], 'после сбоя не остаётся ни комплекта, ни временных файлов');
});

test('отмена до начала записи готового результата не оставляет файлов', async () => {
  const out = h.tmpDir();
  let calls = 0;
  const job = { format: 'csv', scenario: 'manual', passport: { path: h.sample('Паспорт-ручной.xlsx') }, dataset: { path: h.sample('Таблица.xlsx') } };
  await assert.rejects(
    exportFixture(job, { outDir: out }, { isCancelled: () => ++calls > 6 }),
    (e) => e.cancelled === true
  );
  assert.deepEqual(fs.readdirSync(out), []);
});

test('ссылки публикации: только завершающая / отличает каталог, параметры и фрагмент сохраняются', () => {
  const dir = 'https://example.ru/opendata/';
  const file = 'https://example.ru/opendata/download';
  const storage = 'https://example.ru/portal-back/api/v1/storage?id=abc#download';
  assert.equal(urls.parseLink(dir).kind, 'dir');
  assert.equal(urls.parseLink(dir + 'data.csv').kind, 'file');
  assert.equal(urls.parseLink(file).kind, 'opaque');
  const parsed = urls.parseLink(storage);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'opaque');
  assert.equal(parsed.original, storage);
  assert.equal(urls.parseLink(dir + 'data.csv/').problems[0].code, 'E403');
});

test('часы запрашивают четыре сервера NTP и используют первый пригодный ответ', async (t) => {
  const { EventEmitter } = require('node:events');
  const dgram = require('node:dgram');
  const { currentTime, NTP_SERVERS, parseNtpResponse } = require('../src/core/clock');
  const servers = ['0.ru.pool.ntp.org', '1.ru.pool.ntp.org', '2.ru.pool.ntp.org', '3.ru.pool.ntp.org'];
  assert.deepEqual(NTP_SERVERS, servers);
  const wanted = Date.UTC(2026, 10, 11, 7, 47, 35, 500);
  const response = Buffer.alloc(48);
  response[0] = 0x24;
  response[1] = 2;
  response.writeUInt32BE(Math.floor(wanted / 1000) + 2208988800, 40);
  response.writeUInt32BE(0x80000000, 44);
  assert.equal(parseNtpResponse(response).getTime(), wanted);
  const bad = Buffer.from(response);
  bad[0] = 0xe4;
  assert.equal(parseNtpResponse(bad), null);
  assert.equal(parseNtpResponse(Buffer.alloc(47)), null);

  const disabled = process.env.ODC_NO_NTP;
  delete process.env.ODC_NO_NTP;
  t.after(() => { process.env.ODC_NO_NTP = disabled; });
  const requested = [];
  let closed = 0;
  t.mock.method(dgram, 'createSocket', () => {
    const socket = new EventEmitter();
    socket.unref = () => {};
    socket.close = () => { closed++; };
    socket.send = (packet, offset, length, port, server, callback) => {
      assert.equal(port, 123);
      assert.equal(offset, 0);
      assert.equal(length, 48);
      assert.equal(packet[0], 0x23);
      requested.push(server);
      queueMicrotask(() => {
        callback(null);
        if (server === servers[0]) socket.emit('message', bad);
        if (server === servers[1]) socket.emit('message', response);
      });
    };
    return socket;
  });
  const got = await currentTime({ timeoutMs: 100 });
  assert.deepEqual(requested, servers);
  assert.deepEqual(got, { date: new Date(wanted), source: 'ntp', server: servers[1] });
  assert.equal(closed, 4);
});

test('системные часы используются при недоступности NTP и при ODC_NO_NTP=1', async (t) => {
  const { EventEmitter } = require('node:events');
  const dgram = require('node:dgram');
  const { currentTime, labelFromDate } = require('../src/core/clock');
  const disabled = process.env.ODC_NO_NTP;
  delete process.env.ODC_NO_NTP;
  t.after(() => { process.env.ODC_NO_NTP = disabled; });
  const create = t.mock.method(dgram, 'createSocket', () => {
    const socket = new EventEmitter();
    socket.unref = () => {};
    socket.close = () => {};
    socket.send = (_packet, _offset, _length, _port, _host, callback) => {
      queueMicrotask(() => callback(new Error('сервер недоступен')));
    };
    return socket;
  });
  const before = Date.now();
  const fallback = await currentTime({ servers: ['ntp.invalid'], timeoutMs: 100 });
  assert.equal(fallback.source, 'system');
  assert.equal(fallback.server, '');
  assert.ok(fallback.date.getTime() >= before && fallback.date.getTime() <= Date.now());
  assert.equal(create.mock.callCount(), 1);
  process.env.ODC_NO_NTP = '1';
  assert.equal((await currentTime()).source, 'system');
  assert.equal(create.mock.callCount(), 1, 'при отключённом NTP сокет не открывается');
  assert.equal(labelFromDate(new Date(2026, 10, 11, 12, 47, 59)), '20261111T1247');
});

test('1.2.2: при вычислении каталога параметры и фрагмент не влияют на путь', () => {
  assert.equal(urls.directoryOf('https://example.ru/api/storage?id=https://example.ru/a/b#section/1'), 'https://example.ru/api/');
  assert.equal(urls.directoryOf('https://example.ru/opendata/szn'), 'https://example.ru/opendata/');
  assert.equal(urls.directoryOf('https://example.ru?download=1'), 'https://example.ru/');
});

test('шаблоны: запись и чтение XLSX, XLS и ODS сохраняют поля и листы', (t) => {
  const dir = h.tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const templates = {
    csv: [['Имя', 'Код'], ['Name', 'Code']],
    json: [['name', ''], ['Имя', 'Код'], ['Name', 'Code']],
    xml: [['Имя', '_code'], ['Имя', 'Код'], ['Name', 'Code']],
  };
  for (const ext of ['xlsx', 'xls', 'ods']) {
    const file = path.join(dir, `шаблоны.${ext}`);
    const saved = core.writeTemplateBook(file, templates);
    assert.equal(saved.ok, true, saved.error);
    assert.deepEqual(saved.saved, ['csv', 'json', 'xml']);
    const result = core.readTemplateBook(file, { fallbackFormat: 'xml' });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(result.named, true);
    assert.deepEqual(result.templates, templates);
  }
  assert.equal(core.writeTemplateBook(path.join(dir, 'empty.xlsx'), {}).ok, false);
  assert.equal(core.writeTemplateBook(path.join(dir, 'invalid.csv'), templates).ok, false);
});

test('шаблоны: лист без имени формата загружается в выбранный формат, поздние строки игнорируются', (t) => {
  const dir = h.tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = h.makeBook(path.join(dir, 'шаблон.xlsx'), [['name', 'code'], ['Имя', 'Код'], ['Name', 'Code'], ['игнорировать']], 'Мой лист');
  const result = core.readTemplateBook(file, { fallbackFormat: 'json' });
  assert.equal(result.ok, true);
  assert.equal(result.sheet, 'Мой лист');
  assert.deepEqual(result.templates, { json: [['name', 'code'], ['Имя', 'Код'], ['Name', 'Code']] });
  const invalid = h.makeBook(path.join(dir, 'пустая-шапка.xlsx'), [[], [], [], ['поздняя строка']]);
  assert.equal(core.readTemplateBook(invalid).error.code, 'E608');
});

test('шаблоны: обязательные значения, уникальность и допустимые имена диагностируются по ячейкам', () => {
  const { validateTemplate, normalizeTemplate } = core.template;
  const { Diagnostics } = require('../src/core/diagnostics');
  const cases = [
    ['csv', [['Имя', '', ' имя ', '  Код\n района  '], ['Name', 'Second', '', 'District']], [['E602', 'B1'], ['E603', 'C1'], ['E604', 'C2'], ['W612', 'D1']]],
    ['json', [['01', '1', 'f004', ''], ['Имя', 'Код', 'Город', 'Адрес'], ['Name', 'Code', 'City', 'Address']], [['E605', 'B1'], ['E606', 'D1']]],
    ['xml', [['xmlName', 'сервис', 'bad:name', 'сервис'], ['Имя', 'Код', 'Город', 'Адрес'], ['Name', 'Code', 'City', 'Address']], [['E605', 'A1'], ['E605', 'C1'], ['E606', 'D1']]],
  ];
  for (const [format, matrix, expected] of cases) {
    const diag = new Diagnostics();
    validateTemplate(format, normalizeTemplate(format, matrix), diag);
    const issues = diag.items;
    assert.ok(issues.every(issue => issue.sheet === format.toUpperCase()));
    const sorted = values => values.map(pair => pair.join(':')).sort();
    assert.deepEqual(sorted(issues.map(d => [d.code, d.cell])), sorted(expected));
  }
});
