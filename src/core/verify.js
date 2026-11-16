'use strict';
/**
 * Контрольная проверка сформированных файлов (раздел 6 ТЗ, строка «Файлы»):
 * UTF-8, синтаксис сериализации, число строк и полей, соответствие структуре.
 * CSV повторно читается стандартным парсером (csv-parse), XML проверяется по XSD
 * (libxml2, сборка WebAssembly), JSON — по JSON Schema Draft 4 (Ajv).
 */

const { parse: parseCsv } = require('csv-parse/sync');
const { SaxesParser } = require('saxes');
const Ajv = require('ajv-draft-04');
const { idsOf, STRUCTURE_HEADER, FIELD_FORMAT, structureJsonSchemaObject } = require('./serialize');

function decodeUtf8(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error('файл начинается с BOM');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(buf);
}

function readCsv(text) {
  return parseCsv(text, {
    delimiter: ',',
    quote: '"',
    escape: '"',
    record_delimiter: '\r\n',
    relax_column_count: true,
    skip_empty_lines: false,
    trim: false,
    bom: false,
  });
}

function sameRow(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function compareTable(actual, expected, fileName, fail) {
  if (actual.length !== expected.length) {
    fail(`${fileName}: прочитано строк ${actual.length}, ожидалось ${expected.length}`);
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (!sameRow(actual[i], expected[i])) {
      fail(`${fileName}: запись ${i + 1} после повторного чтения отличается от исходной (полей ${actual[i].length}, ожидалось ${expected[i].length})`);
      return false;
    }
  }
  return true;
}

/** Чтение записей из dataset.xml средствами SAX-парсера. */
function readXmlRecords(text) {
  const parser = new SaxesParser({ xmlns: false, position: false });
  const records = [];
  let depth = 0;
  let rootName = null;
  let record = null;
  let field = null;
  let value = '';
  parser.on('error', (e) => {
    throw e;
  });
  parser.on('opentag', (tag) => {
    depth++;
    if (depth === 1) rootName = tag.name;
    else if (depth === 2) {
      if (tag.name !== 'record') throw new Error('неожиданный элемент «' + tag.name + '»');
      record = [];
    } else if (depth === 3) {
      field = tag.name;
      value = '';
    } else {
      throw new Error('неожиданная вложенность элементов');
    }
  });
  parser.on('text', (t) => {
    if (depth === 3) value += t;
  });
  parser.on('cdata', (t) => {
    if (depth === 3) value += t;
  });
  parser.on('closetag', () => {
    if (depth === 3) {
      record.push([field, value]);
      field = null;
    } else if (depth === 2) {
      records.push(record);
      record = null;
    }
    depth--;
  });
  parser.write(text).close();
  return { rootName, records };
}

/** Число описанных полей в XSD и их аннотации. */
function readXsdFields(text) {
  const parser = new SaxesParser({ xmlns: true, position: false });
  const XS = 'http://www.w3.org/2001/XMLSchema';
  const fields = [];
  let depthSeq = 0;
  let current = null;
  let docLang = null;
  let docText = '';
  parser.on('error', (e) => {
    throw e;
  });
  parser.on('opentag', (tag) => {
    if (tag.uri !== XS) return;
    if (tag.local === 'sequence') depthSeq++;
    else if (tag.local === 'element' && depthSeq === 2) {
      current = { name: tag.attributes.name.value, type: tag.attributes.type ? tag.attributes.type.value : '', ru: null, en: null };
    } else if (tag.local === 'documentation' && current) {
      const lang = Object.values(tag.attributes).find((a) => a.local === 'lang');
      docLang = lang ? lang.value : '';
      docText = '';
    }
  });
  parser.on('text', (t) => {
    if (docLang !== null) docText += t;
  });
  parser.on('closetag', (tag) => {
    if (tag.uri !== XS) return;
    if (tag.local === 'sequence') depthSeq--;
    else if (tag.local === 'documentation' && current && docLang !== null) {
      if (docLang === 'ru') current.ru = docText;
      if (docLang === 'en') current.en = docText;
      docLang = null;
    } else if (tag.local === 'element' && current && depthSeq === 2) {
      fields.push(current);
      current = null;
    }
  });
  parser.write(text).close();
  return fields;
}

async function validateXmlByXsd(xmlText, xsdText, names) {
  // Модуль загружается по требованию: он нужен только для формата XML.
  const { validateXML } = require('xmllint-wasm');
  const bytes = Buffer.byteLength(xmlText) + Buffer.byteLength(xsdText);
  const pages = Math.min(32768, Math.max(512, Math.ceil((bytes * 12) / 65536)));
  const result = await validateXML({
    xml: [{ fileName: names.data, contents: xmlText }],
    schema: [{ fileName: names.structure, contents: xsdText }],
    initialMemoryPages: Math.min(pages, 4096),
    maxMemoryPages: pages,
  });
  return result;
}

/**
 * @param {object} p
 * @param {'csv'|'xml'|'json'} p.format
 * @param {object} p.dataset  набор по шаблону формата: { headers, descriptions, ids, rows, ncols }
 * @param {string[][]|null} p.metaRows ожидаемые строки паспорта; null — паспорт не формируется и не проверяется
 * @param {{passport:Buffer, data:Buffer, structure:Buffer}} p.buffers
 * @param {{passport:string, data:string, structure:string}} p.names
 * @param {(message:string, code?:string)=>void} p.fail сообщение об ошибке контрольной проверки
 */
async function verifyArtifacts({ format, dataset, metaRows, buffers, names, fail }) {
  const texts = {};
  const withPassport = !!metaRows;
  for (const role of withPassport ? ['passport', 'data', 'structure'] : ['data', 'structure']) {
    try {
      texts[role] = decodeUtf8(buffers[role]);
    } catch (e) {
      fail(`${names[role]}: файл не в кодировке UTF-8 без BOM (${e.message})`);
      return false;
    }
  }
  let ok = true;
  const failed = (message, code) => {
    ok = false;
    fail(message, code);
  };

  // Паспорт.
  if (withPassport) {
    try {
      const rows = readCsv(texts.passport);
      if (compareTable(rows, metaRows, names.passport, failed)) {
        const keys = rows.slice(1).map((r) => r[0]);
        if (new Set(keys).size !== keys.length) failed(`${names.passport}: ключи паспорта повторяются`);
      }
    } catch (e) {
      failed(`${names.passport}: ошибка синтаксиса CSV (${e.message})`);
    }
  }

  const ids = idsOf(dataset);

  if (format === 'csv') {
    try {
      const rows = readCsv(texts.data);
      compareTable(rows, [dataset.headers].concat(dataset.rows), names.data, failed);
    } catch (e) {
      failed(`${names.data}: ошибка синтаксиса CSV (${e.message})`);
    }
    try {
      const rows = readCsv(texts.structure);
      const expected = [STRUCTURE_HEADER].concat(dataset.headers.map((h, i) => [h, dataset.descriptions[i], h, FIELD_FORMAT]));
      compareTable(rows, expected, names.structure, failed);
    } catch (e) {
      failed(`${names.structure}: ошибка синтаксиса CSV (${e.message})`);
    }
  } else if (format === 'xml') {
    try {
      const parsed = readXmlRecords(texts.data);
      if (parsed.rootName !== 'dataset') failed(`${names.data}: корневой элемент «${parsed.rootName}», ожидался dataset`);
      if (parsed.records.length !== dataset.rows.length) {
        failed(`${names.data}: прочитано записей ${parsed.records.length}, ожидалось ${dataset.rows.length}`);
      } else {
        for (let r = 0; r < parsed.records.length && ok; r++) {
          const rec = parsed.records[r];
          if (rec.length !== ids.length) {
            failed(`${names.data}: в записи ${r + 1} полей ${rec.length}, ожидалось ${ids.length}`);
            break;
          }
          for (let i = 0; i < ids.length; i++) {
            if (rec[i][0] !== ids[i] || rec[i][1] !== dataset.rows[r][i]) {
              failed(`${names.data}: запись ${r + 1}, поле ${ids[i]} после повторного чтения отличается от исходного значения`);
              break;
            }
          }
        }
      }
    } catch (e) {
      failed(`${names.data}: ошибка синтаксиса XML (${e.message})`);
    }
    try {
      const fields = readXsdFields(texts.structure);
      if (fields.length !== ids.length) {
        failed(`${names.structure}: описано полей ${fields.length}, в наборе ${ids.length}`);
      } else {
        for (let i = 0; i < ids.length; i++) {
          const fl = fields[i];
          if (fl.name !== ids[i] || fl.type !== 'xs:string' || fl.ru !== dataset.headers[i] || fl.en !== dataset.descriptions[i]) {
            failed(`${names.structure}: описание поля ${ids[i]} не совпадает с шаблоном набора`);
            break;
          }
        }
      }
    } catch (e) {
      failed(`${names.structure}: ошибка синтаксиса XSD (${e.message})`);
    }
    if (ok) {
      try {
        const res = await validateXmlByXsd(texts.data, texts.structure, names);
        if (!res.valid) {
          const first = res.errors.slice(0, 5).map((e) => e.message || e.rawMessage).join('; ');
          failed(`${names.data}: ${first}${res.errors.length > 5 ? `; ещё ошибок: ${res.errors.length - 5}` : ''}`, 'E511');
        }
      } catch (e) {
        failed(`${names.data}: проверка по XSD не выполнена (${e.message})`, 'E511');
      }
    }
  } else if (format === 'json') {
    let data = null;
    let schema = null;
    try {
      data = JSON.parse(texts.data);
    } catch (e) {
      failed(`${names.data}: ошибка синтаксиса JSON (${e.message})`);
    }
    try {
      schema = JSON.parse(texts.structure);
    } catch (e) {
      failed(`${names.structure}: ошибка синтаксиса JSON (${e.message})`);
    }
    if (data && schema) {
      if (JSON.stringify(schema) !== JSON.stringify(structureJsonSchemaObject(dataset))) {
        failed(`${names.structure}: схема после повторного чтения отличается от шаблона набора`);
      }
      if (!Array.isArray(data) || data.length !== dataset.rows.length) {
        failed(`${names.data}: прочитано записей ${Array.isArray(data) ? data.length : 0}, ожидалось ${dataset.rows.length}`);
      } else {
        for (let r = 0; r < data.length && ok; r++) {
          const keys = Object.keys(data[r]);
          if (keys.length !== ids.length) {
            failed(`${names.data}: в записи ${r + 1} полей ${keys.length}, ожидалось ${ids.length}`);
            break;
          }
          for (let i = 0; i < ids.length; i++) {
            if (keys[i] !== ids[i] || data[r][ids[i]] !== dataset.rows[r][i]) {
              failed(`${names.data}: запись ${r + 1}, поле ${ids[i]} после повторного чтения отличается от исходного значения`);
              break;
            }
          }
        }
      }
      try {
        const ajv = new Ajv({ allErrors: false, strict: true });
        const validate = ajv.compile(schema);
        if (!validate(data)) {
          const e = validate.errors[0];
          failed(`${names.data}: ${e.instancePath || '/'} ${e.message}`, 'E512');
        }
      } catch (e) {
        failed(`${names.structure}: схема не является корректной JSON Schema Draft 4 (${e.message})`, 'E512');
      }
    }
  }
  return ok;
}

module.exports = { verifyArtifacts, readCsv, readXmlRecords, readXsdFields, decodeUtf8 };
