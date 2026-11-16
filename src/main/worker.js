'use strict';
/**
 * Фоновая задача: чтение книг, проверка и запись комплекта выполняются в отдельном
 * потоке, чтобы окно оставалось отзывчивым (раздел 8 ТЗ).
 *
 * Отмена согласуется через общий флаг:
 *   0 — работа идёт, 1 — запрошена отмена, 2 — началась публикация готового комплекта
 *   (с этого момента отмена невозможна).
 */

const { parentPort, workerData } = require('worker_threads');
const core = require('../core');

const flag = new Int32Array(workerData.flag);
const isCancelled = () => Atomics.load(flag, 0) === 1;
const post = (message) => parentPort.postMessage(message);

async function run() {
  const { task } = workerData;
  const hooks = {
    onStage: (text) => post({ type: 'stage', text }),
    isCancelled,
  };
  if (task.kind === 'inspect') {
    return core.inspectBook(task.path);
  }
  if (task.kind === 'template-read') {
    return core.readTemplateBook(task.path, { fallbackFormat: task.fallbackFormat });
  }
  if (task.kind === 'template-write') {
    return core.writeTemplateBook(task.path, task.templates);
  }
  if (task.kind === 'check') {
    const startedAt = new Date();
    const result = await core.runCheck(task.job, hooks);
    return { result, reportText: core.buildCheckReport(result, startedAt) };
  }
  if (task.kind === 'export') {
    const startedAt = new Date();
    const res = await core.runExport(task.job, { outDir: task.outDir, replace: task.replace, checked: task.checked, startedAt }, Object.assign({}, hooks, {
      onTemp: (dir) => post({ type: 'temp', dir }),
      beforeCommit: () => {
        // Публикация начинается, только если отмена не запрошена.
        if (Atomics.compareExchange(flag, 0, 0, 2) !== 0) throw new core.CancelledError();
        post({ type: 'commit' });
      },
    }));
    if (res.result) {
      res.reportText = res.reportText || core.buildCheckReport(res.result, startedAt);
      if (res.status === 'write-error') {
        const { buildReport } = require('../core/report');
        res.reportText = buildReport({
          result: res.result,
          run: { appVersion: core.APP_VERSION, startedAt, operation: 'check', writeProblem: `Ошибка ${res.writeError.code}: ${res.writeError.message}` },
        });
      }
    }
    return res;
  }
  throw new Error('Неизвестная задача: ' + task.kind);
}

run().then(
  (payload) => post({ type: 'done', payload }),
  (error) => {
    if (error && error.cancelled) post({ type: 'cancelled' });
    else post({ type: 'error', message: String((error && error.message) || error), stack: error && error.stack });
  }
);
