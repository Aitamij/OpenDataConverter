'use strict';
/**
 * Приёмочные испытания конвертации — раздел 10 технического задания.
 * Номера тестов соответствуют номерам проверок в таблице раздела.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const core = require('../src/core');
const { readCsv, readXmlRecords } = require('../src/core/verify');
const h = require('./helpers');

const checkFixture = (job, ...args) => core.runCheck(h.withSampleTemplates(job), ...args);
const exportFixture = (job, ...args) => core.runExport(h.withSampleTemplates(job), ...args);

const EXTS = ['ods', 'xls', 'xlsx'];
const MANUAL_NAMES = { dataFileName: 'szn_dataset', structureFileName: 'szn_structure' };
const CLOCK_LABEL = '20240315T1247';
const MANUAL_DATA = 'szn_dataset-20240315T1247-szn_structure-20240315T1247.csv';
const MANUAL_STRUCTURE = 'szn_structure-20240315T1247.csv';

process.env.ODC_NO_NTP = '1';

function manualJob(pExt, dExt, extra = {}) {
  return Object.assign(
    {
      format: 'csv',
      scenario: 'manual',
      passport: { path: h.sample(`Паспорт-ручной.${pExt}`) },
      dataset: { path: h.sample(`Таблица.${dExt}`) },
      manual: MANUAL_NAMES,
      clockLabel: CLOCK_LABEL,
    },
    extra
  );
}

/** Паспорт для сценария HTML-парсера: согласованные даты, URL и имена файлов. */
function parserPassport(dir, edits = {}, name = 'Паспорт.xlsx') {
  return h.patchBook(
    h.sample('Паспорт.xlsx'),
    path.join(dir, name),
    Object.assign(
      {
        N2: h.dateCell(2024, 12, 31),
        H2: h.BASE + 'data-20240315T0000-structure-20230110T0000.csv',
        P2: h.BASE + 'data-20240315T0000-structure-20230110T0000.csv',
        Q2: h.BASE + 'structure-20230110T0000.csv',
      },
      edits
    )
  );
}

function parserJob(passportPath, datasetPath, extra = {}) {
  return Object.assign(
    {
      format: 'csv',
      scenario: 'parser',
      passport: { path: passportPath },
      dataset: { path: datasetPath },
      baseUrl: h.BASE,
      standardUrl: h.STANDARD_URL,
      clockLabel: '20240601T0000',
    },
    extra
  );
}

const readKit = (dir) => Object.fromEntries(fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n))]));

test('1. Одинаковые значения в ODS, XLS и XLSX: все 9 пар входов дают одинаковый экспорт CSV', async () => {
  let reference = null;
  for (const pExt of EXTS) {
    for (const dExt of EXTS) {
      const out = h.tmpDir();
      const res = await exportFixture(manualJob(pExt, dExt), { outDir: out });
      assert.equal(res.status, 'written', `пара ${pExt}+${dExt}: ${JSON.stringify(res.result && res.result.diagnostics)}`);
      assert.equal(res.result.counts.records, 5);
      assert.equal(res.result.counts.fields, 12);
      const kit = readKit(res.dir);
      const names = ['meta.csv', MANUAL_DATA, MANUAL_STRUCTURE];
      assert.deepEqual(Object.keys(kit).sort(), [...names, 'validation-report.txt'].sort());
      const files = names.map((n) => kit[n]);
      if (!reference) reference = files;
      else files.forEach((buf, i) => assert.ok(buf.equals(reference[i]), `пара ${pExt}+${dExt}: файл № ${i + 1} отличается`));
    }
  }
});

test('1а. Типизированные значения (числа, даты, время, логические, пробелы) одинаковы во всех форматах книги', async () => {
  let reference = null;
  for (const ext of EXTS) {
    const res = await checkFixture({
      format: 'csv',
      passport: { path: h.sample('Паспорт-ручной.xlsx') },
      dataset: { path: h.caseFile(`typed_values.${ext}`) },
      templates: core.readTemplateBook(h.caseFile(`typed_templates.${ext}`)).templates,
    });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.equal(res.counts.records, 5);
    assert.equal(res.counts.fields, 8);
    const data = res.artifacts.data;
    if (!reference) reference = data;
    else assert.ok(data.equals(reference), `формат ${ext}`);
  }
  const rows = readCsv(reference.toString('utf8'));
  assert.deepEqual(rows[1], ['  пробелы по краям  ', '0', '0.1', 'true', '2024-02-29', '2024-02-29T13:45:10', '08:05:00', '007']);
  assert.deepEqual(rows[2].slice(1, 6), ['-15', '1234567.891', 'false', '1999-12-31', '2001-01-01T00:00:01']);
  assert.deepEqual(rows[4], ['запятая, точка с запятой; перенос\nвторая строка', '42', '-0.5', '', '2030-01-01', '', '', '-']);
  assert.equal(rows[5][2], '3.14159265358979');
  assert.equal(rows[5][7], '1.50');
});

test('2. Приложенные книги без изменений: ошибки выявлены, комплект не выдан', async () => {
  for (const ext of EXTS) {
    const job = { format: 'csv', scenario: 'manual', passport: { path: h.sample(`Паспорт.${ext}`) }, dataset: { path: h.sample(`Таблица.${ext}`) } };
    const res = await checkFixture(job);
    assert.equal(res.ok, false);
    const dates = h.find(res, 'E211');
    assert.equal(dates.length, 1, 'равенство дат N2 и L2');
    assert.equal(dates[0].cell, 'N2');
    assert.match(dates[0].message, /L2/);
    const badPath = h.find(res, 'E403');
    assert.equal(badPath.length, 1, 'некорректный путь в P2');
    assert.equal(badPath[0].cell, 'P2');
    assert.ok(!h.find(res, 'E402').some(d => d.cell === 'Q2'), 'каталог в Q2 допустим');
    assert.equal(h.find(res, 'E307').length, 0, 'в ручном режиме 5 записей достаточно');

    const parserRes = await checkFixture(Object.assign({}, job, { scenario: 'parser' }));
    for (const code of ['E211', 'E403']) assert.equal(h.find(parserRes, code).length, 1, code);
    assert.ok(!h.find(parserRes, 'E402').some(d => d.cell === 'Q2'), 'каталог допустим и в сценарии HTML-парсера');
    const few = h.find(parserRes, 'E307');
    assert.equal(few.length, 1, '5 записей при минимуме 10');
    assert.match(few[0].message, /записей 5, требуется не менее 10/);

    const out = h.tmpDir();
    const exp = await exportFixture(job, { outDir: out });
    assert.equal(exp.status, 'invalid');
    assert.deepEqual(fs.readdirSync(out), [], 'итоговый комплект не выдан');
  }
});

test('3. Копии примеров для ручной загрузки: комплект сформирован', async () => {
  const dir = h.tmpDir();
  // Копия образца: исправить N2, очистить H2, P2 и Q2, оставить J2 как описание.
  const passport = h.patchBook(h.sample('Паспорт.xlsx'), path.join(dir, 'Паспорт.xlsx'), { N2: h.dateCell(2024, 12, 31), H2: null, P2: null, Q2: null });
  const dataset = path.join(dir, 'Таблица.xlsx');
  fs.copyFileSync(h.sample('Таблица.xlsx'), dataset);
  const out = h.tmpDir();
  const res = await exportFixture({ format: 'csv', scenario: 'manual', passport: { path: passport }, dataset: { path: dataset }, manual: MANUAL_NAMES, clockLabel: CLOCK_LABEL }, { outDir: out, startedAt: new Date(2026, 10, 11, 12, 47, 35) });
  assert.equal(res.status, 'written', JSON.stringify(res.result && res.result.diagnostics));
  assert.deepEqual(fs.readdirSync(res.dir).sort(), ['meta.csv', MANUAL_DATA, MANUAL_STRUCTURE, 'validation-report.txt']);
  assert.equal(path.basename(res.dir), '7701234567-szn-20261111T124735');

  const data = readCsv(fs.readFileSync(path.join(res.dir, MANUAL_DATA), 'utf8'));
  assert.equal(data.length, 6, 'заголовок и 5 записей');
  assert.ok(data.every((r) => r.length === 12), '12 полей в каждой записи');
  assert.equal(data[0][0], 'Наименование центра занятости');
  assert.equal(data[0][6], 'Код КЛАДР');

  const structure = readCsv(fs.readFileSync(path.join(res.dir, MANUAL_STRUCTURE), 'utf8'));
  assert.equal(structure.length, 13, '12 описаний и строка заголовков');
  assert.deepEqual(structure[0], ['field name', 'english description', 'russian description', 'format']);
  assert.deepEqual(structure[7], ['Код КЛАДР', 'KLADR code of the locality', 'Код КЛАДР', 'string']);

  const english = structure.slice(1).map((r) => r[1]);
  for (const row of data) for (const value of row) assert.ok(!english.includes(value), 'английские описания отсутствуют среди записей набора');

  const meta = readCsv(fs.readFileSync(path.join(res.dir, 'meta.csv'), 'utf8'));
  assert.deepEqual(meta[0], ['property', 'value']);
  const m = Object.fromEntries(meta.slice(1));
  assert.equal(m.identifier, '7701234567-szn');
  assert.equal(m.standardversion, '4.0');
  assert.equal(m.created, '20230110');
  assert.equal(m.modified, '20240315');
  assert.equal(m.valid, '20241231');
  assert.equal(m.format, 'csv');
  assert.equal(m.subject, 'занятость,центр занятости,труд,вакансии');
  assert.equal(m.publisherphone, '+7 (495) 123-45-67 доб. 101');
  assert.ok(!meta.some((r) => /^(data|structure)-/.test(r[0])), 'без публичных URL версионные строки опущены');

  const report = fs.readFileSync(path.join(res.dir, 'validation-report.txt'), 'utf8');
  assert.match(report, /^Отчёт о проверке — Конвертер открытых данных\r\n/);
  assert.match(report, /Записей: 5; полей: 12/);
});

