'use strict';
/**
 * Запись комплекта (раздел 6 ТЗ, «Отчёт и запись результата»).
 *
 * Файлы сначала записываются во временный каталог рядом с местом назначения и
 * перечитываются. Готовый комплект появляется одним переименованием каталога.
 * При замене прежний комплект восстанавливается, если замена не удалась.
 * Посторонние файлы прежнего каталога сохраняются.
 */

const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseKitFileList } = require('./report');
const { REPORT_FILE } = require('./publication');

const TMP_PREFIX = '.odc-tmp-';
const BACKUP_PREFIX = '.odc-backup-';

class WriteError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.code = code; // код диагностики E520…E525
    this.cause = cause;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Причина ошибки файловой системы в терминах отчёта о записи. */
function classifyFsError(e, what) {
  const sys = e && e.code;
  if (sys === 'EACCES' || sys === 'EPERM' || sys === 'EROFS') return new WriteError('E520', `${what}: нет доступа на запись (${sys})`, e);
  if (sys === 'ENOSPC' || sys === 'EDQUOT') return new WriteError('E521', `${what}: недостаточно свободного места (${sys})`, e);
  if (sys === 'EEXIST' || sys === 'ENOTEMPTY') return new WriteError('E522', `${what}: имя уже занято (${sys})`, e);
  if (e instanceof WriteError) return e;
  return new WriteError('E524', `${what}: ${sys || (e && e.message) || 'неизвестная ошибка'}`, e);
}

function exists(fs, p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

/**
 * Состояние места назначения.
 * @returns {{state:'free'|'empty-dir'|'app-kit'|'foreign', kitFiles?:string[], foreignFiles?:string[]}}
 */
function inspectTarget(target, fs = nodeFs) {
  if (!exists(fs, target)) return { state: 'free' };
  const st = fs.lstatSync(target);
  if (!st.isDirectory()) return { state: 'foreign' };
  const entries = fs.readdirSync(target);
  if (entries.length === 0) return { state: 'empty-dir' };
  if (!entries.includes(REPORT_FILE)) return { state: 'foreign' };
  let listed;
  try {
    listed = parseKitFileList(fs.readFileSync(path.join(target, REPORT_FILE), 'utf8'));
  } catch (e) {
    return { state: 'foreign' };
  }
  if (!listed) return { state: 'foreign' };
  const kitNames = new Set(listed.concat([REPORT_FILE]));
  const kitFiles = entries.filter((n) => kitNames.has(n));
  const foreignFiles = entries.filter((n) => !kitNames.has(n));
  return { state: 'app-kit', kitFiles, foreignFiles };
}

function removeDir(fs, dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    /* очистка временных файлов — по возможности */
  }
}

/**
 * Записать комплект.
 *
 * @param {object} p
 * @param {string} p.outDir   папка результата (должна существовать)
 * @param {string} p.kitName  имя создаваемого каталога комплекта
 * @param {{name:string, data:Buffer}[]} p.files
 * @param {boolean} [p.replace] явная замена прежнего комплекта приложения
 * @param {object} [p.hooks]  { onTemp(dir), beforeCommit(), isCancelled() }
 * @param {object} [p.fs]     реализация fs (для имитации сбоев в тестах)
 * @returns {{status:'written', dir:string, files:{name:string,size:number,sha256:string}[], replaced:boolean}
 *          |{status:'conflict', dir:string, replaceable:boolean, reason:string}
 *          |{status:'cancelled'}}
 * @throws {WriteError}
 */
