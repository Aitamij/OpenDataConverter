'use strict';
/**
 * Основной процесс приложения: окно, стандартные диалоги, запуск фоновых задач.
 *
 * Приложение работает локально: сетевые запросы окна блокируются, обновления и
 * отчёты о сбоях не используются. В каталоге настроек пользователя хранятся только
 * параметры окна и формата; пути источников и содержимое книг не сохраняются.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard, session } = require('electron');
const { Worker } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const APP_TITLE = 'Конвертер открытых данных';
const pkg = require('../../package.json');

app.setName('OpenDataConverter');
// Фоновые сетевые службы Chromium приложению не нужны.
app.commandLine.appendSwitch('disable-features', 'MediaRouter,OptimizationHints,Translate,AutofillServerCommunication');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('lang', 'ru');
// Интерфейс — обычная форма: программная отрисовка надёжнее на виртуальных машинах и удалённых сеансах.
if (process.env.ODC_GPU !== '1') app.disableHardwareAcceleration();

let mainWindow = null;
let lastDialogDir = null;

// ── Настройки пользователя ───────────────────────────────────────────────

const SETTINGS_DEFAULTS = { format: 'csv', scenario: 'manual', textColumns: 'КЛАДР', standardUrl: '', templates: { csv: [], json: [], xml: [] }, window: null };

/**
 * Шаблоны набора данных из настроек или из окна: по формату — строки таблицы шаблона
 * (CSV — 2 строки, JSON и XML — 3), ячейки — текст. Полная проверка выполняется ядром при проверке задания.
 */
const TEMPLATE_ROW_COUNT = { csv: 2, json: 3, xml: 3 };
function sanitizeTemplates(raw) {
  const out = {};
  for (const [format, nrows] of Object.entries(TEMPLATE_ROW_COUNT)) {
    const rows = raw && Array.isArray(raw[format]) ? raw[format] : [];
    out[format] = [];
    for (let r = 0; r < nrows; r++) {
      const row = Array.isArray(rows[r]) ? rows[r].slice(0, 500) : [];
      out[format].push(row.map((v) => (typeof v === 'string' ? v.slice(0, 2000) : '')));
    }
  }
  return out;
}
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = Object.assign({}, SETTINGS_DEFAULTS);

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      if (['csv', 'xml', 'json'].includes(raw.format)) settings.format = raw.format;
      if (['manual', 'parser'].includes(raw.scenario)) settings.scenario = raw.scenario;
      if (typeof raw.textColumns === 'string') settings.textColumns = raw.textColumns.slice(0, 500);
      if (typeof raw.standardUrl === 'string') settings.standardUrl = raw.standardUrl.slice(0, 500);
      if (raw.templates && typeof raw.templates === 'object') settings.templates = sanitizeTemplates(raw.templates);
      const w = raw.window;
      if (w && [w.width, w.height].every((n) => Number.isFinite(n) && n >= 480 && n <= 10000)) settings.window = w;
    }
  } catch (e) {
    /* настроек ещё нет или файл повреждён — используются значения по умолчанию */
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    const tmp = settingsFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, settingsFile());
  } catch (e) {
    /* каталог настроек недоступен для записи — работа продолжается без сохранения */
  }
}

// ── Фоновые задачи ───────────────────────────────────────────────────────

/** Текущая операция проверки или выгрузки. */
let activeJob = null; // { worker, flag, tempDir, kind, settle }