test('4. Код КЛАДР, пустой факс, кавычки, запятые, кириллица и многострочный текст сохраняются', async () => {
  for (const format of ['csv', 'xml', 'json']) {
    const res = await checkFixture({
      format,
      passport: { path: h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(h.tmpDir(), 'p.xlsx'), { I2: format.toUpperCase() }) },
      dataset: { path: h.sample('Таблица.ods') },
    });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const text = res.artifacts.data.toString('utf8');
    let rows;
    if (format === 'csv') rows = readCsv(text).slice(1);
    else if (format === 'xml') rows = readXmlRecords(text).records.map((r) => r.map((f) => f[1]));
    else rows = JSON.parse(text).map((o) => Object.values(o));
    // После повторного чтения значения совпадают с нормализованной моделью.
    assert.equal(rows.length, 5);
    assert.equal(rows[0][6], '0100000100000', 'код КЛАДР сохраняется полностью, с ведущим нулём');
    assert.equal(rows[4][6], '0400000100000');
    assert.equal(rows[0][3], '', 'пустой факс');
    assert.equal(rows[1][3], '-', 'текстовый прочерк');
    assert.notEqual(rows[0][3], rows[1][3], 'пустое значение и прочерк различаются');
    assert.equal(rows[1][0], 'ГКУ "Центр занятости «Северный»"');
    assert.equal(rows[1][11], 'Здание "А", вход со двора, 2-й этаж');
    assert.equal(rows[1][1], '163000, г. Архангельск, пр. Троицкий, д. 49, оф. 3');
    assert.equal(rows[2][5], 'Пн–Пт: 9:00–18:00\nСб: 10:00–14:00\nВс: выходной');
    assert.equal(rows[2][11], '', 'пустое завершающее поле');
    assert.equal(rows[0][8], '2005-04-01');
    assert.equal(rows[0][10], '512.5');
    assert.equal(rows[2][10], '1830.75');
  }
  // В CSV завершающее пустое поле записывается как "" — запись не оканчивается запятой.
  const res = await checkFixture({ format: 'csv', passport: { path: h.sample('Паспорт-ручной.xls') }, dataset: { path: h.sample('Таблица.xlsx') } });
  const raw = res.artifacts.data.toString('utf8');
  assert.ok(raw.includes(',1830.75,""\r\n'));
  assert.ok(!/,\r\n/.test(raw));
  assert.ok(raw.includes('"ГКУ ""Центр занятости «Северный»"""'));
  assert.ok(!raw.startsWith('﻿'));
});

test('5. Экспорт записей в XML и JSON: валидные XML/XSD и JSON/JSON Schema', async () => {
  const dir = h.tmpDir();
  const csvRes = await checkFixture({ format: 'csv', passport: { path: h.sample('Паспорт-ручной.xlsx') }, dataset: { path: h.sample('Таблица.xlsx') } });
  const expected = readCsv(csvRes.artifacts.data.toString('utf8')).slice(1);

  const xmlName = 'data-20240315T1247-structure-20240315T1247.xml';
  const xsdName = 'structure-20240315T1247.xsd';
  const jsonName = 'data-20240315T1247-structure-20240315T1247.json';
  const schemaName = 'structure-20240315T1247.json';
  // XML: I2 и имя структуры в J2 согласованы с форматом.
  const pXml = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p-xml.xlsx'), { I2: 'XML', J2: xsdName });
  const outXml = h.tmpDir();
  const xml = await exportFixture({ format: 'xml', clockLabel: CLOCK_LABEL, passport: { path: pXml }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: outXml });
  assert.equal(xml.status, 'written', JSON.stringify(xml.result && xml.result.diagnostics));
  assert.deepEqual(fs.readdirSync(xml.dir).sort(), [xmlName, 'meta.csv', xsdName, 'validation-report.txt']);
  const xmlText = fs.readFileSync(path.join(xml.dir, xmlName), 'utf8');
  const xsdText = fs.readFileSync(path.join(xml.dir, xsdName), 'utf8');
  assert.ok(xmlText.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<dataset>\n'));
  const parsed = readXmlRecords(xmlText);
  assert.equal(parsed.records.length, 5);
  assert.deepEqual(parsed.records[0].map((f) => f[0]), ['f001', 'f002', 'f003', 'f004', 'f005', 'f006', 'f007', 'f008', 'f009', 'f010', 'f011', 'f012']);
  assert.deepEqual(parsed.records.map((r) => r.map((f) => f[1])), expected);
  assert.ok(xmlText.includes('<f004></f004>'), 'пустые поля присутствуют');
  assert.ok(xsdText.includes('<xs:documentation xml:lang="ru">Код КЛАДР</xs:documentation>'));
  assert.ok(xsdText.includes('<xs:documentation xml:lang="en">KLADR code of the locality</xs:documentation>'));
  assert.equal((xsdText.match(/type="xs:string"/g) || []).length, 12);
  // Независимая проверка по XSD средствами libxml2.
  const { validateXML } = require('xmllint-wasm');
  const v = await validateXML({ xml: [{ fileName: 'dataset.xml', contents: xmlText }], schema: [{ fileName: 'structure.xsd', contents: xsdText }] });
  assert.equal(v.valid, true, JSON.stringify(v.errors));
  const broken = await validateXML({ xml: [{ fileName: 'dataset.xml', contents: xmlText.replace('<f004></f004>', '') }], schema: [{ fileName: 'structure.xsd', contents: xsdText }] });
  assert.equal(broken.valid, false, 'XSD отклоняет запись без поля');

  // JSON.
  const pJson = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p-json.xlsx'), { I2: 'JSON', J2: schemaName });
  const outJson = h.tmpDir();
  const json = await exportFixture({ format: 'json', clockLabel: CLOCK_LABEL, passport: { path: pJson }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: outJson });
  assert.equal(json.status, 'written', JSON.stringify(json.result && json.result.diagnostics));
  assert.deepEqual(fs.readdirSync(json.dir).sort(), [jsonName, 'meta.csv', schemaName, 'validation-report.txt']);
  const data = JSON.parse(fs.readFileSync(path.join(json.dir, jsonName), 'utf8'));
  const schema = JSON.parse(fs.readFileSync(path.join(json.dir, schemaName), 'utf8'));
  assert.equal(data.length, 5);
  assert.deepEqual(data.map((o) => Object.values(o)), expected);
  assert.equal(Object.keys(data[0]).length, 12);
  assert.equal(schema.$schema, 'http://json-schema.org/draft-04/schema#');
  assert.equal(schema.type, 'array');
  assert.equal(schema.items.additionalProperties, false);
  assert.equal(schema.items.required.length, 12);
  assert.deepEqual(schema.items.properties.f007, { title: 'Код КЛАДР', description: 'KLADR code of the locality', type: 'string' });
  const Ajv = require('ajv-draft-04');
  const validate = new Ajv().compile(schema);
  assert.equal(validate(data), true);
  assert.equal(validate([Object.assign({ extra: '1' }, data[0])]), false, 'дополнительные поля запрещены');
  assert.equal(validate([{ f001: 'x' }]), false, 'все поля обязательны');

  // Отличие имени в J2 предупреждает. Несовпадение формата I2 по-прежнему блокирует выгрузку.
  const mismatch = await checkFixture({ format: 'json', passport: { path: pXml }, dataset: { path: h.sample('Таблица.xlsx') } });
  assert.ok(h.codes(mismatch).includes('E215'), 'формат паспорта не совпадает с экспортом');
  assert.equal(h.find(mismatch, 'W431')[0].cell, 'J2');
});

test('6. HTML-парсер: текущие записи данных и структуры в meta.csv; набор из 9 записей блокируется', async () => {
  const dir = h.tmpDir();
  const passport = parserPassport(dir);
  const out = h.tmpDir();
  const res = await exportFixture(parserJob(passport, h.sample('Таблица-10.xlsx')), { outDir: out });
  assert.equal(res.status, 'written', JSON.stringify(res.result && res.result.diagnostics));
  const names = fs.readdirSync(res.dir).sort();
  assert.deepEqual(names, ['data-20240315T0000-structure-20230110T0000.csv', 'meta.csv', 'structure-20230110T0000.csv', 'validation-report.txt']);
  const meta = readCsv(fs.readFileSync(path.join(res.dir, 'meta.csv'), 'utf8'));
  const m = Object.fromEntries(meta.slice(1));
  assert.equal(m.standardversion, h.STANDARD_URL);
  assert.equal(m['data-20240315T0000-structure-20230110T0000'], h.BASE + 'data-20240315T0000-structure-20230110T0000.csv');
  assert.equal(m['structure-20230110T0000'], h.BASE + 'structure-20230110T0000.csv');
  // Адреса совпадают с именами выгрузки, ключ — имя файла без расширения.
  for (const [key, url] of meta.slice(1).filter((r) => /^(data|structure)-/.test(r[0]))) {
    const fileName = url.slice(url.lastIndexOf('/') + 1);
    assert.ok(names.includes(fileName), fileName);
    assert.equal(fileName.replace(/\.[a-z]+$/, ''), key);
  }
  assert.equal(readCsv(fs.readFileSync(path.join(res.dir, names[0]), 'utf8')).length, 11, 'заголовок и 10 записей');
  const report = fs.readFileSync(path.join(res.dir, 'validation-report.txt'), 'utf8');
  assert.ok(report.includes(`7701234567-szn,Сведения о центрах занятости населения,${h.BASE}meta.csv,csv`), 'запись реестра в отчёте');

  // Без H, P, Q текущие ссылки формируются из базового URL и имён файлов.
  const bare = parserPassport(dir, { H2: null, P2: null, Q2: null }, 'bare.xlsx');
  const res2 = await checkFixture(parserJob(bare, h.sample('Таблица-10.ods'), {
    dataLabel: '20240315T0000', structureLabel: '20230110T0000',
  }));
  assert.equal(res2.ok, true, JSON.stringify(res2.diagnostics));
  assert.ok(res2.artifacts.passport.equals(fs.readFileSync(path.join(res.dir, 'meta.csv'))), 'meta.csv совпадает побайтно');

  // Без базового URL и ссылок выпуск невозможен.
  const res3 = await checkFixture(parserJob(bare, h.sample('Таблица-10.xlsx'), { baseUrl: '' }));
  assert.ok(h.codes(res3).includes('E409') && h.codes(res3).includes('E410'));
  const res4 = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { standardUrl: '' }));
  assert.ok(h.codes(res4).includes('E218'), 'требуется URL версии методички');

  // Набор из 9 записей.
  const nine = h.patchBook(h.sample('Таблица-10.xlsx'), path.join(dir, 'Таблица-9.xlsx'), Object.fromEntries('ABCDEFGHIJKL'.split('').map((c) => [c + '11', null])));
  const out9 = h.tmpDir();
  const blocked = await exportFixture(parserJob(passport, nine), { outDir: out9 });
  assert.equal(blocked.status, 'invalid');
  assert.equal(blocked.result.counts.records, 9);
  assert.deepEqual(h.errorCodes(blocked.result), ['E307']);
  assert.deepEqual(fs.readdirSync(out9), []);
});