function writeKit({ outDir, kitName, files, replace = false, hooks = {}, fs = nodeFs }) {
  if (!outDir) throw new WriteError('E525', 'папка результата не выбрана');
  let outStat;
  try {
    outStat = fs.statSync(outDir);
  } catch (e) {
    throw new WriteError('E525', `«${outDir}»: ${e.code || e.message}`, e);
  }
  if (!outStat.isDirectory()) throw new WriteError('E525', `«${outDir}» не является папкой`);

  const target = path.join(outDir, kitName);
  let targetInfo;
  try {
    targetInfo = inspectTarget(target, fs);
  } catch (e) {
    throw classifyFsError(e, `«${target}»`);
  }
  const newNames = new Set(files.map((f) => f.name));
  if (targetInfo.state === 'foreign') {
    return { status: 'conflict', dir: target, replaceable: false, reason: 'В папке результата уже есть файл или каталог с таким именем, не созданный приложением.' };
  }
  if (targetInfo.state === 'app-kit') {
    const clash = targetInfo.foreignFiles.filter((n) => newNames.has(n));
    if (clash.length) {
      return { status: 'conflict', dir: target, replaceable: false, reason: `В каталоге прежнего комплекта есть посторонние файлы с именами нового комплекта: ${clash.join(', ')}.` };
    }
    if (!replace) {
      return { status: 'conflict', dir: target, replaceable: true, reason: 'В папке результата уже есть комплект, сформированный приложением.' };
    }
  }

  const cancelled = () => (hooks.isCancelled ? hooks.isCancelled() : false);
  let tmp = null;
  let backup = null;
  let committed = false;
  try {
    try {
      tmp = fs.mkdtempSync(path.join(outDir, TMP_PREFIX));
    } catch (e) {
      throw classifyFsError(e, `временный каталог в «${outDir}»`);
    }
    if (hooks.onTemp) hooks.onTemp(tmp);

    const written = [];
    for (const f of files) {
      if (cancelled()) return { status: 'cancelled' };
      const p = path.join(tmp, f.name);
      try {
        const fd = fs.openSync(p, 'wx');
        try {
          fs.writeSync(fd, f.data, 0, f.data.length, 0);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      } catch (e) {
        throw classifyFsError(e, `файл «${f.name}»`);
      }
      written.push({ name: f.name, size: f.data.length, sha256: sha256(f.data) });
    }
    // Проверка записанного: файлы перечитываются и сверяются с подготовленным содержимым.
    for (const w of written) {
      let back;
      try {
        back = fs.readFileSync(path.join(tmp, w.name));
      } catch (e) {
        throw classifyFsError(e, `контрольное чтение файла «${w.name}»`);
      }
      if (back.length !== w.size || sha256(back) !== w.sha256) {
        throw new WriteError('E524', `файл «${w.name}» записан с искажениями`);
      }
    }

    if (cancelled()) return { status: 'cancelled' };
    if (hooks.beforeCommit) hooks.beforeCommit();

    // ── Публикация готового каталога ─────────────────────────────────────
    let replaced = false;
    try {
      if (targetInfo.state === 'empty-dir') fs.rmdirSync(target);
      if (targetInfo.state === 'app-kit') {
        backup = path.join(outDir, BACKUP_PREFIX + crypto.randomBytes(6).toString('hex'));
        fs.renameSync(target, backup);
        const moved = [];
        try {
          fs.renameSync(tmp, target);
          for (const name of targetInfo.foreignFiles) {
            fs.renameSync(path.join(backup, name), path.join(target, name));
            moved.push(name);
          }
        } catch (e) {
          // Восстановление прежнего комплекта.
          try {
            for (const name of moved) fs.renameSync(path.join(target, name), path.join(backup, name));
            if (exists(fs, target)) fs.renameSync(target, tmp);
            fs.renameSync(backup, target);
            backup = null;
          } catch (restoreError) {
            throw new WriteError('E524', `замена не удалась (${e.code || e.message}), прежний комплект сохранён в «${backup}»`, e);
          }
          throw e;
        }
        replaced = true;
      } else {
        fs.renameSync(tmp, target);
      }
      committed = true;
    } catch (e) {
      throw classifyFsError(e, `каталог комплекта «${target}»`);
    }
    if (backup) {
      removeDir(fs, backup);
      backup = null;
    }
    return { status: 'written', dir: target, files: written, replaced };
  } finally {
    if (!committed && tmp) removeDir(fs, tmp);
  }
}

/** Удаление временного каталога задания (при отмене из интерфейса). */
function cleanupTemp(dir, fs = nodeFs) {
  if (dir && path.basename(dir).startsWith(TMP_PREFIX)) removeDir(fs, dir);
}

module.exports = { writeKit, inspectTarget, cleanupTemp, WriteError, TMP_PREFIX, BACKUP_PREFIX };