function runWorker(task, { exclusive }) {
  return new Promise((resolve) => {
    const flagBuffer = new SharedArrayBuffer(4);
    const flag = new Int32Array(flagBuffer);
    const worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { task, flag: flagBuffer } });
    const job = { worker, flag, tempDir: null, kind: task.kind, settled: false };
    const settle = (value) => {
      if (job.settled) return;
      job.settled = true;
      if (exclusive && activeJob === job) activeJob = null;
      resolve(value);
    };
    job.settle = settle;
    if (exclusive) activeJob = job;
    worker.on('message', (m) => {
      if (m.type === 'stage') {
        if (exclusive && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('job:stage', { text: m.text });
      } else if (m.type === 'temp') {
        job.tempDir = m.dir;
      } else if (m.type === 'commit') {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('job:commit');
      } else if (m.type === 'done') {
        settle({ status: 'done', payload: m.payload });
      } else if (m.type === 'cancelled') {
        cleanupJobTemp(job);
        settle({ status: 'cancelled' });
      } else if (m.type === 'error') {
        cleanupJobTemp(job);
        settle({ status: 'error', message: m.message });
      }
    });
    worker.on('error', (e) => {
      cleanupJobTemp(job);
      settle({ status: 'error', message: String((e && e.message) || e) });
    });
    worker.on('exit', () => {
      // Поток завершён без результата — принудительная остановка при отмене.
      if (!job.settled) {
        cleanupJobTemp(job);
        settle({ status: 'cancelled' });
      }
    });
  });
}

function cleanupJobTemp(job) {
  if (!job.tempDir) return;
  try {
    require('../core/writer').cleanupTemp(job.tempDir);
  } catch (e) {
    /* временный каталог уже удалён */
  }
  job.tempDir = null;
}

/**
 * Отмена текущей операции. Возвращает false, если публикация готового комплекта
 * уже началась и отмена невозможна.
 */
async function cancelActiveJob() {
  const job = activeJob;
  if (!job) return true;
  const previous = Atomics.compareExchange(job.flag, 0, 0, 1);
  if (previous === 2) return false;
  await job.worker.terminate();
  cleanupJobTemp(job);
  job.settle({ status: 'cancelled' });
  return true;
}

// ── Окно ─────────────────────────────────────────────────────────────────

