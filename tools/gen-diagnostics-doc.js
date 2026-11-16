#!/usr/bin/env node
'use strict';
/**
 * Справочник диагностик docs/DIAGNOSTICS.md из каталога src/core/diagnostics.js.
 * Запуск: npm run docs:diagnostics
 */
const fs = require('fs');
const path = require('path');
const { CATALOG, levelOf } = require('../src/core/diagnostics');

const GROUPS = [
  ['1', 'Файлы и книги'],
  ['2', 'Паспорт'],
  ['3', 'Набор данных'],
  ['4', 'Ссылки и версии'],
  ['5', 'Имена файлов, контрольное чтение и запись'],
  ['6', 'Шаблон набора данных'],
];

const cell = (s) => String(s).replace(/\|/g, '\\|');
const lines = [
  '# Справочник диагностик',
  '',
  'Файл сформирован командой `npm run docs:diagnostics` из каталога `src/core/diagnostics.js` — не редактируйте его вручную.',
  '',
  'Код начинается с буквы уровня: **E** — ошибка, комплект не формируется; **W** — предупреждение, выгрузка допускается.',
  'В отчёте и в окне приложения каждая диагностика дополняется именем книги, листом, адресом ячейки или названием правила.',
  '',
];
for (const [digit, title] of GROUPS) {
  lines.push(`## ${digit}xx. ${title}`, '', '| Код | Уровень | Причина | Способ исправления |', '| --- | --- | --- | --- |');
  for (const code of Object.keys(CATALOG).filter((c) => c[1] === digit).sort((a, b) => a.slice(1).localeCompare(b.slice(1)))) {
    const e = CATALOG[code];
    lines.push(`| ${code} | ${levelOf(code) === 'error' ? 'Ошибка' : 'Предупреждение'} | ${cell(e.title)} | ${cell(e.fix)} |`);
  }
  lines.push('');
}
const out = path.join(__dirname, '..', 'docs', 'DIAGNOSTICS.md');
fs.writeFileSync(out, lines.join('\n'));
console.log(`${out}: ${Object.keys(CATALOG).length} диагностик`);
