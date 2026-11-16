'use strict';
/**
 * Сериализация набора, структуры и паспорта (разделы 4 и 5 ТЗ).
 * Все функции детерминированы: одинаковые входы дают побайтно одинаковый результат.
 *
 * Набор передаётся в виде, построенном по шаблону формата (template.js, applyTemplates):
 * { ncols, rows, headers — русские наименования, descriptions — английские описания,
 *   ids — имена полей XML и JSON }.
 */

const STRUCTURE_HEADER = ['field name', 'english description', 'russian description', 'format'];
const FIELD_FORMAT = 'string';

// ── CSV ──────────────────────────────────────────────────────────────────

/** Поле заключается в кавычки, если содержит запятую, кавычку, перенос или крайние пробелы. */
function csvField(value, isLast) {
  const s = String(value);
  if (s === '') return isLast ? '""' : '';
  if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * CSV: UTF-8 без BOM, разделитель «,», кавычки U+0022, окончание записей CRLF.
 * Завершающее пустое поле записывается как "" — запись не оканчивается запятой.
 */
function toCsv(rows) {
  let out = '';
  for (const row of rows) {
    const last = row.length - 1;
    for (let i = 0; i <= last; i++) {
      if (i > 0) out += ',';
      out += csvField(row[i], i === last);
    }
    out += '\r\n';
  }
  return out;
}

function datasetCsv(dataset) {
  return toCsv([dataset.headers].concat(dataset.rows));
}

function structureCsv(dataset) {
  const rows = [STRUCTURE_HEADER];
  for (let i = 0; i < dataset.ncols; i++) {
    rows.push([dataset.headers[i], dataset.descriptions[i], dataset.headers[i], FIELD_FORMAT]);
  }
  return toCsv(rows);
}

// ── Идентификаторы полей XML и JSON ──────────────────────────────────────

/** f001, f002, … — соглашение конвертера; ширина номера не меньше трёх цифр. */
function fieldIds(ncols) {
  const width = Math.max(3, String(ncols).length);
  const ids = [];
  for (let i = 1; i <= ncols; i++) ids.push('f' + String(i).padStart(width, '0'));
  return ids;
}

/** Имена полей набора: заданные шаблоном (dataset.ids) либо f001, f002, … */
function idsOf(dataset) {
  return Array.isArray(dataset.ids) && dataset.ids.length === dataset.ncols ? dataset.ids : fieldIds(dataset.ncols);
}

// ── XML и XSD ────────────────────────────────────────────────────────────

// Символы, недопустимые в XML 1.0.
const RE_XML_INVALID = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

/** Значение атрибута XML в двойных кавычках. */
function xmlAttr(s) {
  return xmlText(s).replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
}

function xmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
}

function findInvalidXmlChar(s) {
  const m = RE_XML_INVALID.exec(s);
  return m ? m[0].codePointAt(0) : null;
}

function datasetXml(dataset) {
  const ids = idsOf(dataset);
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<dataset>\n'];
  for (const row of dataset.rows) {
    let rec = '  <record>\n';
    for (let i = 0; i < ids.length; i++) {
      rec += '    <' + ids[i] + '>' + xmlText(row[i]) + '</' + ids[i] + '>\n';
    }
    rec += '  </record>\n';
    parts.push(rec);
  }
  parts.push('</dataset>\n');
  return parts.join('');
}

function structureXsd(dataset) {
  const ids = idsOf(dataset);
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n';
  out += '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" elementFormDefault="qualified">\n';
  out += '  <xs:element name="dataset">\n';
  out += '    <xs:complexType>\n';
  out += '      <xs:sequence>\n';
  out += '        <xs:element name="record" minOccurs="1" maxOccurs="unbounded">\n';
  out += '          <xs:complexType>\n';
  out += '            <xs:sequence>\n';
  for (let i = 0; i < ids.length; i++) {
    out += '              <xs:element name="' + xmlAttr(ids[i]) + '" type="xs:string">\n';
    out += '                <xs:annotation>\n';
    out += '                  <xs:documentation xml:lang="ru">' + xmlText(dataset.headers[i]) + '</xs:documentation>\n';
    out += '                  <xs:documentation xml:lang="en">' + xmlText(dataset.descriptions[i]) + '</xs:documentation>\n';
    out += '                </xs:annotation>\n';
    out += '              </xs:element>\n';
  }
  out += '            </xs:sequence>\n';
  out += '          </xs:complexType>\n';
  out += '        </xs:element>\n';
  out += '      </xs:sequence>\n';
  out += '    </xs:complexType>\n';
  out += '  </xs:element>\n';
  out += '</xs:schema>\n';
  return out;
}

// ── JSON и JSON Schema (Draft 4) ─────────────────────────────────────────

function datasetJson(dataset) {
  const ids = idsOf(dataset);
  if (dataset.rows.length === 0) return '[]\n';
  const parts = [];
  for (const row of dataset.rows) {
    const lines = [];
    for (let i = 0; i < ids.length; i++) {
      lines.push('    ' + JSON.stringify(ids[i]) + ': ' + JSON.stringify(row[i]));
    }
    parts.push('  {\n' + lines.join(',\n') + '\n  }');
  }
  return '[\n' + parts.join(',\n') + '\n]\n';
}

function structureJsonSchemaObject(dataset) {
  const ids = idsOf(dataset);
  const properties = {};
  for (let i = 0; i < ids.length; i++) {
    properties[ids[i]] = { title: dataset.headers[i], description: dataset.descriptions[i], type: FIELD_FORMAT };
  }
  return {
    $schema: 'http://json-schema.org/draft-04/schema#',
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      properties,
      required: ids,
      additionalProperties: false,
    },
  };
}

function structureJsonSchema(dataset) {
  return JSON.stringify(structureJsonSchemaObject(dataset), null, 2) + '\n';
}

// ── Паспорт meta.csv ─────────────────────────────────────────────────────

/** Порядок характеристик — как в примере § 6.3.2.1 методических рекомендаций. */
const META_ORDER = [
  'standardversion',
  'identifier',
  'title',
  'description',
  'creator',
  'created',
  'modified',
  'subject',
  'format',
  'provenance',
  'valid',
  'publishername',
  'publisherphone',
  'publishermbox',
];

function metaRows(meta, versionRows) {
  const rows = [['property', 'value']];
  for (const key of META_ORDER) {
    if (meta[key] !== undefined) rows.push([key, meta[key]]);
  }
  for (const row of versionRows) rows.push(row);
  return rows;
}

function metaCsv(meta, versionRows) {
  return toCsv(metaRows(meta, versionRows));
}

module.exports = {
  STRUCTURE_HEADER,
  FIELD_FORMAT,
  META_ORDER,
  toCsv,
  csvField,
  datasetCsv,
  structureCsv,
  fieldIds,
  idsOf,
  datasetXml,
  structureXsd,
  findInvalidXmlChar,
  datasetJson,
  structureJsonSchema,
  structureJsonSchemaObject,
  metaRows,
  metaCsv,
};