function createWindow() {
  const w = settings.window || {};
  mainWindow = new BrowserWindow({
    width: w.width || 1000,
    height: w.height || 760,
    x: Number.isFinite(w.x) ? w.x : undefined,
    y: Number.isFinite(w.y) ? w.y : undefined,
    minWidth: 560,
    minHeight: 420,
    title: APP_TITLE,
    icon: path.join(__dirname, '..', '..', 'build', 'icon', 'icon-256.png'),
    backgroundColor: '#f4f5f7',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged || process.env.ODC_DEVTOOLS === '1',
    },
  });
  if (w.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  let closing = false;
  mainWindow.on('close', async (event) => {
    rememberWindow();
    if (!activeJob || closing) return;
    // Закрытие во время операции: дождаться завершения или отменить.
    event.preventDefault();
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      title: APP_TITLE,
      message: 'Операция ещё выполняется.',
      detail: 'Можно дождаться её завершения либо отменить операцию и закрыть приложение. При отмене временные файлы будут удалены, готовый комплект не появится.',
      buttons: ['Дождаться завершения', 'Отменить операцию и закрыть'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice !== 1) return;
    const cancelled = await cancelActiveJob();
    if (!cancelled) {
      dialog.showMessageBoxSync(mainWindow, {
        type: 'info',
        title: APP_TITLE,
        message: 'Запись готового комплекта уже началась и будет завершена.',
        buttons: ['Понятно'],
      });
      return;
    }
    closing = true;
    mainWindow.close();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function rememberWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const maximized = mainWindow.isMaximized();
  const b = maximized && settings.window ? settings.window : mainWindow.getNormalBounds();
  settings.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized };
  saveSettings();
}

function buildMenu() {
  const template = [
    {
      label: 'Файл',
      submenu: [{ label: 'Выход', role: 'quit', accelerator: 'CmdOrCtrl+Q' }],
    },
    {
      label: 'Правка',
      submenu: [
        { label: 'Отменить ввод', role: 'undo' },
        { label: 'Вернуть ввод', role: 'redo' },
        { type: 'separator' },
        { label: 'Вырезать', role: 'cut' },
        { label: 'Копировать', role: 'copy' },
        { label: 'Вставить', role: 'paste' },
        { label: 'Выделить всё', role: 'selectAll' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Увеличить масштаб', role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
        { label: 'Уменьшить масштаб', role: 'zoomOut' },
        { label: 'Масштаб 100 %', role: 'resetZoom' },
        { type: 'separator' },
        { label: 'Во весь экран', role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Справка',
      submenu: [
        {
          label: 'Инструкция пользователя',
          accelerator: 'F1',
          click: () => {
            const guide = path.join(__dirname, '..', '..', 'docs', 'USER_GUIDE.html');
            if (fs.existsSync(guide)) openHelpWindow(guide);
          },
        },
        {
          label: 'О программе',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'О программе',
              message: `${APP_TITLE}\nВерсия ${pkg.version}`,
              detail: `Подготовка паспорта, набора и структуры открытых данных по Методическим рекомендациям версии 4.0.\n\nElectron ${process.versions.electron}, ${process.platform} ${process.arch}.\nДанные обрабатываются локально, без подключения к сети.`,
              buttons: ['Закрыть'],
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let helpWindow = null;
function openHelpWindow(file) {
  if (helpWindow && !helpWindow.isDestroyed()) {
    helpWindow.focus();
    return;
  }
  helpWindow = new BrowserWindow({
    width: 860,
    height: 720,
    title: 'Инструкция пользователя',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  helpWindow.setMenuBarVisibility(false);
  helpWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  helpWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  helpWindow.loadFile(file);
}

// ── Обработчики запросов окна ────────────────────────────────────────────

function registerIpc() {
  ipcMain.handle('app:info', () => ({ version: pkg.version, platform: process.platform, title: APP_TITLE }));

  ipcMain.handle('settings:get', () => ({ format: settings.format, scenario: settings.scenario, textColumns: settings.textColumns, standardUrl: settings.standardUrl, templates: settings.templates }));
  ipcMain.handle('settings:save', (_e, patch) => {
    if (patch && typeof patch === 'object') {
      if (['csv', 'xml', 'json'].includes(patch.format)) settings.format = patch.format;
      if (['manual', 'parser'].includes(patch.scenario)) settings.scenario = patch.scenario;
      if (typeof patch.textColumns === 'string') settings.textColumns = patch.textColumns.slice(0, 500);
      if (typeof patch.standardUrl === 'string') settings.standardUrl = patch.standardUrl.slice(0, 500);
      if (patch.templates && typeof patch.templates === 'object') settings.templates = sanitizeTemplates(patch.templates);
      saveSettings();
    }
    return true;
  });

  ipcMain.handle('dialog:book', async (_e, title) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: title || 'Выбор книги',
      defaultPath: lastDialogDir || undefined,
      properties: ['openFile'],
      filters: [
        { name: 'Книги ODS, XLS, XLSX', extensions: ['ods', 'xls', 'xlsx'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    lastDialogDir = path.dirname(res.filePaths[0]);
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:folder', async (_e, current) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Папка результата',
      defaultPath: current || lastDialogDir || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:structure', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Файл прежней структуры',
      defaultPath: lastDialogDir || undefined,
      properties: ['openFile'],
      filters: [
        { name: 'Файлы структуры (CSV, XSD, JSON)', extensions: ['csv', 'xsd', 'json'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:save-report', async (_e, text) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Сохранить отчёт',
      defaultPath: path.join(lastDialogDir || app.getPath('documents'), 'validation-report.txt'),
      filters: [{ name: 'Текстовый файл', extensions: ['txt'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    try {
      fs.writeFileSync(res.filePath, String(text), 'utf8');
      return { saved: true, path: res.filePath };
    } catch (e) {
      return { saved: false, error: `Не удалось сохранить отчёт: ${e.code || e.message}` };
    }
  });

  ipcMain.handle('dialog:confirm-replace', async (_e, info) => {
    const buttons = info.replaceable ? ['Заменить прежний комплект', 'Выбрать другую папку', 'Отмена'] : ['Выбрать другую папку', 'Отмена'];
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: APP_TITLE,
      message: 'Конфликт имён в папке результата',
      detail: `${info.reason}\n\n${info.dir}\n\n${info.replaceable ? 'Прежний комплект можно заменить. Посторонние файлы в каталоге будут сохранены.' : 'Выберите другую папку результата.'}`,
      buttons,
      defaultId: info.replaceable ? 1 : 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    const picked = buttons[res.response];
    return picked === 'Заменить прежний комплект' ? 'replace' : picked === 'Выбрать другую папку' ? 'folder' : 'cancel';
  });

  // ── Шаблон набора данных: загрузка из книги и сохранение в книгу ─────────
  ipcMain.handle('template:load', async (_e, fallbackFormat) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Загрузить шаблон набора данных',
      defaultPath: lastDialogDir || undefined,
      properties: ['openFile'],
      filters: [
        { name: 'Книги ODS, XLS, XLSX', extensions: ['ods', 'xls', 'xlsx'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const filePath = res.filePaths[0];
    lastDialogDir = path.dirname(filePath);
    const done = await runWorker({ kind: 'template-read', path: filePath, fallbackFormat: String(fallbackFormat || 'csv') }, { exclusive: false });
    if (done.status === 'done') return done.payload;
    return { ok: false, fileName: path.basename(filePath), error: { code: 'E105', message: done.message || 'книга не прочитана' } };
  });

  ipcMain.handle('template:save', async (_e, templates) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Сохранить шаблон набора данных',
      defaultPath: path.join(lastDialogDir || app.getPath('documents'), 'Шаблон набора данных.xlsx'),
      filters: [
        { name: 'Книга XLSX', extensions: ['xlsx'] },
        { name: 'Книга ODS', extensions: ['ods'] },
        { name: 'Книга XLS', extensions: ['xls'] },
      ],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    lastDialogDir = path.dirname(res.filePath);
    const done = await runWorker({ kind: 'template-write', path: res.filePath, templates: sanitizeTemplates(templates) }, { exclusive: false });
    if (done.status === 'done' && done.payload.ok) return { saved: true, path: done.payload.path, formats: done.payload.saved };
    return { saved: false, error: `Не удалось сохранить шаблон: ${done.status === 'done' ? done.payload.error : done.message || 'внутренняя ошибка'}` };
  });

  ipcMain.handle('book:inspect', async (_e, filePath) => {
    const res = await runWorker({ kind: 'inspect', path: String(filePath) }, { exclusive: false });
    if (res.status === 'done') return res.payload;
    return { ok: false, fileName: path.basename(String(filePath)), error: { code: 'E105', message: res.message || 'книга не прочитана' } };
  });

  const startJob = (task) => {
    if (activeJob) return Promise.resolve({ status: 'busy' });
    return runWorker(task, { exclusive: true });
  };
  ipcMain.handle('job:check', (_e, job) => startJob({ kind: 'check', job }));
  ipcMain.handle('job:export', (_e, p) => startJob({ kind: 'export', job: p.job, outDir: p.outDir, replace: !!p.replace, checked: p.checked }));
  ipcMain.handle('job:cancel', () => cancelActiveJob());

  ipcMain.handle('shell:open-folder', async (_e, dir) => {
    const error = await shell.openPath(String(dir));
    return error ? { ok: false, error } : { ok: true };
  });
  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text));
    return true;
  });
}

// ── Запуск ───────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  loadSettings();
  // Окну разрешены только локальные ресурсы. Единственное сетевое обращение приложения —
  // запрос текущего времени у серверов NTP в фоновой задаче (src/core/clock.js).
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const ok = details.url.startsWith('file://') || details.url.startsWith('devtools://') || details.url.startsWith('chrome-extension://');
    callback({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  buildMenu();
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