test('7. Новая версия данных с прежней структурой и с новой структурой', async () => {
  const dir = h.tmpDir();
  const oldData = h.BASE + 'data-20240315T0000-structure-20230110T0000.csv';
  const oldStructure = h.BASE + 'structure-20230110T0000.csv';
  const passport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: null, Q2: null, P3: oldData, Q3: oldStructure });

  // Прежняя структура: её метка S задаётся явно, запись структуры остаётся одна, с прежней ссылкой.
  const reuse = { structureLabel: '20230110T0000' };
  const a = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), reuse));
  assert.equal(a.ok, true, JSON.stringify(a.diagnostics));
  assert.deepEqual(a.labels, { D: '20240601T0000', S: '20230110T0000' });
  assert.equal(a.files.data, 'data-20240601T0000-structure-20230110T0000.csv');
  assert.equal(a.files.structure, 'structure-20230110T0000.csv');
  let rows = readCsv(a.artifacts.passport.toString('utf8')).filter((r) => /^(data|structure)-/.test(r[0]));
  assert.deepEqual(rows, [
    ['data-20240601T0000-structure-20230110T0000', h.BASE + 'data-20240601T0000-structure-20230110T0000.csv'],
    ['data-20240315T0000-structure-20230110T0000', oldData],
    ['structure-20230110T0000', oldStructure],
  ], 'сохраняется прежняя ссылка на структуру, история сохраняется');

  // Метки не заданы: метка прежней структуры не подставляется, в meta.csv добавляются обе записи текущей версии.
  const b = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx')));
  assert.equal(b.ok, true, JSON.stringify(b.diagnostics));
  assert.deepEqual(b.labels, { D: '20240601T0000', S: '20240601T0000' });
  assert.equal(b.labelSources.S, 'clock');
  assert.equal(b.files.structure, 'structure-20240601T0000.csv');
  rows = readCsv(b.artifacts.passport.toString('utf8')).filter((r) => /^(data|structure)-/.test(r[0]));
  assert.deepEqual(rows, [
    ['data-20240601T0000-structure-20240601T0000', h.BASE + 'data-20240601T0000-structure-20240601T0000.csv'],
    ['data-20240315T0000-structure-20230110T0000', oldData],
    ['structure-20240601T0000', h.BASE + 'structure-20240601T0000.csv'],
    ['structure-20230110T0000', oldStructure],
  ]);

  // Конфликт истории: один ключ прошлой версии указывает на два адреса.
  const conflictPassport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: null, Q2: null, P3: oldData, P4: 'https://example.ru/archive/data-20240315T0000-structure-20230110T0000.csv', Q3: oldStructure }, 'conflict.xlsx');
  const c = await checkFixture(parserJob(conflictPassport, h.sample('Таблица-10.xlsx'), { structureLabel: '20240601T0000' }));
  assert.equal(c.ok, false);
  assert.ok(h.codes(c).includes('E416'), 'конфликт версии диагностируется');

  // Версия данных ссылается на отсутствующую структуру.
  const noStructure = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: null, Q2: null, P3: h.BASE + 'data-20240315T0000-structure-20230201T0000.csv', Q3: oldStructure }, 'nostruct.xlsx');
  const d = await checkFixture(parserJob(noStructure, h.sample('Таблица-10.xlsx')));
  assert.ok(h.codes(d).includes('E415'));

  // Историческая ссылка без версионного имени требует явного ключа.
  const legacy = 'https://example.ru/files/szn-2023.csv';
  const legacyPassport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: null, Q2: null, P3: oldData, P4: legacy, Q3: oldStructure }, 'legacy.xlsx');
  const e = await checkFixture(parserJob(legacyPassport, h.sample('Таблица-10.xlsx')));
  assert.deepEqual(h.errorCodes(e), ['E414']);
  const f = await checkFixture(parserJob(legacyPassport, h.sample('Таблица-10.xlsx'), { historyKeys: `${legacy} = data-20230110T0000-structure-20230110T0000` }));
  assert.equal(f.ok, true, JSON.stringify(f.diagnostics));
  assert.ok(f.artifacts.passport.toString('utf8').includes(`data-20230110T0000-structure-20230110T0000,${legacy}\r\n`));

  // Метка D должна совпадать с датой последнего изменения, S — не позднее D.
  const g = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240602T0000' }));
  assert.ok(h.codes(g).includes('E412'));
  const i = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240601T0000', structureLabel: '20240701T0000' }));
  assert.ok(h.codes(i).includes('E413'));
  // Повторный выпуск в тот же день: метку задаёт пользователь.
  const j = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240601T1530', ...reuse }));
  assert.equal(j.ok, true, JSON.stringify(j.diagnostics));
  assert.equal(j.files.data, 'data-20240601T1530-structure-20230110T0000.csv');
  const j2 = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240601T1530' }));
  assert.equal(j2.ok, true, JSON.stringify(j2.diagnostics));
  assert.equal(j2.files.data, 'data-20240601T1530-structure-20240601T0000.csv', 'без метки S структура новая: метка по текущему времени');

  // Сверка с файлом прежней структуры: изменение состава полей при прежней метке S.
  const prev = path.join(dir, 'structure-20230110T0000.csv');
  fs.writeFileSync(prev, a.artifacts.structure);
  const same = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { previousStructurePath: prev, ...reuse }));
  assert.equal(same.ok, true, JSON.stringify(same.diagnostics));
  const templates = h.withSampleTemplates({}).templates;
  const [titles, descriptions] = templates.csv;
  const changed = { ...templates, csv: [titles, descriptions.map((value, i) => i === 11 ? 'Remark' : value)] };
  const k = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { templates: changed, previousStructurePath: prev, ...reuse }));
  assert.deepEqual(h.errorCodes(k), ['E423']);
});

