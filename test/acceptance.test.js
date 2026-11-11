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

const EXTS = ['ods', 'xls', 'xlsx'];
const MANUAL_NAMES = { dataFileName: 'szn_dataset.csv', structureFileName: 'szn_structure.csv' };

function manualJob(pExt, dExt, extra = {}) {
  return Object.assign(
    {
      format: 'csv',
      scenario: 'manual',
      passport: { path: h.sample(`Паспорт-ручной.${pExt}`) },
      dataset: { path: h.sample(`Таблица.${dExt}`) },
      manual: MANUAL_NAMES,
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
      const res = await core.runExport(manualJob(pExt, dExt), { outDir: out });
      assert.equal(res.status, 'written', `пара ${pExt}+${dExt}: ${JSON.stringify(res.result && res.result.diagnostics)}`);
      assert.equal(res.result.counts.records, 5);
      assert.equal(res.result.counts.fields, 12);
      const kit = readKit(res.dir);
      const files = ['meta.csv', 'szn_dataset.csv', 'szn_structure.csv'].map((n) => kit[n]);
      if (!reference) reference = files;
      else files.forEach((buf, i) => assert.ok(buf.equals(reference[i]), `пара ${pExt}+${dExt}: файл № ${i + 1} отличается`));
    }
  }
});

