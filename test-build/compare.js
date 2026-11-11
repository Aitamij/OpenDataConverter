#!/usr/bin/env node
'use strict';
/**
 * Сравнение результатов сборок: node test-build/compare.js КАТАЛОГ1 КАТАЛОГ2 [КАТАЛОГ3 …]
 * Каталоги создаются скриптом test-build/run-core.js. Код возврата 0 — файлы паспорта,
 * набора и структуры совпадают побайтно во всех каталогах.
 */
const fs = require('fs');
const path = require('path');

const dirs = process.argv.slice(2);
if (dirs.length < 2) {
  console.error('Использование: node test-build/compare.js КАТАЛОГ1 КАТАЛОГ2 [КАТАЛОГ3 …]');
  process.exit(2);
}
const tables = dirs.map((dir) => {
  const map = new Map();
  for (const line of fs.readFileSync(path.join(dir, 'sums.txt'), 'utf8').split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (m) map.set(m[2], m[1]);
  }
  return map;
});
dirs.forEach((dir, i) => {
  const first = fs.readFileSync(path.join(dir, 'run.log'), 'utf8').split('\n')[0];
  console.log(`[${i + 1}] ${dir}\n    ${first}`);
});
let ok = true;
const names = Array.from(new Set(tables.flatMap((t) => Array.from(t.keys())))).sort();
for (const name of names) {
  const hashes = tables.map((t) => t.get(name) || 'нет файла');
  const same = hashes.every((x) => x === hashes[0]) && hashes[0] !== 'нет файла';
  if (!same) ok = false;
  console.log(`${same ? 'совпадает' : 'РАЗЛИЧИЕ '}  ${name}  ${same ? hashes[0] : hashes.join(' | ')}`);
}
if (names.length === 0) ok = false;
console.log(ok ? `Итог: ${names.length} файлов совпадают побайтно во всех ${dirs.length} каталогах.` : 'Итог: результаты сборок различаются.');
process.exit(ok ? 0 : 1);