test('8. Диагностика с местом ошибки; исходные книги и существующие результаты не изменяются', async () => {
  const before = h.snapshot(h.CASES);
  const out = h.tmpDir();
  fs.writeFileSync(path.join(out, 'прежний-результат.txt'), 'не трогать');
  const goodPassport = (ext) => h.sample(`Паспорт-ручной.${ext}`);

  for (const ext of EXTS) {
    // Неоднозначный лист.
    let res = await exportFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`) } }, { outDir: out });
    assert.equal(res.status, 'invalid');
    let d = h.find(res.result, 'E107');
    assert.equal(d.length, 1, `E107 ${ext}`);
    assert.equal(d[0].book, `two_sheets.${ext}`);
    assert.match(d[0].message, /«Таблица», «Архив»/);
    // С явно выбранным листом книга читается; скрытый лист выбрать нельзя.
    res = await checkFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`), sheet: 'Таблица' } });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    res = await checkFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`), sheet: 'Служебный' } });
    assert.deepEqual(h.errorCodes(res), ['E106']);
    // Единственный видимый лист с данными выбирается автоматически.
    res = await checkFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`one_data_sheet.${ext}`) } });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));

    const expectOne = async (file, code, cell, source = 'dataset') => {
      const job = source === 'dataset'
        ? { passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`${file}.${ext}`) } }
        : { passport: { path: h.caseFile(`${file}.${ext}`) }, dataset: { path: h.sample(`Таблица.${ext}`) } };
      const r = await exportFixture(job, { outDir: out });
      assert.equal(r.status, 'invalid', `${file}.${ext}`);
      const found = h.find(r.result, code);
      assert.equal(found.length, 1, `${code} в ${file}.${ext}: ${JSON.stringify(r.result.diagnostics)}`);
      assert.equal(found[0].cell, cell, `${file}.${ext}`);
      assert.equal(found[0].book, `${file}.${ext}`);
      assert.ok(found[0].sheet && found[0].message && found[0].fix);
      return r.result;
    };
    const repeated = await checkFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`dup_header.${ext}`) } });
    assert.equal(repeated.ok, true, JSON.stringify(repeated.diagnostics));
    assert.deepEqual(h.find(repeated, 'W610').map(item => item.cell), ['D1']);
    await expectOne('merged', 'E110', 'B3:C3'); // объединение
    await expectOne('formula', 'E113', 'J4'); // формула
    await expectOne('numeric_kladr', 'E306', 'G3'); // числовой КЛАДР
    await expectOne('hidden_row', 'E111', '4:4');
    await expectOne('hidden_col', 'E112', 'D:D');
    await expectOne('beyond_header', 'E304', 'N3');
    await expectOne('passport_link_mismatch', 'E406', 'H2', 'passport'); // несовпадающие URL в тексте и цели ссылки

    // Пустая строка внутри записей — предупреждение, выгрузка допускается.
    res = await checkFixture({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`empty_row_inside.${ext}`) } });
    assert.equal(res.ok, true);
    assert.equal(res.counts.records, 5);
    d = h.find(res, 'W305');
    assert.equal(d.length, 1);
    assert.equal(d[0].cell, '4:4');
  }

  // Подпись вместо URL в тексте ячейки: используется цель гиперссылки.
  const caption = await checkFixture({ scenario: 'parser', baseUrl: h.BASE, standardUrl: h.STANDARD_URL, passport: { path: h.caseFile('passport_link_caption.ods') }, dataset: { path: h.sample('Таблица-10.ods') } });
  assert.equal(h.find(caption, 'E406').length, 0);
  assert.equal(h.find(caption, 'E407').length, 0, 'цель гиперссылки H2 совпадает с текущей версией');

  // Формулы, пароль, повреждение, несоответствие расширения.
  for (const [file, code] of [['password.xlsx', 'E104'], ['password.xls', 'E104'], ['password.ods', 'E104'], ['corrupt.xlsx', 'E105'], ['empty.xlsx', 'E105'], ['xlsx_named.xls', 'E103'], ['ods_named.xlsx', 'E103'], ['xls_named.ods', 'E103'], ['text_named.xls', 'E103']]) {
    const r = await checkFixture({ passport: { path: goodPassport('xlsx') }, dataset: { path: h.caseFile(file) } });
    assert.deepEqual(h.errorCodes(r), [code], file);
    assert.equal(r.diagnostics[0].book, file);
  }

  assert.deepEqual(h.snapshot(h.CASES), before, 'исходные книги не изменены');
  assert.deepEqual(fs.readdirSync(out), ['прежний-результат.txt'], 'существующие результаты не изменены, комплект не создан');
  assert.equal(fs.readFileSync(path.join(out, 'прежний-результат.txt'), 'utf8'), 'не трогать');
});

test('9. Повторный запуск даёт побайтно одинаковые файлы; сбой записи не оставляет частичного комплекта', async () => {
  const job = manualJob('xlsx', 'xlsx');
  const out1 = h.tmpDir();
  const startedAt = new Date(2024, 0, 1, 10, 0, 0);
  const r1 = await exportFixture(job, { outDir: out1, startedAt });
  const r2 = await exportFixture(job, { outDir: out1, startedAt: new Date(2025, 5, 5, 12, 30, 0) });
  assert.equal(r1.status, 'written');
  assert.equal(r2.status, 'written');
  assert.equal(path.basename(r1.dir), '7701234567-szn-20240101T100000');
  assert.equal(path.basename(r2.dir), '7701234567-szn-20250605T123000');
  for (const name of ['meta.csv', MANUAL_DATA, MANUAL_STRUCTURE]) {
    assert.ok(fs.readFileSync(path.join(r1.dir, name)).equals(fs.readFileSync(path.join(r2.dir, name))), name);
  }

  // Имитация ошибки записи: «нет места» при записи третьего файла.
  const failing = (failOn) => {
    let n = 0;
    return new Proxy(fs, {
      get(target, prop) {
        if (prop === failOn.method) {
          return (...args) => {
            n++;
            if (n === failOn.call) throw Object.assign(new Error(failOn.code), { code: failOn.code });
            return target[prop](...args);
          };
        }
        return target[prop];
      },
    });
  };
  const out3 = h.tmpDir();
  const r3 = await exportFixture(job, { outDir: out3 }, { fs: failing({ method: 'writeSync', call: 3, code: 'ENOSPC' }) });
  assert.equal(r3.status, 'write-error');
  assert.equal(r3.writeError.code, 'E521');
  assert.deepEqual(fs.readdirSync(out3), [], 'нет ни готового, ни частичного комплекта, временные файлы очищены');

  // Отказ при публикации каталога (нет доступа).
  const r4 = await exportFixture(job, { outDir: out3 }, { fs: failing({ method: 'renameSync', call: 1, code: 'EACCES' }) });
  assert.equal(r4.status, 'write-error');
  assert.equal(r4.writeError.code, 'E520');
  assert.deepEqual(fs.readdirSync(out3), []);

  // Совпадение секунд даёт новый каталог даже при передаче прежней настройки replace.
  fs.writeFileSync(path.join(r1.dir, 'заметки.txt'), 'посторонний файл');
  const before = h.snapshot(r1.dir);
  const sameSecond = await exportFixture(job, { outDir: out1, startedAt, replace: true });
  assert.equal(sameSecond.status, 'written');
  assert.equal(sameSecond.dir, r1.dir + '-2');
  assert.deepEqual(h.snapshot(r1.dir), before);
  assert.deepEqual(fs.readdirSync(out1).sort(), [r1.dir, sameSecond.dir, r2.dir].map(d => path.basename(d)).sort());

  // Каталог с тем же именем, созданный не приложением, сохраняется.
  const out5 = h.tmpDir();
  const foreignDir = path.join(out5, path.basename(r1.dir));
  fs.mkdirSync(foreignDir);
  fs.writeFileSync(path.join(foreignDir, 'чужой.txt'), 'x');
  const foreign = await exportFixture(job, { outDir: out5, startedAt });
  assert.equal(foreign.status, 'written');
  assert.equal(foreign.dir, foreignDir + '-2');
  assert.deepEqual(fs.readdirSync(foreignDir), ['чужой.txt']);

  // Источник изменился после проверки.
  const dir = h.tmpDir();
  const p = path.join(dir, 'Паспорт.xlsx');
  fs.copyFileSync(h.sample('Паспорт-ручной.xlsx'), p);
  const checked = await checkFixture({ passport: { path: p }, dataset: { path: h.sample('Таблица.xlsx') } });
  h.patchBook(p, p, { B2: 'Другое название набора' });
  const stale = await exportFixture({ passport: { path: p }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: h.tmpDir(), checked: { passportSha256: checked.sources.passport.sha256, datasetSha256: checked.sources.dataset.sha256 } });
  assert.equal(stale.status, 'source-changed');
});

test('метки D и S по времени, ручной приоритет и перенос меток из проверки в выгрузку', async () => {
  const job = manualJob('xlsx', 'xlsx', { clockLabel: '', manual: {} });
  const firstTime = new Date(2026, 10, 11, 12, 47, 35);
  let calls = 0;
  const fromNtp = async () => {
    calls++;
    return { date: firstTime, source: 'ntp', server: '2.ru.pool.ntp.org' };
  };
  const checked = await checkFixture(job, { currentTime: fromNtp });
  assert.equal(calls, 1);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  assert.deepEqual(checked.labels, { D: '20261111T1247', S: '20261111T1247' });
  assert.deepEqual(checked.labelSources, { D: 'clock', S: 'clock' });
  assert.equal(checked.clock.source, 'ntp');
  assert.equal(checked.files.data, 'data-20261111T1247-structure-20261111T1247.csv');
  assert.equal(checked.files.structure, 'structure-20261111T1247.csv');
  assert.equal(h.find(checked, 'W430')[0].cell, 'L2');

  const laterTime = new Date(2026, 10, 11, 12, 48, 5);
  const exported = await exportFixture(job, {
    outDir: h.tmpDir(), startedAt: laterTime,
    checked: {
      passportSha256: checked.sources.passport.sha256,
      datasetSha256: checked.sources.dataset.sha256,
      clockLabel: checked.clock.label,
      clockSource: checked.clock.source,
      clockServer: checked.clock.server,
    },
  }, { currentTime: fromNtp });
  assert.equal(exported.status, 'written');
  assert.equal(calls, 1, 'при экспорте используется время проверки');
  assert.deepEqual(exported.result.labels, checked.labels);
  assert.equal(exported.result.files.data, checked.files.data);
  assert.equal(path.basename(exported.dir), '7701234567-szn-20261111T124805');

  const manual = await checkFixture({
    ...job, dataLabel: '20240315T1247', structureLabel: '20230110T0000',
    manual: { dataFileName: 'newdata.csv', structureFileName: 'newschema.csv' },
  }, { currentTime: fromNtp });
  assert.equal(manual.ok, true, JSON.stringify(manual.diagnostics));
  assert.deepEqual(manual.labelSources, { D: 'manual', S: 'manual' });
  assert.equal(manual.files.data, 'newdata-20240315T1247-newschema-20230110T0000.csv');
  assert.equal(manual.files.structure, 'newschema-20230110T0000.csv');
  assert.equal(calls, 1, 'с заданными метками время не запрашивается');

  const dataset = h.sample('Таблица-10.xlsx');
  const linked = await checkFixture(parserJob(parserPassport(h.tmpDir()), dataset, { clockLabel: '' }), { currentTime: fromNtp });
  assert.equal(linked.ok, true, JSON.stringify(linked.diagnostics));
  assert.deepEqual(linked.labels, { D: '20240315T0000', S: '20230110T0000' });
  assert.deepEqual(linked.labelSources, { D: 'passport', S: 'passport' });
  assert.equal(calls, 1, 'версионное имя H задаёт обе метки');
});

test('H, P2 и Q2 принимают каталог с /, пустые P2 и Q2 формируются автоматически', async () => {
  const dataset = h.sample('Таблица-10.xlsx');
  const dir = h.tmpDir();
  const clockLabel = '20261111T1247';
  for (const [name, P2, Q2] of [['catalog.xlsx', h.BASE, h.BASE], ['empty.xlsx', null, null]]) {
    const passport = parserPassport(dir, { H2: h.BASE, P2, Q2 }, name);
    const result = await checkFixture(parserJob(passport, dataset, { clockLabel, baseUrl: '' }));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const dataKey = 'data-20261111T1247-structure-20261111T1247';
    const structureKey = 'structure-20261111T1247';
    const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
    assert.equal(meta[dataKey], h.BASE + dataKey + '.csv');
    assert.equal(meta[structureKey], h.BASE + structureKey + '.csv');
    assert.equal(result.registry.url, h.BASE + 'meta.csv');
  }
});

test('адрес без / и ссылки хранилища сохраняются в meta.csv в исходном виде', async () => {
  const dataset = h.sample('Таблица-10.xlsx');
  const dir = h.tmpDir();
  const dataUrl = h.BASE + 'download';
  const structureUrl = 'https://example.ru/storage?id=structure#download';
  const passport = parserPassport(dir, { H2: dataUrl, P2: null, Q2: structureUrl });
  const job = parserJob(passport, dataset, { baseUrl: '', clockLabel: '20261111T1247' });
  const result = await checkFixture(job);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
  assert.equal(meta['data-20261111T1247-structure-20261111T1247'], dataUrl);
  assert.equal(meta['structure-20261111T1247'], structureUrl);

  const storage = parserPassport(dir, { H2: 'https://example.ru/storage?id=data', P2: null, Q2: null }, 'without-q.xlsx');
  const withoutQ = await checkFixture({ ...job, passport: { path: storage } });
  assert.equal(withoutQ.ok, true, JSON.stringify(withoutQ.diagnostics));
  const generated = Object.fromEntries(readCsv(withoutQ.artifacts.passport.toString('utf8')));
  assert.equal(generated['structure-20261111T1247'], 'https://example.ru/structure-20261111T1247.csv');
  assert.equal(withoutQ.registry.url, 'https://example.ru/meta.csv');
  assert.equal(h.find(withoutQ, 'W433')[0].cell, 'Q2');
  assert.equal(h.find(withoutQ, 'W434')[0].cell, 'H2');
});

test('прошлые версии в P3 и Q3, остановка на пропуске и исторические версии из параметров', async () => {
  const dir = h.tmpDir();
  const storedData = 'https://example.ru/storage?id=old-data#download';
  const storedStructure = 'https://example.ru/storage?id=old-schema';
  const extraData = 'https://example.ru/storage?id=extra-data';
  const extraStructure = 'https://example.ru/storage?id=extra-schema';
  const dataKey = 'data-20240928T0900-structure-20240928T0000';
  const extraKey = 'data-20260928T1300-structure-20260928T0000';
  const ignoredData = h.BASE + 'data-20240930T1300-structure-20240928T0000.csv';
  const ignoredStructure = h.BASE + 'structure-20240930T0000.csv';
  const passport = parserPassport(dir, {
    H2: h.BASE, P2: null, Q2: null,
    P3: dataKey + ',' + storedData,
    Q3: 'structure-2024-09-28,' + storedStructure,
    P5: ignoredData, Q5: ignoredStructure,
  });
  const result = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), {
    clockLabel: '20261111T1247', baseUrl: '',
    historyKeys: 'structure-2026-09-28,' + extraStructure + '\n' + extraData + ' = ' + extraKey,
  }));
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
  assert.equal(meta[dataKey], storedData);
  assert.equal(meta['structure-20240928T0000'], storedStructure);
  assert.equal(meta[extraKey], extraData);
  assert.equal(meta['structure-20260928T0000'], extraStructure);
  assert.ok(!Object.values(meta).includes(ignoredData));
  assert.ok(!Object.values(meta).includes(ignoredStructure));
  assert.deepEqual(h.find(result, 'W224').map(d => d.cell).sort(), ['P5', 'Q5']);
});

test('текущая версия всегда даёт обе записи: прямая ссылка Q2, пустая Q2 и история в параметрах', async () => {
  const dir = h.tmpDir();
  const prior = h.BASE + 'structure-20230110T0000.csv';
  const current = h.BASE + 'current-schema.csv';
  const dataset = h.sample('Таблица-10.xlsx');
  const withLink = parserPassport(dir, { H2: h.BASE, P2: null, Q2: current, Q3: prior });
  const withoutLink = parserPassport(dir, { H2: h.BASE, P2: null, Q2: null, Q3: prior }, 'empty-q2.xlsx');
  const config = { clockLabel: '20261111T1247', baseUrl: '', manual: { dataFileName: 'custom', structureFileName: 'custom' } };
  const fresh = await checkFixture(parserJob(withLink, dataset, config));
  const auto = await checkFixture(parserJob(withoutLink, dataset, config));
  assert.equal(fresh.ok, true, JSON.stringify(fresh.diagnostics));
  assert.equal(auto.ok, true, JSON.stringify(auto.diagnostics));
  assert.equal(fresh.labels.S, '20261111T1247');
  assert.equal(fresh.labelSources.S, 'clock');
  assert.equal(fresh.files.structure, 'structure-20261111T1247.csv', 'у HTML-парсера фиксированная основа имени');
  assert.equal(fresh.files.data, 'data-20261111T1247-structure-20261111T1247.csv');
  assert.equal(h.find(fresh, 'W431')[0].cell, 'Q2');
  const meta = Object.fromEntries(readCsv(fresh.artifacts.passport.toString('utf8')));
  assert.equal(meta['structure-20261111T1247'], current);
  assert.equal(meta['structure-20230110T0000'], prior);
  // Пустая Q2 при опубликованной структуре: метка прежней структуры не подставляется.
  assert.deepEqual(auto.labels, { D: '20261111T1247', S: '20261111T1247' });
  assert.equal(auto.labelSources.S, 'clock');
  const autoMeta = Object.fromEntries(readCsv(auto.artifacts.passport.toString('utf8')));
  assert.equal(autoMeta['data-20261111T1247-structure-20261111T1247'], h.BASE + 'data-20261111T1247-structure-20261111T1247.csv');
  assert.equal(autoMeta['structure-20261111T1247'], h.BASE + 'structure-20261111T1247.csv');
  assert.equal(autoMeta['structure-20230110T0000'], prior);

  // H — каталог, P2 и Q2 пусты, прошлые версии заданы в «Исторических версиях»:
  // история переносится, обе записи текущей версии добавляются.
  const priorData = h.BASE + 'data-20230110T0000-structure-20230110T0000.csv';
  const bare = parserPassport(dir, { H2: h.BASE, P2: null, Q2: null }, 'history-in-params.xlsx');
  const fromParams = await checkFixture(parserJob(bare, dataset, { ...config, historyKeys: `data-20230110T0000-structure-20230110T0000,${priorData}\nstructure-20230110T0000,${prior}` }));
  assert.equal(fromParams.ok, true, JSON.stringify(fromParams.diagnostics));
  const paramRows = readCsv(fromParams.artifacts.passport.toString('utf8')).filter((r) => /^(data|structure)-/.test(r[0]));
  assert.deepEqual(paramRows, [
    ['data-20261111T1247-structure-20261111T1247', h.BASE + 'data-20261111T1247-structure-20261111T1247.csv'],
    ['data-20230110T0000-structure-20230110T0000', priorData],
    ['structure-20261111T1247', h.BASE + 'structure-20261111T1247.csv'],
    ['structure-20230110T0000', prior],
  ]);

  const withBase = await checkFixture(parserJob(withLink, dataset, { ...config, baseUrl: h.BASE }));
  assert.equal(withBase.ok, true, JSON.stringify(withBase.diagnostics));
  assert.equal(Object.fromEntries(readCsv(withBase.artifacts.passport.toString('utf8')))['structure-20261111T1247'], current);
});

test('1.2.2: каталоги P2 и Q2 могут отличаться от H и базового адреса', async () => {
  const dir = h.tmpDir();
  const p2 = h.BASE + 'all/';
  const q2 = h.BASE + 'schemas/';
  const baseUrl = 'https://example.ru/publication/';
  const passport = parserPassport(dir, { H2: h.BASE.slice(0, -1), P2: p2, Q2: q2, J2: h.BASE + 'older.xsd' });
  const result = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), {
    baseUrl, clockLabel: '20261111T1247',
  }));
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.dataUrlChoice, null);
  assert.equal(result.registry.url, baseUrl + 'meta.csv');
  const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
  assert.equal(meta['data-20261111T1247-structure-20261111T1247'], p2 + result.files.data);
  assert.equal(meta['structure-20261111T1247'], q2 + result.files.structure);
  assert.ok(!h.codes(result).some(code => ['W432', 'W433', 'W434'].includes(code)));
});

test('1.2.2: H без / даёт выбор, режим каталога и режим файла формируют разные адреса', async () => {
  const address = 'https://example.ru/opendata/szn';
  const passport = parserPassport(h.tmpDir(), { H2: address, P2: null, Q2: null });
  const job = parserJob(passport, h.sample('Таблица-10.xlsx'), { baseUrl: '', clockLabel: '20261111T1247' });
  for (const scenario of ['parser', 'manual']) {
    for (const mode of ['', 'file', 'dir']) {
      const result = await checkFixture({ ...job, scenario, dataUrlMode: mode });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.deepEqual(result.dataUrlChoice, { cell: 'H2', url: address, mode });
      const data = 'data-20261111T1247-structure-20261111T1247';
      const structure = 'structure-20261111T1247';
      const asDir = mode === 'dir';
      const dir = asDir ? address + '/' : 'https://example.ru/opendata/';
      assert.equal(result.files.data, data + '.csv');
      assert.equal(result.files.structure, structure + '.csv');
      const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
      assert.equal(meta[data], asDir ? dir + data + '.csv' : address);
      assert.equal(meta[structure], dir + structure + '.csv');
      assert.equal(result.registry.url, dir + 'meta.csv');
      assert.deepEqual(h.find(result, 'W432').map(d => d.cell), asDir ? [] : ['H2']);
      assert.deepEqual(h.find(result, 'W433').map(d => d.cell), asDir ? [] : ['Q2']);
      assert.deepEqual(h.find(result, 'W434').map(d => d.cell), asDir ? [] : ['H2']);
    }
  }
});

test('1.2.2: P2 и Q2 с собственными URL сохраняют стандартные ключи и заданные основы имён', async () => {
  const dir = h.tmpDir();
  for (const [index, [dataUrl, structureUrl]] of [
    [h.BASE + 'sznd', h.BASE + 'szns'],
    [h.BASE + 'sznd.csv', h.BASE + 'szns.csv'],
  ].entries()) {
    const passport = parserPassport(dir, { H2: h.BASE.slice(0, -1), P2: dataUrl, Q2: structureUrl }, 'links-' + index + '.xlsx');
    const result = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), {
      scenario: 'manual', clockLabel: '20261111T1247', baseUrl: '',
      manual: { dataFileName: 'customdata', structureFileName: 'customschema' },
    }));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.dataUrlChoice, null);
    const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
    assert.equal(meta['data-20261111T1247-structure-20261111T1247'], dataUrl);
    assert.equal(meta['structure-20261111T1247'], structureUrl);
    assert.equal(result.files.data, 'customdata-20261111T1247-customschema-20261111T1247.csv');
    assert.equal(result.files.structure, 'customschema-20261111T1247.csv');
    assert.deepEqual(h.find(result, 'W431').map(d => d.cell).sort(), index === 0 ? [] : ['P2', 'Q2']);
    assert.deepEqual(h.find(result, 'W434').map(d => d.cell), ['P2']);
    assert.equal(h.find(result, 'W433').length, 0);
  }
});

test('1.2.2: версионное имя P2 задаёт метки раньше H и не запрашивает время', async () => {
  const dir = h.tmpDir();
  const p2 = h.BASE + 'versions/data-20240315T0000-structure-20230110T0000.csv';
  const passport = parserPassport(dir, {
    H2: h.BASE + 'data-20240314T0000-structure-20230109T0000.csv', P2: p2, Q2: null,
  });
  const result = await checkFixture(parserJob(passport, h.sample('Таблица-10.xlsx'), { clockLabel: '', baseUrl: '' }), {
    currentTime: async () => assert.fail('версионное имя P2 должно задавать обе метки'),
  });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.labels, { D: '20240315T0000', S: '20230110T0000' });
  const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
  assert.equal(meta['data-20240315T0000-structure-20230110T0000'], p2);
  assert.equal(meta['structure-20230110T0000'], h.BASE + 'versions/structure-20230110T0000.csv');
  assert.equal(result.registry.url, h.BASE + 'versions/meta.csv');
  assert.ok(!h.codes(result).some(code => ['W433', 'W434'].includes(code)));
});

test('1.2.2: при пустой Q2 ссылка J и опубликованная структура выше базового адреса, паспорт задан явно', async () => {
  const dir = h.tmpDir();
  const baseUrl = 'https://example.ru/catalog/';
  const dataUrl = 'https://example.ru/api/storage?id=data#part';
  const old = 'https://example.ru/history/structure-20230110T0000.csv';
  const fromJ = 'https://example.ru/api/storage?id=schema';
  const make = (name, J2, Q3) => parserPassport(dir, { H2: dataUrl, P2: null, Q2: null, Q3, J2 }, name);
  const cases = [
    ['j.xlsx', fromJ, null, fromJ],
    ['history.xlsx', 'Описание структуры', old, old],
    ['base.xlsx', 'Описание структуры', null, baseUrl + 'structure-20230110T0000.csv'],
  ];
  for (const [name, J2, Q3, expected] of cases) {
    const result = await checkFixture(parserJob(make(name, J2, Q3), h.sample('Таблица-10.xlsx'), {
      clockLabel: '20261111T1247', structureLabel: '20230110T0000',
      baseUrl, passportUrl: 'https://example.ru/passports/meta.csv',
    }));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const meta = Object.fromEntries(readCsv(result.artifacts.passport.toString('utf8')));
    assert.equal(meta['structure-20230110T0000'], expected);
    assert.equal(result.registry.url, 'https://example.ru/passports/meta.csv');
    assert.ok(!h.codes(result).some(code => ['W433', 'W434'].includes(code)));
  }
  const conflict = await checkFixture(parserJob(make('conflicting-history.xlsx', fromJ, old), h.sample('Таблица-10.xlsx'), {
    clockLabel: '20261111T1247', structureLabel: '20230110T0000', baseUrl,
  }));
  assert.deepEqual(h.errorCodes(conflict), ['E416']);
  assert.equal(h.find(conflict, 'E416')[0].cell, 'J2');
});

test('1.3.0: без паспорта формируются шесть файлов набора и структуры во всех форматах', async () => {
  const out = h.tmpDir();
  const job = {
    dataset: { path: h.sample('Таблица.xlsx') },
    manual: { dataFileName: 'szn', structureFileName: 'szn_structure' },
    clockLabel: '20261111T1247',
    // Параметры паспорта без паспорта не действуют, даже если переданы.
    format: 'xml', scenario: 'parser', baseUrl: h.BASE, standardUrl: h.STANDARD_URL,
    historyKeys: 'structure-20230110T0000,' + h.BASE + 'structure-20230110T0000.csv',
    previousStructurePath: path.join(out, 'нет-такого-файла.csv'),
  };
  const checked = await checkFixture(job);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  assert.equal(checked.mode, core.MODE_DATA);
  assert.deepEqual(checked.formats, ['csv', 'xml', 'json']);
  assert.deepEqual(checked.labels, { D: '20261111T1247', S: '20261111T1247' });
  assert.deepEqual(checked.counts, { errors: 0, warnings: 0, records: 5, fields: 12 }, 'минимум записей — как при ручной загрузке');
  assert.equal(checked.sources.passport, null);
  assert.deepEqual(checked.outputs.map((o) => o.name), [
    'szn-20261111T1247-szn_structure-20261111T1247.csv', 'szn_structure-20261111T1247.csv',
    'szn-20261111T1247-szn_structure-20261111T1247.xml', 'szn_structure-20261111T1247.xsd',
    'szn-20261111T1247-szn_structure-20261111T1247.json', 'szn_structure-20261111T1247.json',
  ]);

  const res = await exportFixture(job, { outDir: out, startedAt: new Date(2026, 10, 11, 12, 47, 35), checked: { datasetSha256: checked.sources.dataset.sha256, clockLabel: '20261111T1247' } });
  assert.equal(res.status, 'written', JSON.stringify(res.result && res.result.diagnostics));
  assert.equal(path.basename(res.dir), 'szn-20261111T124735', 'каталог назван по основе имени файла набора');
  const kit = readKit(res.dir);
  assert.deepEqual(Object.keys(kit).sort(), checked.outputs.map((o) => o.name).concat('validation-report.txt').sort(), 'шесть файлов и отчёт, meta.csv нет');

  // Файлы совпадают побайтно с файлами комплекта того же формата, сформированного с паспортом.
  for (const format of core.FORMATS) {
    const edits = format === 'csv' ? {} : { I2: format.toUpperCase() };
    const passport = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(out, `паспорт-${format}.xlsx`), edits);
    const full = await checkFixture({ format, scenario: 'manual', passport: { path: passport }, dataset: job.dataset, manual: job.manual, clockLabel: job.clockLabel });
    assert.equal(full.ok, true, JSON.stringify(full.diagnostics));
    assert.ok(kit[full.files.data].equals(full.artifacts.data), `набор ${format}`);
    assert.ok(kit[full.files.structure].equals(full.artifacts.structure), `структура ${format}`);
  }

  const report = kit['validation-report.txt'].toString('utf8');
  assert.match(report, /Режим: только набор и структура \(паспорт не выбран\)/);
  assert.match(report, /Форматы: CSV, XML, JSON/);
  assert.ok(!/Сценарий подготовки|Исторические версии|методических рекомендаций:|Файл прежней структуры/.test(report), 'параметры паспорта в отчёт не попадают');
});

test('1.3.0: без паспорта действуют метки и имена из параметров, ошибки набора блокируют все файлы', async () => {
  const dataset = { path: h.sample('Таблица.xlsx') };
  const labelled = await checkFixture({ dataset, dataLabel: '20240315T1247', structureLabel: '20230110T0000' });
  assert.equal(labelled.ok, true, JSON.stringify(labelled.diagnostics));
  assert.equal(labelled.clock, null, 'обе метки заданы — время не запрашивается');
  assert.deepEqual(labelled.outputs.filter((o) => o.format === 'xml').map((o) => o.name), ['data-20240315T1247-structure-20230110T0000.xml', 'structure-20230110T0000.xsd']);

  // Метка D раньше текущего времени — структура получает ту же метку.
  const older = await checkFixture({ dataset, dataLabel: '20240315T1247', clockLabel: '20261111T1247' });
  assert.deepEqual(older.labels, { D: '20240315T1247', S: '20240315T1247' });
  assert.deepEqual(older.labelSources, { D: 'manual', S: 'data' });

  assert.deepEqual(h.errorCodes(await checkFixture({ dataset, dataLabel: '2024-03-15', clockLabel: '20261111T1247' })), ['E411']);
  assert.deepEqual(h.errorCodes(await checkFixture({ dataset, dataLabel: '20240315T0000', structureLabel: '20240316T0000' })), ['E413']);
  assert.deepEqual(h.errorCodes(await checkFixture({ dataset, manual: { dataFileName: 'a/b' }, clockLabel: '20261111T1247' })), ['E501']);

  // Одна запись при минимуме две: файлы не формируются ни в одном формате.
  const dir = h.tmpDir();
  const single = path.join(dir, 'одна-запись.xlsx');
  h.makeBook(single, [['Название', 'Адрес'], ['Центр', 'Москва']]);
  const singleJob = { dataset: { path: single }, templates: h.templatesFromRows(['Название', 'Адрес'], ['Name', 'Address']), clockLabel: '20261111T1247' };
  const short = await checkFixture(singleJob);
  assert.deepEqual(h.errorCodes(short), ['E307']);
  assert.equal(short.artifacts, null);
  const blocked = await exportFixture(singleJob, { outDir: dir });
  assert.equal(blocked.status, 'invalid');
  assert.deepEqual(fs.readdirSync(dir), ['одна-запись.xlsx']);

  // Набор данных обязателен в любом режиме.
  assert.deepEqual(h.errorCodes(await checkFixture({ clockLabel: '20261111T1247' })), ['E101']);
});

test('10. Без паспорта ODS, XLS и XLSX дают одинаковые шесть файлов и проверяемый отчёт', async (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  let reference;
  for (const ext of EXTS) {
    const res = await exportFixture({ dataset: { path: h.sample(`Таблица.${ext}`) }, clockLabel: CLOCK_LABEL }, { outDir: out });
    assert.equal(res.status, 'written', `${ext}: ${JSON.stringify(res.result?.diagnostics)}`);
    const kit = readKit(res.dir);
    const report = kit['validation-report.txt'].toString('utf8');
    delete kit['validation-report.txt'];
    assert.equal(Object.keys(kit).length, 6);
    assert.ok(!Object.hasOwn(kit, 'meta.csv'));
    if (reference) assert.deepEqual(kit, reference, `файлы из книги ${ext}`);
    else reference = kit;
    for (const [name, bytes] of Object.entries(kit)) {
      assert.ok(report.includes(`${name}; ${bytes.length} байт; SHA-256 ${h.sha(path.join(res.dir, name))}`), name);
    }
    assert.match(report, /Запись не формируется: паспорт не выбран/);
  }
});

test('11. Без паспорта проверяются текстовые столбцы и символы XML', async (t) => {
  const dir = h.tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const valid = h.makeBook(path.join(dir, 'коды.xlsx'), [
    ['Локальный код', 'Описание'], [12, 'Москва'], ['007', 'Аша'],
  ]);
  const job = { dataset: { path: valid }, templates: h.templatesFromRows(['Локальный код', 'Описание'], ['Code', 'Description']), clockLabel: CLOCK_LABEL };
  assert.equal((await checkFixture(job)).ok, true);
  const textOnly = await checkFixture({ ...job, textColumns: 'A' });
  assert.equal(textOnly.ok, false);
  assert.ok(textOnly.diagnostics.some(d => d.level === 'error' && d.cell === 'A2'));
  assert.equal(textOnly.artifacts, null);

  const badXml = h.patchBook(valid, path.join(dir, 'xml.xlsx'), { B2: 'Недопустимый символ\u0002' });
  const blocked = await exportFixture({ ...job, dataset: { path: badXml }, format: 'csv' }, { outDir: dir });
  assert.equal(blocked.status, 'invalid');
  assert.deepEqual(h.find(blocked.result, 'E116').map(d => d.cell), ['B2']);
  assert.equal(blocked.result.artifacts, null);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['xml.xlsx', 'коды.xlsx'].sort());
});

test('12. Без паспорта выгрузка сохраняет время проверки и отклоняет изменённую книгу', async (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const dataset = path.join(out, 'Набор.xlsx');
  fs.copyFileSync(h.sample('Таблица.xlsx'), dataset);
  const job = { dataset: { path: dataset } };
  const checked = await checkFixture(job, {
    currentTime: async () => ({ date: new Date(2026, 10, 12, 13, 8), source: 'ntp', server: '0.ru.pool.ntp.org' }),
  });
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  const opts = {
    outDir: out,
    startedAt: new Date(2026, 10, 12, 13, 10, 30),
    checked: { datasetSha256: checked.sources.dataset.sha256, clockLabel: checked.clock.label, clockSource: checked.clock.source, clockServer: checked.clock.server },
  };
  const hooks = { currentTime: async () => assert.fail('выгрузка должна использовать время проверки') };
  const first = await exportFixture(job, opts, hooks);
  const repeat = await exportFixture(job, opts, hooks);
  assert.equal(first.status, 'written');
  assert.equal(repeat.status, 'written');
  assert.notEqual(first.dir, repeat.dir);
  assert.deepEqual(first.result.labels, { D: '20261112T1308', S: '20261112T1308' });
  assert.deepEqual(repeat.result.labels, first.result.labels);
  assert.deepEqual(repeat.files.filter(f => f.name !== 'validation-report.txt'), first.files.filter(f => f.name !== 'validation-report.txt'));
  h.patchBook(dataset, dataset, { A3: 'Новое значение' });
  const before = fs.readdirSync(out).sort();
  const stale = await exportFixture(job, opts, hooks);
  assert.equal(stale.status, 'source-changed');
  assert.match(stale.message, /Набор\.xlsx/);
  assert.deepEqual(fs.readdirSync(out).sort(), before);
});

test('13. CLI без паспорта формирует все форматы даже с параметрами публикации', (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const { execFileSync } = require('node:child_process');
  const output = execFileSync(process.execPath, [
    path.join(__dirname, '..', 'src', 'cli.js'), 'export', '--dataset', h.sample('Таблица.xls'), '--out', out,
    '--template', h.sample('Шаблоны.ods'), '--format', 'xml', '--scenario', 'parser', '--base-url', 'некорректный адрес',
    '--data-name', 'services', '--structure-name', 'columns', '--data-label', '20240315T1247', '--structure-label', '20230110T0000',
  ], { encoding: 'utf8' });
  assert.match(output, /Файлы набора и структуры сформированы/);
  const [name, ...other] = fs.readdirSync(out);
  assert.match(name, /^services-\d{8}T\d{6}$/);
  assert.deepEqual(other, []);
  assert.deepEqual(fs.readdirSync(path.join(out, name)).sort(), [
    'services-20240315T1247-columns-20230110T0000.csv', 'columns-20230110T0000.csv',
    'services-20240315T1247-columns-20230110T0000.xml', 'columns-20230110T0000.xsd',
    'services-20240315T1247-columns-20230110T0000.json', 'columns-20230110T0000.json', 'validation-report.txt',
  ].sort());
});

test('14. Без паспорта выгружаются только форматы с шаблонами', async (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const dataset = h.makeBook(path.join(out, 'набор.xlsx'), [['Название', 'Код'], ['Первый', '007'], ['Второй', '008']]);
  const templates = h.templatesFromRows(['Название', 'Код'], ['Name', 'Code']);
  const job = { dataset: { path: dataset }, clockLabel: CLOCK_LABEL };
  assert.deepEqual(h.errorCodes(await core.runCheck(job)), ['E601']);
  for (const formats of [['csv'], ['xml'], ['json'], ['xml', 'json'], ['csv', 'xml', 'json']]) {
    const selected = Object.fromEntries(formats.map(format => [format, templates[format]]));
    const result = await core.runExport({ ...job, format: 'csv', templates: selected }, { outDir: out });
    assert.equal(result.status, 'written', JSON.stringify(result.result?.diagnostics));
    assert.deepEqual(result.result.formats, formats);
    assert.equal(result.result.counts.records, 2, 'строка 2 — первая запись');
    assert.deepEqual(fs.readdirSync(result.dir).sort(), [...result.result.outputs.map(item => item.name), 'validation-report.txt'].sort());
    assert.equal(result.result.outputs.length, formats.length * 2);
    assert.ok(result.result.outputs.every(item => item.name !== 'meta.csv'));
  }
});

test('15. С паспортом требуется только шаблон выбранного формата', async () => {
  const { csv, xml } = h.withSampleTemplates({}).templates;
  const job = manualJob('xlsx', 'xlsx');
  assert.deepEqual(h.errorCodes(await core.runCheck({ ...job, templates: { xml } })), ['E601']);
  const good = await core.runCheck({ ...job, templates: { csv, xml: [['invalid name'], ['Другое'], ['Other']] } });
  assert.equal(good.ok, true, JSON.stringify(good.diagnostics));
  assert.match(good.artifacts.passport.toString(), /format,csv/);
  assert.ok(!h.codes(good).includes('W611'));
});

test('16. W610 при одинаковых наименованиях и W611 при разных, экспорт использует свои имена и описания', async (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const dataset = h.makeBook(path.join(out, 'набор.xlsx'), [['Входное имя', 'Код'], ['Первый', '007'], ['Второй', '008']]);
  const job = { dataset: { path: dataset }, clockLabel: CLOCK_LABEL };
  const templates = h.templatesFromRows(['Общее имя', 'Код'], ['Common name', 'Code']);
  const shared = await core.runCheck({ ...job, templates });
  assert.equal(shared.ok, true, JSON.stringify(shared.diagnostics));
  assert.deepEqual(h.find(shared, 'W610').map(item => item.cell), ['A1']);
  assert.equal(h.find(shared, 'W611').length, 0);
  const distinct = await core.runCheck({ ...job, templates: {
    csv: [['Имя CSV', 'Код'], ['CSV name', 'Code']],
    json: [['service', ''], ['Имя JSON', 'Код'], ['JSON name', 'Code']],
    xml: [['услуга', ''], ['Имя XML', 'Код'], ['XML name', 'Code']],
  } });
  assert.equal(distinct.ok, true, JSON.stringify(distinct.diagnostics));
  assert.equal(h.find(distinct, 'W611').length, 1);
  assert.equal(h.find(distinct, 'W610').length, 0);
  assert.deepEqual(readCsv(distinct.artifacts.csv.data.toString()), [['Имя CSV', 'Код'], ['Первый', '007'], ['Второй', '008']]);
  assert.deepEqual(readCsv(distinct.artifacts.csv.structure.toString())[1], ['Имя CSV', 'CSV name', 'Имя CSV', 'string']);
  assert.deepEqual(JSON.parse(distinct.artifacts.json.data.toString())[0], { service: 'Первый', f002: '007' });
  assert.deepEqual(JSON.parse(distinct.artifacts.json.structure.toString()).items.properties.service, { title: 'Имя JSON', description: 'JSON name', type: 'string' });
  assert.deepEqual(readXmlRecords(distinct.artifacts.xml.data.toString()).records[0], [['услуга', 'Первый'], ['f002', '007']]);
  assert.match(distinct.artifacts.xml.structure.toString(), /<xs:documentation xml:lang="ru">Имя XML<\/xs:documentation>/);
  assert.match(distinct.artifacts.xml.structure.toString(), /<xs:documentation xml:lang="en">XML name<\/xs:documentation>/);
});

test('17. Ошибка числа полей одного шаблона блокирует пакет целиком', async (t) => {
  const out = h.tmpDir();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const dataset = h.makeBook(path.join(out, 'набор.xlsx'), [['Название', 'Код'], ['Первый', '007'], ['Второй', '008']]);
  const result = await core.runExport({ dataset: { path: dataset }, clockLabel: CLOCK_LABEL, templates: {
    csv: [['Название', 'Код'], ['Name', 'Code']],
    json: [['name'], ['Название'], ['Name']],
  } }, { outDir: out });
  assert.equal(result.status, 'invalid');
  assert.deepEqual(h.errorCodes(result.result), ['E607']);
  assert.match(h.find(result.result, 'E607')[0].rule, /JSON/);
  assert.deepEqual(fs.readdirSync(out), ['набор.xlsx']);
});