test('1а. Типизированные значения (числа, даты, время, логические, пробелы) одинаковы во всех форматах книги', async () => {
  let reference = null;
  for (const ext of EXTS) {
    const res = await core.runCheck({
      format: 'csv',
      passport: { path: h.sample('Паспорт-ручной.xlsx') },
      dataset: { path: h.caseFile(`typed_values.${ext}`) },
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
    const res = await core.runCheck(job);
    assert.equal(res.ok, false);
    const dates = h.find(res, 'E211');
    assert.equal(dates.length, 1, 'равенство дат N2 и L2');
    assert.equal(dates[0].cell, 'N2');
    assert.match(dates[0].message, /L2/);
    const badPath = h.find(res, 'E403');
    assert.equal(badPath.length, 1, 'некорректный путь в P2');
    assert.equal(badPath[0].cell, 'P2');
    const dirLink = h.find(res, 'E402');
    assert.equal(dirLink.length, 1, 'ссылка на каталог в Q2');
    assert.equal(dirLink[0].cell, 'Q2');
    assert.equal(h.find(res, 'E307').length, 0, 'в ручном режиме 5 записей достаточно');

    const parserRes = await core.runCheck(Object.assign({}, job, { scenario: 'parser' }));
    for (const code of ['E211', 'E403', 'E402']) assert.equal(h.find(parserRes, code).length, 1, code);
    const few = h.find(parserRes, 'E307');
    assert.equal(few.length, 1, '5 записей при минимуме 10');
    assert.match(few[0].message, /записей 5, требуется не менее 10/);

    const out = h.tmpDir();
    const exp = await core.runExport(job, { outDir: out });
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
  const res = await core.runExport({ format: 'csv', scenario: 'manual', passport: { path: passport }, dataset: { path: dataset }, manual: MANUAL_NAMES }, { outDir: out });
  assert.equal(res.status, 'written', JSON.stringify(res.result && res.result.diagnostics));
  assert.deepEqual(fs.readdirSync(res.dir).sort(), ['meta.csv', 'szn_dataset.csv', 'szn_structure.csv', 'validation-report.txt']);
  assert.equal(path.basename(res.dir), '7701234567-szn');

  const data = readCsv(fs.readFileSync(path.join(res.dir, 'szn_dataset.csv'), 'utf8'));
  assert.equal(data.length, 6, 'заголовок и 5 записей');
  assert.ok(data.every((r) => r.length === 12), '12 полей в каждой записи');
  assert.equal(data[0][0], 'Наименование центра занятости');
  assert.equal(data[0][6], 'Код КЛАДР');

  const structure = readCsv(fs.readFileSync(path.join(res.dir, 'szn_structure.csv'), 'utf8'));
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
    const res = await core.runCheck({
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
  const res = await core.runCheck({ format: 'csv', passport: { path: h.sample('Паспорт-ручной.xls') }, dataset: { path: h.sample('Таблица.xlsx') } });
  const raw = res.artifacts.data.toString('utf8');
  assert.ok(raw.includes(',1830.75,""\r\n'));
  assert.ok(!/,\r\n/.test(raw));
  assert.ok(raw.includes('"ГКУ ""Центр занятости «Северный»"""'));
  assert.ok(!raw.startsWith('﻿'));
});

test('5. Экспорт записей в XML и JSON: валидные XML/XSD и JSON/JSON Schema', async () => {
  const dir = h.tmpDir();
  const csvRes = await core.runCheck({ format: 'csv', passport: { path: h.sample('Паспорт-ручной.xlsx') }, dataset: { path: h.sample('Таблица.xlsx') } });
  const expected = readCsv(csvRes.artifacts.data.toString('utf8')).slice(1);

  // XML: I2 и имя структуры в J2 согласованы с форматом.
  const pXml = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p-xml.xlsx'), { I2: 'XML', J2: 'structure.xsd' });
  const outXml = h.tmpDir();
  const xml = await core.runExport({ format: 'xml', passport: { path: pXml }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: outXml });
  assert.equal(xml.status, 'written', JSON.stringify(xml.result && xml.result.diagnostics));
  assert.deepEqual(fs.readdirSync(xml.dir).sort(), ['dataset.xml', 'meta.csv', 'structure.xsd', 'validation-report.txt']);
  const xmlText = fs.readFileSync(path.join(xml.dir, 'dataset.xml'), 'utf8');
  const xsdText = fs.readFileSync(path.join(xml.dir, 'structure.xsd'), 'utf8');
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
  const pJson = h.patchBook(h.sample('Паспорт-ручной.xlsx'), path.join(dir, 'p-json.xlsx'), { I2: 'JSON', J2: 'structure.json' });
  const outJson = h.tmpDir();
  const json = await core.runExport({ format: 'json', passport: { path: pJson }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: outJson });
  assert.equal(json.status, 'written', JSON.stringify(json.result && json.result.diagnostics));
  assert.deepEqual(fs.readdirSync(json.dir).sort(), ['dataset.json', 'meta.csv', 'structure.json', 'validation-report.txt']);
  const data = JSON.parse(fs.readFileSync(path.join(json.dir, 'dataset.json'), 'utf8'));
  const schema = JSON.parse(fs.readFileSync(path.join(json.dir, 'structure.json'), 'utf8'));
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

  // Несогласованное имя структуры в J2 блокирует выгрузку.
  const mismatch = await core.runCheck({ format: 'json', passport: { path: pXml }, dataset: { path: h.sample('Таблица.xlsx') } });
  assert.ok(h.codes(mismatch).includes('E215'), 'формат паспорта не совпадает с экспортом');
  assert.ok(h.codes(mismatch).includes('E219'), 'имя структуры в J2 не совпадает');
});

test('6. HTML-парсер: текущие записи данных и структуры в meta.csv; набор из 9 записей блокируется', async () => {
  const dir = h.tmpDir();
  const passport = parserPassport(dir);
  const out = h.tmpDir();
  const res = await core.runExport(parserJob(passport, h.sample('Таблица-10.xlsx')), { outDir: out });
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
  const res2 = await core.runCheck(parserJob(bare, h.sample('Таблица-10.ods')));
  assert.equal(res2.ok, true, JSON.stringify(res2.diagnostics));
  assert.ok(res2.artifacts.passport.equals(fs.readFileSync(path.join(res.dir, 'meta.csv'))), 'meta.csv совпадает побайтно');

  // Без базового URL и ссылок выпуск невозможен.
  const res3 = await core.runCheck(parserJob(bare, h.sample('Таблица-10.xlsx'), { baseUrl: '' }));
  assert.ok(h.codes(res3).includes('E409') && h.codes(res3).includes('E410'));
  const res4 = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { standardUrl: '' }));
  assert.ok(h.codes(res4).includes('E218'), 'требуется URL версии методички');

  // Набор из 9 записей.
  const nine = h.patchBook(h.sample('Таблица-10.xlsx'), path.join(dir, 'Таблица-9.xlsx'), Object.fromEntries('ABCDEFGHIJKL'.split('').map((c) => [c + '12', null])));
  const out9 = h.tmpDir();
  const blocked = await core.runExport(parserJob(passport, nine), { outDir: out9 });
  assert.equal(blocked.status, 'invalid');
  assert.equal(blocked.result.counts.records, 9);
  assert.deepEqual(h.errorCodes(blocked.result), ['E307']);
  assert.deepEqual(fs.readdirSync(out9), []);
});

test('7. Новая версия данных с прежней структурой и затем с новой структурой', async () => {
  const dir = h.tmpDir();
  const oldData = h.BASE + 'data-20240315T0000-structure-20230110T0000.csv';
  const oldStructure = h.BASE + 'structure-20230110T0000.csv';
  const passport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: oldData, Q2: oldStructure });

  // Прежняя структура: метка S по умолчанию — последняя опубликованная.
  const a = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx')));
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

  // Новая структура: появляется новая метка S.
  const b = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { structureLabel: '20240601T0000' }));
  assert.equal(b.ok, true, JSON.stringify(b.diagnostics));
  assert.equal(b.files.structure, 'structure-20240601T0000.csv');
  rows = readCsv(b.artifacts.passport.toString('utf8')).filter((r) => /^(data|structure)-/.test(r[0]));
  assert.deepEqual(rows, [
    ['data-20240601T0000-structure-20240601T0000', h.BASE + 'data-20240601T0000-structure-20240601T0000.csv'],
    ['data-20240315T0000-structure-20230110T0000', oldData],
    ['structure-20240601T0000', h.BASE + 'structure-20240601T0000.csv'],
    ['structure-20230110T0000', oldStructure],
  ]);

  // Конфликт версии: та же метка D уже опубликована с другой структурой.
  const conflictPassport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: oldData + '\n' + h.BASE + 'data-20240601T0000-structure-20230110T0000.csv', Q2: oldStructure }, 'conflict.xlsx');
  const c = await core.runCheck(parserJob(conflictPassport, h.sample('Таблица-10.xlsx'), { structureLabel: '20240601T0000' }));
  assert.equal(c.ok, false);
  assert.ok(h.codes(c).includes('E416'), 'конфликт версии диагностируется');

  // Версия данных ссылается на отсутствующую структуру.
  const noStructure = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: h.BASE + 'data-20240315T0000-structure-20230201T0000.csv', Q2: oldStructure }, 'nostruct.xlsx');
  const d = await core.runCheck(parserJob(noStructure, h.sample('Таблица-10.xlsx')));
  assert.ok(h.codes(d).includes('E415'));

  // Историческая ссылка без версионного имени требует явного ключа.
  const legacy = 'https://example.ru/files/szn-2023.csv';
  const legacyPassport = parserPassport(dir, { L2: h.dateCell(2024, 6, 1), H2: null, P2: oldData + '\n' + legacy, Q2: oldStructure }, 'legacy.xlsx');
  const e = await core.runCheck(parserJob(legacyPassport, h.sample('Таблица-10.xlsx')));
  assert.deepEqual(h.errorCodes(e), ['E414']);
  const f = await core.runCheck(parserJob(legacyPassport, h.sample('Таблица-10.xlsx'), { historyKeys: `${legacy} = data-20230110T0000-structure-20230110T0000` }));
  assert.equal(f.ok, true, JSON.stringify(f.diagnostics));
  assert.ok(f.artifacts.passport.toString('utf8').includes(`data-20230110T0000-structure-20230110T0000,${legacy}\r\n`));

  // Метка D должна совпадать с датой последнего изменения, S — не позднее D.
  const g = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240602T0000' }));
  assert.ok(h.codes(g).includes('E412'));
  const i = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { structureLabel: '20240701T0000' }));
  assert.ok(h.codes(i).includes('E413'));
  // Повторный выпуск в тот же день: метку задаёт пользователь.
  const j = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { dataLabel: '20240601T1530' }));
  assert.equal(j.ok, true, JSON.stringify(j.diagnostics));
  assert.equal(j.files.data, 'data-20240601T1530-structure-20230110T0000.csv');

  // Сверка с файлом прежней структуры: изменение состава полей при прежней метке S.
  const prev = path.join(dir, 'structure-20230110T0000.csv');
  fs.writeFileSync(prev, a.artifacts.structure);
  const same = await core.runCheck(parserJob(passport, h.sample('Таблица-10.xlsx'), { previousStructurePath: prev }));
  assert.equal(same.ok, true, JSON.stringify(same.diagnostics));
  const changed = h.patchBook(h.sample('Таблица-10.xlsx'), path.join(dir, 'changed.xlsx'), { L2: 'Remark' });
  const k = await core.runCheck(parserJob(passport, changed, { previousStructurePath: prev }));
  assert.deepEqual(h.errorCodes(k), ['E423']);
});

test('8. Диагностика с местом ошибки; исходные книги и существующие результаты не изменяются', async () => {
  const before = h.snapshot(h.CASES);
  const out = h.tmpDir();
  fs.writeFileSync(path.join(out, 'прежний-результат.txt'), 'не трогать');
  const goodPassport = (ext) => h.sample(`Паспорт-ручной.${ext}`);

  for (const ext of EXTS) {
    // Неоднозначный лист.
    let res = await core.runExport({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`) } }, { outDir: out });
    assert.equal(res.status, 'invalid');
    let d = h.find(res.result, 'E107');
    assert.equal(d.length, 1, `E107 ${ext}`);
    assert.equal(d[0].book, `two_sheets.${ext}`);
    assert.match(d[0].message, /«Таблица», «Архив»/);
    // С явно выбранным листом книга читается; скрытый лист выбрать нельзя.
    res = await core.runCheck({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`), sheet: 'Таблица' } });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    res = await core.runCheck({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`two_sheets.${ext}`), sheet: 'Служебный' } });
    assert.deepEqual(h.errorCodes(res), ['E106']);
    // Единственный видимый лист с данными выбирается автоматически.
    res = await core.runCheck({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`one_data_sheet.${ext}`) } });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));

    const expectOne = async (file, code, cell, source = 'dataset') => {
      const job = source === 'dataset'
        ? { passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`${file}.${ext}`) } }
        : { passport: { path: h.caseFile(`${file}.${ext}`) }, dataset: { path: h.sample(`Таблица.${ext}`) } };
      const r = await core.runExport(job, { outDir: out });
      assert.equal(r.status, 'invalid', `${file}.${ext}`);
      const found = h.find(r.result, code);
      assert.equal(found.length, 1, `${code} в ${file}.${ext}: ${JSON.stringify(r.result.diagnostics)}`);
      assert.equal(found[0].cell, cell, `${file}.${ext}`);
      assert.equal(found[0].book, `${file}.${ext}`);
      assert.ok(found[0].sheet && found[0].message && found[0].fix);
      return r.result;
    };
    await expectOne('dup_header', 'E302', 'D1'); // повтор заголовка
    await expectOne('merged', 'E110', 'B4:C4'); // объединение
    await expectOne('formula', 'E113', 'J5'); // формула
    await expectOne('numeric_kladr', 'E306', 'G4'); // числовой КЛАДР
    await expectOne('hidden_row', 'E111', '5:5');
    await expectOne('hidden_col', 'E112', 'D:D');
    await expectOne('beyond_header', 'E304', 'N4');
    await expectOne('passport_link_mismatch', 'E406', 'H2', 'passport'); // несовпадающие URL в тексте и цели ссылки

    // Пустая строка внутри записей — предупреждение, выгрузка допускается.
    res = await core.runCheck({ passport: { path: goodPassport(ext) }, dataset: { path: h.caseFile(`empty_row_inside.${ext}`) } });
    assert.equal(res.ok, true);
    assert.equal(res.counts.records, 5);
    d = h.find(res, 'W305');
    assert.equal(d.length, 1);
    assert.equal(d[0].cell, '5:5');
  }

  // Подпись вместо URL в тексте ячейки: используется цель гиперссылки.
  const caption = await core.runCheck({ scenario: 'parser', baseUrl: h.BASE, standardUrl: h.STANDARD_URL, passport: { path: h.caseFile('passport_link_caption.ods') }, dataset: { path: h.sample('Таблица-10.ods') } });
  assert.equal(h.find(caption, 'E406').length, 0);
  assert.equal(h.find(caption, 'E407').length, 0, 'цель гиперссылки H2 совпадает с текущей версией');

  // Формулы, пароль, повреждение, несоответствие расширения.
  for (const [file, code] of [['password.xlsx', 'E104'], ['password.xls', 'E104'], ['password.ods', 'E104'], ['corrupt.xlsx', 'E105'], ['empty.xlsx', 'E105'], ['xlsx_named.xls', 'E103'], ['ods_named.xlsx', 'E103'], ['xls_named.ods', 'E103'], ['text_named.xls', 'E103']]) {
    const r = await core.runCheck({ passport: { path: goodPassport('xlsx') }, dataset: { path: h.caseFile(file) } });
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
  const out2 = h.tmpDir();
  const r1 = await core.runExport(job, { outDir: out1, startedAt: new Date(2024, 0, 1, 10, 0, 0) });
  const r2 = await core.runExport(job, { outDir: out2, startedAt: new Date(2025, 5, 5, 12, 30, 0) });
  assert.equal(r1.status, 'written');
  assert.equal(r2.status, 'written');
  for (const name of ['meta.csv', 'szn_dataset.csv', 'szn_structure.csv']) {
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
  const r3 = await core.runExport(job, { outDir: out3 }, { fs: failing({ method: 'writeSync', call: 3, code: 'ENOSPC' }) });
  assert.equal(r3.status, 'write-error');
  assert.equal(r3.writeError.code, 'E521');
  assert.deepEqual(fs.readdirSync(out3), [], 'нет ни готового, ни частичного комплекта, временные файлы очищены');

  // Отказ при публикации каталога (нет доступа).
  const r4 = await core.runExport(job, { outDir: out3 }, { fs: failing({ method: 'renameSync', call: 1, code: 'EACCES' }) });
  assert.equal(r4.status, 'write-error');
  assert.equal(r4.writeError.code, 'E520');
  assert.deepEqual(fs.readdirSync(out3), []);

  // Конфликт имени: прежний комплект заменяется только явно; при сбое замены он восстанавливается.
  const before = h.snapshot(r1.dir);
  fs.writeFileSync(path.join(r1.dir, 'заметки.txt'), 'посторонний файл');
  const conflict = await core.runExport(job, { outDir: out1 });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.conflict.replaceable, true);
  const failedReplace = await core.runExport(job, { outDir: out1, replace: true }, { fs: failing({ method: 'renameSync', call: 2, code: 'EPERM' }) });
  assert.equal(failedReplace.status, 'write-error');
  const afterFail = h.snapshot(r1.dir);
  for (const name of Object.keys(before)) assert.equal(afterFail[name], before[name], `прежний комплект восстановлен: ${name}`);
  assert.equal(fs.readFileSync(path.join(r1.dir, 'заметки.txt'), 'utf8'), 'посторонний файл');
  assert.deepEqual(fs.readdirSync(out1), ['7701234567-szn'], 'временные и резервные каталоги удалены');

  const replaced = await core.runExport(job, { outDir: out1, replace: true });
  assert.equal(replaced.status, 'written');
  assert.equal(replaced.replaced, true);
  assert.equal(fs.readFileSync(path.join(r1.dir, 'заметки.txt'), 'utf8'), 'посторонний файл', 'посторонние файлы сохраняются');
  assert.deepEqual(fs.readdirSync(out1), ['7701234567-szn']);

  // Каталог с тем же именем, созданный не приложением, не заменяется.
  const out5 = h.tmpDir();
  fs.mkdirSync(path.join(out5, '7701234567-szn'));
  fs.writeFileSync(path.join(out5, '7701234567-szn', 'чужой.txt'), 'x');
  const foreign = await core.runExport(job, { outDir: out5, replace: true });
  assert.equal(foreign.status, 'conflict');
  assert.equal(foreign.conflict.replaceable, false);
  assert.deepEqual(fs.readdirSync(path.join(out5, '7701234567-szn')), ['чужой.txt']);

  // Источник изменился после проверки.
  const dir = h.tmpDir();
  const p = path.join(dir, 'Паспорт.xlsx');
  fs.copyFileSync(h.sample('Паспорт-ручной.xlsx'), p);
  const checked = await core.runCheck({ passport: { path: p }, dataset: { path: h.sample('Таблица.xlsx') } });
  h.patchBook(p, p, { B2: 'Другое название набора' });
  const stale = await core.runExport({ passport: { path: p }, dataset: { path: h.sample('Таблица.xlsx') } }, { outDir: h.tmpDir(), checked: { passportSha256: checked.sources.passport.sha256, datasetSha256: checked.sources.dataset.sha256 } });
  assert.equal(stale.status, 'source-changed');
});
