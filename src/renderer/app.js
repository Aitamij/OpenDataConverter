'use strict';
/* Главное окно: выбор источников, параметры, проверка, выгрузка и предпросмотр. */

(function () {
  const api = window.odc;
  const $ = (id) => document.getElementById(id);

  const STRUCTURE_EXT = { csv: 'csv', xml: 'xsd', json: 'json' };
  const SCENARIO_TITLE = { manual: 'Ручная загрузка', parser: 'Импорт через HTML-парсер' };
  const LEVEL_TEXT = { error: 'Ошибка', warning: 'Предупреждение' };
  const MAIN_DIAG_LIMIT = 30;

  /**
   * Строки шаблона набора данных по форматам (как в src/core/template.js):
   * столбец шаблона — столбец набора данных, строки — характеристики поля.
   */
  const TEMPLATE_FORMATS = ['csv', 'json', 'xml'];
  const TEMPLATE_ROWS = {
    csv: [
      { label: 'russian description', hint: 'русское наименование поля' },
      { label: 'english description', hint: 'английское описание поля' },
    ],
    json: [
      { label: 'имя', hint: 'имя свойства; пусто — f001, f002…' },
      { label: 'title', hint: 'русское наименование поля' },
      { label: 'description', hint: 'английское описание поля' },
    ],
    xml: [
      { label: 'name', hint: '<xs:element name="…">; пусто — f001, f002…' },
      { label: 'xs:documentation xml:lang="ru"', hint: 'русское наименование поля' },
      { label: 'xs:documentation xml:lang="en"', hint: 'английское описание поля' },
    ],
  };
  const TEMPLATE_NOTE = {
    csv: 'Шаблон CSV: русское наименование поля — заголовок столбца в файле набора и в структуре, английское описание — в структуре. Обе строки обязательны для каждого поля.',
    json: 'Шаблон JSON: имя — ключ свойства в файле набора и в JSON Schema; title и description — наименование и описание поля в JSON Schema. Пустое имя заменяется на f001, f002… по номеру столбца.',
    xml: 'Шаблон XML: name — имя элемента в файле набора и в XSD (<xs:element name="…" type="xs:string">); две строки документации — наименование и описание поля. Пустое имя заменяется на f001, f002… по номеру столбца.',
  };
  const MAX_TEMPLATE_FIELDS = 500;
  /** Столько пустых столбцов показывает редактор для незаполненного шаблона. */
  const TEMPLATE_BLANK_COLUMNS = 2;
  const emptyTemplates = () => ({ csv: [[], []], json: [[], [], []], xml: [[], [], []] });

  const emptyBook = () => ({ path: '', fileName: '', kind: '', loading: false, ok: false, error: null, sheets: [], suitable: [], sheet: '' });

  const state = {
    passport: emptyBook(),
    dataset: emptyBook(),
    format: 'csv',
    outDir: '',
    // Шаблоны набора данных по форматам: строки таблицы шаблона (см. TEMPLATE_ROWS).
    templates: emptyTemplates(),
    params: {
      scenario: 'manual',
      dataFileName: '',
      structureFileName: '',
      baseUrl: '',
      passportUrl: '',
      standardUrl: '',
      dataLabel: '',
      structureLabel: '',
      historyKeys: '',
      previousStructurePath: '',
      textColumns: 'КЛАДР',
    },
    // idle | checking | ready | errors | exporting | exported
    phase: 'idle',
    committing: false,
    stage: '',
    result: null,
    reportText: '',
    exported: null, // { dir, files }
    // Решение о ссылке H без «/» в конце: { url, mode: 'dir' | 'file' }; действует, пока ссылка не изменилась.
    dataUrlMode: null,
    message: null, // { level, text } — сообщение поверх состояния (отмена, ошибка записи)
  };

  const busy = () => state.phase === 'checking' || state.phase === 'exporting';
  /**
   * Паспорт не выбран: формируются только файлы набора и структуры во всех форматах.
   * Формат набора и параметры, относящиеся к паспорту, в этом режиме недоступны.
   */
  const dataOnly = () => state.passport.path === '';
  const ALL_FORMATS = ['csv', 'xml', 'json'];

  // ── Шаблоны набора данных ────────────────────────────────────────────────

  /** Номер столбца (с нуля) → буквы A, B, …, AA, как в табличном редакторе. */
  function colName(c) {
    let name = '';
    for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name;
  }

  /** Шаблон без пустых столбцов в конце; строки одинаковой длины, ячейки без крайних пробелов. */
  function trimTemplate(format, rows) {
    const nrows = TEMPLATE_ROWS[format].length;
    const source = Array.from({ length: nrows }, (_, r) => (Array.isArray(rows && rows[r]) ? rows[r].map((v) => (typeof v === 'string' ? v.trim() : '')) : []));
    let ncols = 0;
    for (const row of source) {
      for (let c = row.length - 1; c >= ncols; c--) {
        if (row[c].trim() !== '') {
          ncols = c + 1;
          break;
        }
      }
    }
    ncols = Math.min(ncols, MAX_TEMPLATE_FIELDS);
    return source.map((row) => Array.from({ length: ncols }, (_, c) => row[c] || ''));
  }
  const trimTemplates = (templates) => Object.fromEntries(TEMPLATE_FORMATS.map((f) => [f, trimTemplate(f, templates && templates[f])]));
  const templateFields = (format, templates = state.templates) => (templates[format] && templates[format][0] ? templates[format][0].length : 0);
  /** Форматы с заданными шаблонами в порядке записи файлов: CSV, XML, JSON. */
  const templateFormats = () => ALL_FORMATS.filter((f) => templateFields(f) > 0);
  const formatList = (formats) => formats.map((f) => f.toUpperCase()).join(', ');

  // ── Вспомогательные функции построения разметки ──────────────────────────

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'on') for (const [evt, fn] of Object.entries(v)) node.addEventListener(evt, fn);
        else node.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const child of [].concat(children || [])) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function replace(node, children) {
    node.replaceChildren(...[].concat(children || []).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : document.createTextNode(String(c)))));
  }

  let toastTimer = null;
  /** Краткое сообщение в верхней части окна; показывается и поверх открытого диалога. */
  function toast(text) {
    const t = $('toast');
    const hide = () => {
      if (t.matches(':popover-open')) t.hidePopover();
    };
    clearTimeout(toastTimer);
    hide();
    t.textContent = text;
    t.showPopover();
    toastTimer = setTimeout(hide, 4000);
  }

  // ── Задание ──────────────────────────────────────────────────────────────

  function buildJob() {
    const p = state.params;
    if (dataOnly()) {
      // Без паспорта действуют только параметры набора: имена файлов, метки версий, текстовые столбцы.
      return {
        format: state.format,
        scenario: 'manual',
        passport: { path: '', sheet: '' },
        dataset: { path: state.dataset.path, sheet: state.dataset.sheet },
        templates: state.templates,
        textColumns: p.textColumns,
        manual: { dataFileName: p.dataFileName, structureFileName: p.structureFileName },
        dataLabel: p.dataLabel,
        structureLabel: p.structureLabel,
      };
    }
    return {
      format: state.format,
      scenario: p.scenario,
      passport: { path: state.passport.path, sheet: state.passport.sheet },
      dataset: { path: state.dataset.path, sheet: state.dataset.sheet },
      templates: state.templates,
      textColumns: p.textColumns,
      manual: { dataFileName: p.dataFileName, structureFileName: p.structureFileName },
      baseUrl: p.scenario === 'parser' ? p.baseUrl : '',
      passportUrl: p.scenario === 'parser' ? p.passportUrl : '',
      standardUrl: p.standardUrl,
      dataLabel: p.dataLabel,
      structureLabel: p.structureLabel,
      historyKeys: p.historyKeys,
      previousStructurePath: p.previousStructurePath,
      dataUrlMode: state.dataUrlMode ? state.dataUrlMode.mode : '',
    };
  }

  const bookReady = (b) => b.ok && b.sheet !== '';
  /** Шаблон, без которого проверка невозможна: без паспорта — любой, с паспортом — выбранного формата. */
  const templateReady = () => (dataOnly() ? templateFormats().length > 0 : templateFields(state.format) > 0);
  const canCheck = () => !busy() && bookReady(state.dataset) && (dataOnly() || bookReady(state.passport)) && templateReady();
  /** После нажатия «Сформировать комплект» повторный запуск блокируется на это время. */
  const EXPORT_LOCK_MS = 3000;
  let exportLockUntil = 0;
  const exportLocked = () => Date.now() < exportLockUntil;
  const canExport = () => (state.phase === 'ready' || state.phase === 'exported') && state.outDir.trim() !== '' && !exportLocked();

  /** Смена источника, листа или параметров обработки сбрасывает состояние проверки. */
  function invalidate() {
    if (busy()) return;
    state.phase = 'idle';
    state.result = null;
    state.reportText = '';
    state.exported = null;
    state.message = null;
    render();
  }

  // ── Выбор книг ───────────────────────────────────────────────────────────

  async function chooseBook(kind) {
    if (busy()) return;
    const title = kind === 'passport' ? 'Книга с паспортом набора' : 'Книга с таблицей записей';
    const filePath = await api.chooseBook(title);
    if (!filePath) return;
    const book = emptyBook();
    book.path = filePath;
    book.fileName = filePath.split(/[\\/]/).pop();
    book.loading = true;
    state[kind] = book;
    if (kind === 'passport') state.dataUrlMode = null;
    invalidate();
    const info = await api.inspectBook(filePath);
    if (state[kind] !== book) return; // за время чтения выбрана другая книга
    book.loading = false;
    if (info.ok) {
      book.ok = true;
      book.kind = info.kind;
      book.sheets = info.sheets;
      book.suitable = info.suitable;
      book.sheet = info.suitable.length === 1 ? info.suitable[0] : '';
      if (info.suitable.length === 0) {
        book.ok = false;
        book.error = 'В книге нет видимых листов с данными.';
      }
    } else {
      book.error = info.error.message;
    }
    invalidate();
  }

  /** Отказ от паспорта: возврат к формированию только файлов набора и структуры. */
  function clearPassport() {
    if (busy() || dataOnly()) return;
    state.passport = emptyBook();
    state.dataUrlMode = null;
    invalidate();
    $('btn-passport').focus();
  }

  function renderBook(kind) {
    const book = state[kind];
    const info = $(kind + '-info');
    const row = $(kind + '-sheet-row');
    const select = $(kind + '-sheet');
    if (!book.path) {
      replace(info, el('span', { class: 'muted', text: kind === 'passport' ? 'Книга с паспортом набора не выбрана' : 'Книга с таблицей записей не выбрана' }));
      row.hidden = true;
      return;
    }
    const parts = [el('span', { class: 'file-name', text: book.fileName, title: book.path })];
    if (book.loading) parts.push(el('span', { class: 'file-meta', text: ' — чтение книги…' }));
    else if (book.error) parts.push(el('div', { class: 'file-error', text: 'Ошибка: ' + book.error }));
    else if (book.sheet && book.suitable.length === 1) parts.push(el('span', { class: 'file-meta', text: ` — лист «${book.sheet}»` }));
    else if (book.sheet) parts.push(el('span', { class: 'file-meta', text: ` — лист «${book.sheet}»` }));
    else parts.push(el('span', { class: 'file-meta', text: ' — выберите лист' }));
    replace(info, parts);
    info.title = book.path;

    const needSelect = book.ok && book.suitable.length > 1;
    row.hidden = !needSelect;
    if (needSelect) {
      const options = [el('option', { value: '', text: '— выберите лист —' })].concat(book.suitable.map((name) => el('option', { value: name, text: name })));
      replace(select, options);
      select.value = book.sheet;
    }
    select.disabled = busy();
  }

  /**
   * Предупреждение под полем паспорта: ссылка H должна указывать на актуальную версию.
   * После проверки дополняется метками, если они взяты из имени файла в этой ссылке.
   */
  function renderPassportNote() {
    const note = $('passport-note');
    const book = state.passport;
    if (!book.ok) {
      note.hidden = true;
      return;
    }
    const r = state.result;
    const field = r && r.preview ? r.preview.passport.find((x) => x.n === 8) : null;
    const cell = field && field.cell ? field.cell : 'H2';
    let text = `Проверьте ссылки на текущую версию: «Гиперссылка (URL) на открытые данные» (${cell}) и строка 2 столбцов версий должны указывать на актуальную версию набора либо на каталог (адрес с «/» в конце), а не на прошлую версию. Если в ссылке версионное имя файла, метки версий и имена файлов берутся из него. Ссылка ${cell} используется, только когда текущая версия не указана в столбце версий данных.`;
    const cells = (r && r.labelCells) || {};
    const fromLink = r && r.labelSources && (r.labelSources.D === 'passport' || r.labelSources.S === 'passport');
    if (fromLink) {
      const where = Array.from(new Set([cells.D, cells.S].filter(Boolean))).join(' и ') || cell;
      text = `Метки версий взяты из имени файла в ссылке ${where}: D = ${r.labels.D || '—'}, S = ${r.labels.S || '—'}. ` + text;
    }
    note.textContent = 'Предупреждение. ' + text;
    note.hidden = false;
  }

  // ── Отрисовка ────────────────────────────────────────────────────────────

  /**
   * Имена файлов комплекта. Шаблон: <набор>-<D>-<структура>-<S>.<формат> и <структура>-<S>.<расширение>;
   * метки D и S становятся известны после проверки.
   */
  function fileNamesPreview() {
    const p = state.params;
    const fmt = state.format;
    const r = state.result;
    if (r && r.files && r.files.data && r.files.structure) return { data: r.files.data, structure: r.files.structure, passport: r.files.passport, report: r.files.report };
    const clean = (v, fallback) => (v || '').trim().replace(/\.(csv|xml|json|xsd)$/i, '') || fallback;
    const fixed = !dataOnly() && p.scenario === 'parser'; // у HTML-парсера основы имён фиксированы
    const dataBase = fixed ? 'data' : clean(p.dataFileName, 'data');
    const structBase = fixed ? 'structure' : clean(p.structureFileName, 'structure');
    // После проверки метки известны; до неё показываются заданные вручную либо обозначения <D> и <S>.
    const D = (r && r.labels && r.labels.D) || (p.dataLabel || '').trim() || '<D>';
    const S = (r && r.labels && r.labels.S) || (p.structureLabel || '').trim() || '<S>';
    return {
      data: `${dataBase}-${D}-${structBase}-${S}.${fmt}`,
      structure: `${structBase}-${S}.${STRUCTURE_EXT[fmt]}`,
      // Имена без расширения — для режима без паспорта, где формируются все форматы.
      dataStem: `${dataBase}-${D}-${structBase}-${S}`,
      structureStem: `${structBase}-${S}`,
      dataBase,
      passport: 'meta.csv',
      report: 'validation-report.txt',
    };
  }

  function render() {
    const isBusy = busy();
    const noPassport = dataOnly();
    renderTemplateSummary();
    renderBook('dataset');
    renderBook('passport');
    renderPassportNote();
    $('btn-passport-clear').hidden = noPassport;
    $('passport-hint').hidden = !noPassport;

    // Формат: без паспорта недоступен — файлы формируются в форматах с заданными шаблонами.
    for (const option of $('format').options) {
      option.textContent = option.value.toUpperCase() + (templateFields(option.value) > 0 ? '' : ' — шаблон не задан');
    }
    $('format').value = state.format;
    $('step-format').classList.toggle('is-off', noPassport);
    const names = fileNamesPreview();
    const formats = templateFormats();
    const dataExts = formats.map((f) => '.' + f).join(', ');
    const structExts = formats.map((f) => '.' + STRUCTURE_EXT[f]).join(', ');
    if (!noPassport) {
      $('format-hint').textContent = templateFields(state.format) > 0
        ? `Файл набора: ${names.data} · файл структуры: ${names.structure} · паспорт: ${names.passport}`
        : `Шаблон формата ${state.format.toUpperCase()} не задан: заполните его в редакторе шаблона (шаг 1) или выберите другой формат.`;
    } else if (formats.length) {
      $('format-hint').textContent = `Доступен после выбора паспорта. Без паспорта файлы формируются в форматах, для которых заданы шаблоны (${formatList(formats)}): набор — ${names.dataStem} (${dataExts}), структура — ${names.structureStem} (${structExts}).`;
    } else {
      $('format-hint').textContent = 'Доступен после выбора паспорта. Без паспорта файлы формируются в форматах, для которых заданы шаблоны; сейчас не задан ни один.';
    }

    // Папка результата
    if ($('out-dir').value !== state.outDir) $('out-dir').value = state.outDir;
    const r = state.result;
    const kitName = r && r.registry && r.registry.identifier ? r.kitDirName : null;
    if (noPassport) {
      $('out-hint').textContent = formats.length
        ? `Каждая выгрузка создаёт новый каталог «${names.dataBase}-<дата и время>» с файлами набора и структуры (${formatList(formats)}; файлов: ${formats.length * 2}) и отчётом ${names.report}.`
        : `Каждая выгрузка создаёт новый каталог «${names.dataBase}-<дата и время>» с файлами набора и структуры и отчётом ${names.report}.`;
    } else {
      $('out-hint').textContent = kitName
        ? `Каждая выгрузка создаёт новый каталог «${kitName}-<дата и время>» с файлами: ${names.passport}, ${names.data}, ${names.structure}, ${names.report}.`
        : `Каждая выгрузка создаёт новый каталог: идентификатор набора из паспорта и дата и время выгрузки. Файлы: ${names.passport}, ${names.data}, ${names.structure}, ${names.report}.`;
    }

    // Параметры
    const p = state.params;
    const summary = noPassport ? ['Паспорт не выбран: действуют имена файлов, метки версий и текстовые столбцы'] : [`Сценарий: ${SCENARIO_TITLE[p.scenario]}`];
    if (!noPassport && p.scenario === 'parser') summary.push(p.baseUrl ? `базовый URL: ${p.baseUrl}` : 'базовый URL не задан');
    if (p.textColumns) summary.push(`текстовые столбцы: ${p.textColumns}`);
    $('params-summary').textContent = summary.join(' · ');

    for (const id of ['btn-template', 'btn-passport', 'btn-passport-clear', 'btn-dataset', 'btn-out', 'out-dir', 'btn-params']) $(id).disabled = isBusy;
    $('format').disabled = isBusy || noPassport;
    $('btn-export').textContent = noPassport ? 'Сформировать файлы' : 'Сформировать комплект';

    // Действия
    $('btn-check').disabled = !canCheck();
    $('btn-export').disabled = !canExport();
    $('btn-cancel').hidden = !isBusy || state.committing;
    $('progress').hidden = !isBusy;
    $('progress-text').textContent = state.stage || (state.phase === 'checking' ? 'Проверка…' : 'Выгрузка…');
    $('actions-hint').hidden = isBusy;
    $('actions-hint').textContent = actionsHint();

    renderResult();
  }

  function actionsHint() {
    const noPassport = dataOnly();
    const what = noPassport ? 'файлы набора и структуры' : 'комплект';
    if (templateFormats().length === 0) return 'Задайте шаблон набора данных: «Редактор шаблона…» в шаге 1. По шаблону программа принимает набор данных.';
    if (!state.dataset.path) return 'Выберите книгу набора данных. Паспорт необязателен: без него формируются только файлы набора и структуры.';
    if (state.passport.loading || state.dataset.loading) return 'Чтение книги…';
    if (state.passport.error || state.dataset.error) return state.passport.error && !state.dataset.error ? 'Выберите другую книгу паспорта, исправьте исходный файл или уберите паспорт.' : 'Выберите другую книгу или исправьте исходный файл.';
    if (!bookReady(state.dataset) || (!noPassport && !bookReady(state.passport))) return 'Выберите лист книги.';
    if (!templateReady()) return `Шаблон формата ${state.format.toUpperCase()} не задан: заполните его в редакторе шаблона или выберите формат, для которого шаблон задан (${formatList(templateFormats())}).`;
    if (state.phase === 'idle') {
      return noPassport
        ? `Паспорт не выбран: будут сформированы только файлы набора и структуры в форматах с заданными шаблонами — ${formatList(templateFormats())}. Нажмите «Проверить».`
        : 'Нажмите «Проверить»: формирование комплекта доступно после успешной проверки.';
    }
    if (state.phase === 'errors') return 'Исправьте ошибки в исходной книге, шаблоне или параметрах и повторите проверку.';
    if (state.phase === 'ready' && !state.outDir.trim()) return `Чтобы сформировать ${what}, выберите папку результата.`;
    if (state.phase === 'ready') return `Проверка пройдена. Можно сформировать ${what}.`;
    if (state.phase === 'exported') {
      const done = noPassport ? 'Файлы сформированы.' : 'Комплект сформирован.';
      return exportLocked() ? `${done} Повторная выгрузка станет доступна через 3 секунды.` : `${done} Повторная выгрузка создаст новый каталог.`;
    }
    return '';
  }

  function setStatus(level, nodes) {
    const s = $('result-status');
    s.className = 'status status-' + level;
    replace(s, nodes);
  }

  function renderResult() {
    const r = state.result;
    const counts = $('result-counts');
    const files = $('result-files');
    const diagBox = $('result-diagnostics');
    $('btn-details').disabled = !r || busy();
    $('btn-save-report').disabled = !state.reportText || busy();
    $('btn-open-folder').hidden = !(state.phase === 'exported' && state.exported);

    // Без паспорта результат — файлы набора и структуры, с паспортом — комплект.
    const filesOnly = r ? r.mode === 'data' : dataOnly();
    const ready = filesOnly ? 'Файлы набора и структуры готовы к формированию.' : 'Комплект готов к формированию.';
    if (state.phase === 'checking') setStatus('idle', 'Выполняется проверка…');
    else if (state.phase === 'exporting') setStatus('idle', filesOnly ? 'Выполняется формирование файлов…' : 'Выполняется формирование комплекта…');
    else if (state.message) setStatus(state.message.level, [el('b', { text: levelWord(state.message.level) }), state.message.text]);
    else if (!r) setStatus('idle', 'Проверка не выполнялась.');
    else if (state.phase === 'exported') {
      setStatus('ok', [el('b', { text: filesOnly ? 'Файлы набора и структуры сформированы. ' : 'Комплект сформирован. ' }), `Каталог: ${state.exported.dir}`]);
    } else if (r.ok) {
      setStatus(r.counts.warnings ? 'warning' : 'ok', [
        el('b', { text: 'Ошибок нет. ' }),
        r.counts.warnings ? `Есть предупреждения (${r.counts.warnings}) — они не препятствуют выгрузке. ${ready}` : ready,
      ]);
    } else {
      setStatus('error', [el('b', { text: `Ошибка: найдено ошибок — ${r.counts.errors}. ` }), filesOnly ? 'Файлы не формируются, пока ошибки не исправлены.' : 'Комплект не формируется, пока ошибки не исправлены.']);
    }

    counts.hidden = !r;
    if (r) {
      const show = (id, v) => {
        $(id).textContent = v === null || v === undefined ? '—' : String(v);
      };
      show('c-records', r.counts.records);
      show('c-fields', r.counts.fields);
      show('c-errors', r.counts.errors);
      show('c-warnings', r.counts.warnings);
      $('c-errors').className = r.counts.errors ? 'has-errors' : '';
      $('c-warnings').className = r.counts.warnings ? 'has-warnings' : '';
    }

    if (r && (r.ok || state.phase === 'exported')) {
      const list = state.exported
        ? state.exported.files.map((f) => `${f.name} — ${f.size} байт`)
        : filesOnly
          ? r.outputs.map((o) => o.name).concat(r.files.report)
          : [r.files.passport, r.files.data, r.files.structure, r.files.report];
      const title = state.exported
        ? `${filesOnly ? 'Сформированные файлы' : 'Файлы комплекта'} (${state.exported.dir}):`
        : filesOnly
          ? `Состав результата без паспорта — набор и структура в форматах с заданными шаблонами (${formatList(r.formats)}):`
          : `Состав комплекта, формат ${r.format.toUpperCase()}:`;
      replace(files, [el('div', { text: title }), el('ul', null, list.map((name) => el('li', { text: name })))]);
      files.hidden = false;
    } else {
      files.hidden = true;
    }

    if (r && r.diagnostics.length) {
      const shown = r.diagnostics.slice(0, MAIN_DIAG_LIMIT);
      const nodes = [diagnosticsList(shown)];
      if (r.diagnostics.length > shown.length) {
        nodes.push(el('p', { class: 'hint diag-more', text: `Показано ${shown.length} из ${r.diagnostics.length} замечаний. Полный список — «Подробнее», вкладка «Проверка».` }));
      }
      replace(diagBox, nodes);
    } else {
      replace(diagBox, []);
    }
  }

  function levelWord(level) {
    return level === 'error' ? 'Ошибка: ' : level === 'warning' ? 'Предупреждение: ' : '';
  }

  function diagnosticsList(items) {
    return el(
      'ul',
      { class: 'diag-list', 'aria-label': 'Диагностика' },
      items.map((d) => {
        const where = [d.book, d.sheet ? `лист «${d.sheet}»` : ''].filter(Boolean).join(', ');
        const head = [el('span', { class: 'diag-level', text: LEVEL_TEXT[d.level] }), el('span', { class: 'diag-code', text: d.code })];
        if (where) head.push(el('span', { class: 'diag-where', text: where }));
        if (d.cell) {
          head.push(el('span', { class: 'diag-cell', text: d.cell }));
          head.push(
            el('button', {
              type: 'button',
              class: 'btn btn-small',
              text: 'Копировать адрес',
              'aria-label': `Копировать адрес ${d.cell}`,
              on: {
                click: async () => {
                  await api.copyText(d.cell);
                  toast(`Адрес ${d.cell} скопирован`);
                },
              },
            })
          );
        }
        if (d.rule) head.push(el('span', { class: 'diag-where', text: d.rule }));
        return el('li', { class: 'diag diag-' + d.level }, [
          el('div', { class: 'diag-head' }, head),
          el('div', { class: 'diag-text' }, [el('b', { text: 'Причина: ' }), d.message]),
          el('div', { class: 'diag-fix' }, [el('b', { text: 'Как исправить: ' }), d.fix]),
        ]);
      })
    );
  }

  // ── Проверка и выгрузка ──────────────────────────────────────────────────

  /**
   * Вопрос о ссылке на открытые данные, которая не указывает явно на каталог.
   * @returns {Promise<'dir'|'file'>} закрытие окна без выбора означает «файл»
   */
  function askLinkKind(choice) {
    return new Promise((resolve) => {
      const dlg = $('dlg-link');
      let answer = 'file';
      $('dlg-link-text').textContent = `В ячейке ${choice.cell} указана ссылка «${choice.url}». Она не оканчивается на «/» и не содержит имени файла с расширением, поэтому не указывает явно на каталог. Выберите, что это за ссылка.`;
      const pick = (value) => () => {
        answer = value;
        dlg.close();
      };
      const asDir = pick('dir');
      const asFile = pick('file');
      $('link-as-dir').addEventListener('click', asDir);
      $('link-as-file').addEventListener('click', asFile);
      dlg.addEventListener(
        'close',
        () => {
          $('link-as-dir').removeEventListener('click', asDir);
          $('link-as-file').removeEventListener('click', asFile);
          resolve(answer);
        },
        { once: true }
      );
      dlg.showModal();
    });
  }

  async function doCheck() {
    if (!canCheck()) return;
    state.phase = 'checking';
    state.stage = 'Подготовка…';
    state.message = null;
    state.result = null;
    state.reportText = '';
    state.exported = null;
    render();
    const res = await api.check(buildJob());
    state.stage = '';
    if (res.status === 'done') {
      state.result = res.payload.result;
      state.reportText = res.payload.reportText;
      state.phase = state.result.ok ? 'ready' : 'errors';
      // Ссылка на открытые данные без «/» в конце и без расширения: каталог это или файл, решает пользователь.
      const choice = state.result.dataUrlChoice;
      if (choice && (!state.dataUrlMode || state.dataUrlMode.url !== choice.url)) {
        render();
        const mode = await askLinkKind(choice);
        state.dataUrlMode = { url: choice.url, mode };
        // Проверка выполнялась с прежним решением (по умолчанию — «файл»): при другом выборе повторяется.
        if (mode !== (choice.mode || 'file')) return doCheck();
      }
    } else if (res.status === 'cancelled') {
      state.phase = 'idle';
      state.message = { level: 'idle', text: 'Проверка отменена.' };
    } else if (res.status === 'busy') {
      state.phase = 'idle';
    } else {
      state.phase = 'idle';
      state.message = { level: 'error', text: `проверка не выполнена (${res.message || 'внутренняя ошибка'}).` };
    }
    render();
    $('content').scrollTo({ top: $('content').scrollHeight });
  }

  async function doExport() {
    if (!canExport() || !state.result) return;
    exportLockUntil = Date.now() + EXPORT_LOCK_MS;
    setTimeout(render, EXPORT_LOCK_MS + 50);
    const clock = state.result.clock || {};
    const checked = {
      passportSha256: state.result.sources.passport ? state.result.sources.passport.sha256 : '',
      datasetSha256: state.result.sources.dataset.sha256,
      // Время, полученное при проверке: выгрузка использует те же метки версий и имена файлов.
      clockLabel: clock.label || '',
      clockSource: clock.source || '',
      clockServer: clock.server || '',
    };
    state.phase = 'exporting';
    state.committing = false;
    state.stage = 'Подготовка…';
    state.message = null;
    render();
    const res = await api.exportKit({ job: buildJob(), outDir: state.outDir.trim(), checked });
    state.stage = '';
    state.committing = false;
    if (res.status === 'cancelled') {
      state.phase = 'ready';
      state.message = { level: 'idle', text: 'Выгрузка отменена. Временные файлы удалены, каталог результата не создан.' };
      render();
      return;
    }
    if (res.status !== 'done') {
      state.phase = 'ready';
      state.message = { level: 'error', text: `результат не сформирован (${res.message || 'внутренняя ошибка'}).` };
      render();
      return;
    }
    const out = res.payload;
    if (out.result) {
      state.result = out.result;
      state.reportText = out.reportText || state.reportText;
    }
    if (out.status === 'written') {
      state.phase = 'exported';
      state.exported = { dir: out.dir, files: out.files };
    } else if (out.status === 'invalid') {
      state.phase = 'errors';
    } else if (out.status === 'source-changed') {
      state.phase = 'idle';
      state.result = null;
      state.reportText = '';
      state.message = { level: 'warning', text: out.message };
    } else if (out.status === 'write-error') {
      state.phase = 'ready';
      state.message = { level: 'error', text: `${out.writeError.message} (код ${out.writeError.code}). Каталог результата не создан, временные файлы удалены.` };
    } else if (out.status === 'conflict') {
      // Существующие каталоги не заменяются: повторная выгрузка создаст каталог с новым именем.
      state.phase = 'ready';
      state.message = { level: 'warning', text: 'Результат не записан: каталог с таким именем уже существует. Повторите выгрузку — будет создан новый каталог.' };
    }
    render();
  }

  async function doCancel() {
    const ok = await api.cancel();
    if (!ok) toast('Запись результата уже началась и будет завершена');
  }

  // ── Параметры ────────────────────────────────────────────────────────────

  const PARAM_FIELDS = {
    'p-data-name': 'dataFileName',
    'p-structure-name': 'structureFileName',
    'p-base-url': 'baseUrl',
    'p-passport-url': 'passportUrl',
    'p-standard-url': 'standardUrl',
    'p-data-label': 'dataLabel',
    'p-structure-label': 'structureLabel',
    'p-history': 'historyKeys',
    'p-prev-structure': 'previousStructurePath',
    'p-text-columns': 'textColumns',
  };

  function selectedScenario() {
    const checked = document.querySelector('input[name="scenario"]:checked');
    return checked ? checked.value : 'manual';
  }

  function syncParamsVisibility() {
    const scenario = selectedScenario();
    const noPassport = dataOnly();
    // Без паспорта имена файлов задаются всегда; у HTML-парсера с паспортом они фиксированы.
    for (const fs of document.querySelectorAll('#dlg-params fieldset[data-scenario]')) {
      fs.hidden = fs.dataset.scenario === 'manual' ? !noPassport && scenario !== 'manual' : fs.dataset.scenario !== scenario;
    }
    // Параметры, относящиеся к паспорту, недоступны, пока паспорт не выбран.
    $('params-mode-note').hidden = !noPassport;
    for (const node of document.querySelectorAll('#dlg-params [data-needs-passport]')) {
      node.classList.toggle('is-off', noPassport);
      if (node.tagName === 'FIELDSET') node.disabled = noPassport;
      else for (const control of node.querySelectorAll('input, textarea, button, select')) control.disabled = noPassport;
    }
    $('p-standard-hint').textContent =
      scenario === 'parser'
        ? 'Обязателен для импорта через HTML-парсер: подставляется в standardversion вместо значения 4.0 из книги.'
        : 'Необязателен: без URL в standardversion записывается значение 4.0.';
    $('p-data-name').placeholder = 'data';
    $('p-structure-name').placeholder = 'structure';
  }

  function openParams() {
    if (busy()) return;
    for (const radio of document.querySelectorAll('input[name="scenario"]')) radio.checked = radio.value === state.params.scenario;
    for (const [id, key] of Object.entries(PARAM_FIELDS)) $(id).value = state.params[key];
    syncParamsVisibility();
    $('dlg-params').showModal();
  }

  function applyParams(event) {
    event.preventDefault();
    // Недоступные без паспорта параметры не меняются: их значения сохраняются до выбора паспорта.
    const locked = (node) => !!node.closest('[data-needs-passport]') && dataOnly();
    const next = Object.assign({}, state.params);
    if (!dataOnly()) next.scenario = selectedScenario();
    for (const [id, key] of Object.entries(PARAM_FIELDS)) {
      if (locked($(id))) continue;
      next[key] = key === 'historyKeys' ? $(id).value.replace(/\r\n?/g, '\n') : $(id).value.trim();
    }
    const changed = JSON.stringify(next) !== JSON.stringify(state.params);
    state.params = next;
    $('dlg-params').close();
    if (changed) {
      api.saveSettings({ scenario: next.scenario, textColumns: next.textColumns, standardUrl: next.standardUrl });
      invalidate();
    }
    $('btn-params').focus();
  }

  // ── Редактор шаблона набора данных ───────────────────────────────────────

  /** Сводка о шаблонах в шаге «Набор данных» и предупреждение, если нужного шаблона нет. */
  function renderTemplateSummary() {
    const parts = TEMPLATE_FORMATS.map((f) => `${f.toUpperCase()} — ${templateFields(f) > 0 ? `полей: ${templateFields(f)}` : 'не задан'}`);
    $('template-summary').textContent = 'Шаблон набора данных: ' + parts.join(' · ');
    const note = $('template-note');
    if (templateFormats().length === 0) {
      note.textContent = 'Шаблон набора данных не задан. Откройте редактор шаблона и заполните или загрузите шаблон хотя бы одного формата: из него берутся наименования, описания и имена полей.';
      note.hidden = false;
    } else if (!dataOnly() && templateFields(state.format) === 0) {
      note.textContent = `Для конвертации с паспортом нужен шаблон выбранного формата: шаблон ${state.format.toUpperCase()} не задан.`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }
  }

  /** Черновик редактора: шаблоны правятся в копии и попадают в состояние по кнопке «Применить». */
  const editor = { draft: null, format: 'csv' };

  function tplColumns(format) {
    return editor.draft[format][0].length;
  }

  /** Показать хотя бы несколько пустых столбцов, чтобы было куда вводить. */
  function tplPad(format) {
    for (const row of editor.draft[format]) while (row.length < TEMPLATE_BLANK_COLUMNS) row.push('');
  }

  function tplStatus(level, text) {
    const node = $('tpl-status');
    node.hidden = !text;
    node.className = 'status status-' + level + ' tpl-status';
    node.textContent = text || '';
  }

  function tplCellId(r, c) {
    return `tpl-cell-${r}-${c}`;
  }

  function tplUpdateCount() {
    const format = editor.format;
    const filled = trimTemplate(format, editor.draft[format])[0].length;
    $('tpl-count').textContent = filled ? `Заполнено полей: ${filled}` : 'Шаблон не заполнен';
    for (const f of TEMPLATE_FORMATS) {
      const n = trimTemplate(f, editor.draft[f])[0].length;
      $('tpl-tab-' + f).textContent = `${f.toUpperCase()}${n ? ` · ${n}` : ''}`;
    }
  }

  function tplRenderGrid(focus) {
    const format = editor.format;
    const rows = editor.draft[format];
    const ncols = tplColumns(format);
    const head = [el('th', { class: 'tpl-rowhead', scope: 'col', text: 'Столбец набора данных' })];
    for (let c = 0; c < ncols; c++) {
      head.push(
        el('th', { scope: 'col' }, el('div', { class: 'tpl-colhead' }, [
          el('span', { text: colName(c) }),
          el('button', { type: 'button', class: 'btn btn-small', text: '×', title: `Удалить столбец ${colName(c)}`, 'aria-label': `Удалить столбец ${colName(c)}`, 'data-remove': String(c) }),
        ]))
      );
    }
    head.push(el('th', { class: 'tpl-tail', scope: 'col' }, el('button', { type: 'button', class: 'btn btn-small', text: '+', title: 'Добавить столбец', 'aria-label': 'Добавить столбец', 'data-add': '1' })));
    const body = TEMPLATE_ROWS[format].map((row, r) => {
      const cells = [el('th', { class: 'tpl-rowhead', scope: 'row' }, [`${r + 1}. ${row.label}`, el('small', { text: row.hint })])];
      for (let c = 0; c < ncols; c++) {
        const input = el('input', { type: 'text', id: tplCellId(r, c), spellcheck: 'false', autocomplete: 'off', 'aria-label': `${row.label}, столбец ${colName(c)}`, 'data-r': String(r), 'data-c': String(c) });
        input.value = rows[r][c];
        cells.push(el('td', null, input));
      }
      cells.push(el('td', { class: 'tpl-tail' }));
      return el('tr', null, cells);
    });
    replace($('tpl-grid'), [el('thead', null, el('tr', null, head)), el('tbody', null, body)]);
    $('tpl-add').disabled = ncols >= MAX_TEMPLATE_FIELDS;
    tplUpdateCount();
    if (focus) {
      const node = $(tplCellId(focus[0], focus[1]));
      if (node) {
        node.focus();
        node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  function tplSelect(format, focusTab) {
    editor.format = format;
    for (const f of TEMPLATE_FORMATS) {
      const tab = $('tpl-tab-' + f);
      const selected = f === format;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) tab.focus();
    }
    $('tpl-panel').setAttribute('aria-labelledby', 'tpl-tab-' + format);
    $('tpl-note').textContent = TEMPLATE_NOTE[format];
    $('tpl-clear').textContent = `Очистить шаблон ${format.toUpperCase()}`;
    tplPad(format);
    tplRenderGrid();
  }

  function tplAddColumn(focus) {
    const format = editor.format;
    if (tplColumns(format) >= MAX_TEMPLATE_FIELDS) return;
    for (const row of editor.draft[format]) row.push('');
    tplRenderGrid(focus ? [0, tplColumns(format) - 1] : null);
  }

  function tplRemoveColumn(c) {
    const format = editor.format;
    for (const row of editor.draft[format]) row.splice(c, 1);
    tplPad(format);
    tplRenderGrid([0, Math.min(c, tplColumns(format) - 1)]);
  }

  /** Вставка диапазона из табличного редактора: строки разделены переводом строки, ячейки — табуляцией. */
  function tplPaste(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.r) return;
    const text = (event.clipboardData && event.clipboardData.getData('text/plain')) || '';
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return; // одна ячейка — обычная вставка
    event.preventDefault();
    const format = editor.format;
    const rows = editor.draft[format];
    const r0 = Number(input.dataset.r);
    const c0 = Number(input.dataset.c);
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    let skipped = false;
    lines.forEach((line, i) => {
      if (r0 + i >= rows.length) {
        skipped = true;
        return;
      }
      line.split('\t').forEach((value, j) => {
        const c = c0 + j;
        if (c >= MAX_TEMPLATE_FIELDS) return;
        for (const row of rows) while (row.length <= c) row.push('');
        rows[r0 + i][c] = value.trim();
      });
    });
    tplRenderGrid([r0, c0]);
    tplStatus(skipped ? 'warning' : 'idle', skipped ? `Вставлены первые строки: в шаблоне ${format.toUpperCase()} только ${rows.length} строки.` : '');
  }

  function openTemplateEditor() {
    if (busy()) return;
    editor.draft = Object.fromEntries(TEMPLATE_FORMATS.map((f) => [f, state.templates[f].map((row) => row.slice())]));
    tplStatus('idle', '');
    // Открывается шаблон выбранного формата, а без паспорта — первый заданный.
    const start = !dataOnly() ? state.format : TEMPLATE_FORMATS.find((f) => templateFields(f) > 0) || 'csv';
    tplSelect(start);
    $('dlg-template').showModal();
  }

  function applyTemplates(event) {
    event.preventDefault();
    const next = trimTemplates(editor.draft);
    const changed = JSON.stringify(next) !== JSON.stringify(state.templates);
    state.templates = next;
    $('dlg-template').close();
    if (changed) {
      api.saveSettings({ templates: next });
      invalidate();
    }
    $('btn-template').focus();
  }

  async function tplLoad() {
    const res = await api.loadTemplate(editor.format);
    if (!res) return;
    if (!res.ok) {
      tplStatus('error', 'Ошибка: шаблон не загружен — ' + res.error.message);
      return;
    }
    for (const f of res.loaded) editor.draft[f] = trimTemplate(f, res.templates[f]);
    const list = formatList(res.loaded);
    let text;
    if (res.named) {
      text = `Загружено из книги «${res.fileName}»: ${res.loaded.length > 1 ? 'шаблоны' : 'шаблон'} ${list}.`;
    } else {
      text = `Лист «${res.sheet}» книги «${res.fileName}» загружен как шаблон ${list}: в книге нет листов с именами CSV, JSON, XML.`;
      if (res.otherSheets && res.otherSheets.length) text += ` Остальные листы не прочитаны: ${res.otherSheets.map((n) => '«' + n + '»').join(', ')}.`;
    }
    // Показывается загруженный шаблон: открытая вкладка, если она загружена, иначе первый загруженный формат.
    tplSelect(res.loaded.includes(editor.format) ? editor.format : res.loaded[0]);
    tplStatus('ok', text + ' Проверьте поля и нажмите «Применить».');
  }

  async function tplSave() {
    const filled = trimTemplates(editor.draft);
    if (TEMPLATE_FORMATS.every((f) => filled[f][0].length === 0)) {
      tplStatus('warning', 'Сохранять нечего: ни один шаблон не заполнен.');
      return;
    }
    const res = await api.saveTemplate(filled);
    if (res.saved) tplStatus('ok', `Шаблон сохранён: ${res.path} (листы: ${formatList(res.formats)}).`);
    else if (res.error) tplStatus('error', 'Ошибка: ' + res.error);
  }

  function bindTemplateEditor() {
    $('btn-template').addEventListener('click', openTemplateEditor);
    $('template-form').addEventListener('submit', applyTemplates);
    $('tpl-cancel').addEventListener('click', () => $('dlg-template').close());
    $('tpl-add').addEventListener('click', () => tplAddColumn(true));
    $('tpl-load').addEventListener('click', tplLoad);
    $('tpl-save').addEventListener('click', tplSave);
    $('tpl-clear').addEventListener('click', () => {
      editor.draft[editor.format] = TEMPLATE_ROWS[editor.format].map(() => []);
      tplPad(editor.format);
      tplRenderGrid([0, 0]);
      tplStatus('idle', `Шаблон ${editor.format.toUpperCase()} очищен. Изменение вступит в силу после «Применить».`);
    });
    for (const f of TEMPLATE_FORMATS) $('tpl-tab-' + f).addEventListener('click', () => tplSelect(f));
    $('tpl-tabs').addEventListener('keydown', (e) => {
      const current = TEMPLATE_FORMATS.indexOf(editor.format);
      let next = -1;
      if (e.key === 'ArrowRight') next = (current + 1) % TEMPLATE_FORMATS.length;
      else if (e.key === 'ArrowLeft') next = (current + TEMPLATE_FORMATS.length - 1) % TEMPLATE_FORMATS.length;
      if (next >= 0) {
        e.preventDefault();
        tplSelect(TEMPLATE_FORMATS[next], true);
      }
    });
    const grid = $('tpl-grid');
    grid.addEventListener('input', (e) => {
      const input = e.target;
      if (!input.dataset || input.dataset.r === undefined) return;
      editor.draft[editor.format][Number(input.dataset.r)][Number(input.dataset.c)] = input.value;
      tplUpdateCount();
    });
    grid.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.dataset.add) tplAddColumn(true);
      else if (button.dataset.remove !== undefined) tplRemoveColumn(Number(button.dataset.remove));
    });
    grid.addEventListener('paste', tplPaste);
    grid.addEventListener('keydown', (e) => {
      // Enter в ячейке не применяет шаблон, а переводит на строку ниже (с последней строки — в следующий столбец).
      if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.target.dataset.r === undefined) return;
      e.preventDefault();
      const r = Number(e.target.dataset.r);
      const c = Number(e.target.dataset.c);
      const nrows = TEMPLATE_ROWS[editor.format].length;
      if (r + 1 < nrows) $(tplCellId(r + 1, c)).focus();
      else if (c + 1 < tplColumns(editor.format)) $(tplCellId(0, c + 1)).focus();
      else tplAddColumn(true);
    });
  }

  // ── Подробнее ────────────────────────────────────────────────────────────

  const TABS = ['passport', 'data', 'structure', 'check'];

  function selectTab(name, focus) {
    for (const t of TABS) {
      const tab = $('tab-' + t);
      const selected = t === name;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      $('panel-' + t).hidden = !selected;
      if (selected && focus) tab.focus();
    }
  }

  function table(headers, rows) {
    return el('div', { class: 'table-wrap' }, [
      el('table', null, [
        el('thead', null, el('tr', null, headers.map((h) => el('th', { class: h.num ? 'num' : '', scope: 'col', text: h.text })))),
        el('tbody', null, rows.map((row) => el('tr', null, row.map((cell, i) => {
          const h = headers[i];
          if (cell === '' && h.pre) return el('td', { class: 'empty', text: 'пусто' });
          return el('td', { class: h.num ? 'num' : h.pre ? 'pre' : h.mono ? 'mono' : '', text: cell });
        })))),
      ]),
    ]);
  }

  function openDetails() {
    const r = state.result;
    if (!r) return;
    const pv = r.preview;

    // Паспорт
    const passportNodes = [];
    if (pv.passport.length) {
      passportNodes.push(el('p', { class: 'panel-title', text: `Поля паспорта — ${r.sources.passport.fileName}, лист «${r.sources.passport.sheet}»` }));
      passportNodes.push(
        table(
          [{ text: '№', num: true }, { text: 'Поле паспорта' }, { text: 'Ячейка', mono: true }, { text: 'Значение в книге', pre: true }, { text: 'Назначение в meta.csv' }],
          pv.passport.map((f) => [String(f.n), f.header, f.found ? f.cell : 'нет столбца', f.value, f.target])
        )
      );
      if (pv.meta.length) {
        passportNodes.push(el('p', { class: 'panel-title', text: `Паспорт ${r.files.passport} (предпросмотр)` }));
        passportNodes.push(table([{ text: 'property', mono: true }, { text: 'value', pre: true }], pv.meta.slice(1)));
      }
    } else if (r.mode === 'data') {
      passportNodes.push(el('p', { class: 'note', text: `Паспорт не выбран: meta.csv не формируется. Результат — файлы набора и структуры в форматах, для которых заданы шаблоны${r.formats.length ? ` (${formatList(r.formats)})` : ''}.` }));
    } else {
      passportNodes.push(el('p', { class: 'note note-warning', text: 'Паспорт не прочитан: см. вкладку «Проверка».' }));
    }
    replace($('panel-passport'), passportNodes);

    // Данные
    const dataNodes = [];
    if (pv.headers.length) {
      const shown = pv.rows.length;
      dataNodes.push(
        el('p', {
          class: 'note',
          text: pv.totalRows > shown
            ? `Предпросмотр ограничен: показаны первые ${shown} записей из ${pv.totalRows}. В файл набора попадут все записи.`
            : `Показаны все записи набора: ${pv.totalRows}. Предпросмотр ограничен ${pv.previewLimit} записями.`,
        })
      );
      const fromTemplate = Object.keys(pv.structures || {}).length > 0;
      if (fromTemplate) {
        dataNodes.push(el('p', { class: 'hint', text: `Заголовки столбцов — наименования из шаблона${r.formats.length > 1 ? ' ' + r.formats[0].toUpperCase() : ''}: они записываются в файлы вместо заголовков строки 1 книги.` }));
      }
      dataNodes.push(
        table(
          [{ text: '№', num: true }].concat(pv.headers.map((h) => ({ text: h, pre: true }))),
          pv.rows.map((row, i) => [String(i + 1)].concat(row))
        )
      );
    } else {
      dataNodes.push(el('p', { class: 'note note-warning', text: 'Набор данных не прочитан: см. вкладку «Проверка».' }));
    }
    replace($('panel-data'), dataNodes);

    // Структура: по таблице на каждый формируемый формат — наименования и имена полей из его шаблона.
    const structNodes = [];
    const structures = pv.structures || {};
    const shownFormats = r.formats.filter((f) => structures[f] && structures[f].length);
    if (shownFormats.length) {
      structNodes.push(el('p', { class: 'note', text: 'Наименования, описания и имена полей взяты из шаблона набора данных. Заголовки строки 1 книги в файлы не записываются.' }));
      for (const f of shownFormats) {
        const output = r.outputs.find((o) => o.role === 'structure' && o.format === f);
        structNodes.push(el('p', { class: 'panel-title', text: `${f.toUpperCase()} — файл структуры ${output ? output.name : 'имя не определено'}, полей: ${structures[f].length}` }));
        if (f === 'csv') {
          structNodes.push(
            table(
              [{ text: '№', num: true }, { text: 'Столбец в книге', pre: true }, { text: 'russian description', pre: true }, { text: 'english description', pre: true }, { text: 'Формат', mono: true }],
              structures[f].map((x, i) => [String(x.n), pv.sourceHeaders[i] || '', x.ru, x.en, x.format])
            )
          );
        } else {
          structNodes.push(
            table(
              [{ text: '№', num: true }, { text: f === 'xml' ? 'name' : 'Имя', mono: true }, { text: 'Столбец в книге', pre: true }, { text: f === 'xml' ? 'documentation ru' : 'title', pre: true }, { text: f === 'xml' ? 'documentation en' : 'description', pre: true }, { text: 'Формат', mono: true }],
              structures[f].map((x, i) => [String(x.n), x.id, pv.sourceHeaders[i] || '', x.ru, x.en, x.format])
            )
          );
        }
      }
    } else {
      structNodes.push(el('p', { class: 'note note-warning', text: 'Структура не определена: набор данных не прочитан или не соответствует шаблону. См. вкладку «Проверка».' }));
    }
    replace($('panel-structure'), structNodes);

    // Проверка
    const c = r.counts;
    const checkNodes = [
      el('p', {
        class: 'note' + (r.ok ? '' : ' note-warning'),
        text: `${r.ok ? 'Ошибок нет.' : r.mode === 'data' ? 'Ошибка: файлы не могут быть сформированы.' : 'Ошибка: комплект не может быть сформирован.'} ${r.mode === 'data' ? `Режим: ${r.modeTitle}; форматы: ${r.formats.length ? formatList(r.formats) : 'не определены'}` : `Сценарий: ${r.scenarioTitle}; формат: ${r.format.toUpperCase()}`}; записей: ${c.records === null ? '—' : c.records}; полей: ${c.fields === null ? '—' : c.fields}; ошибок: ${c.errors}; предупреждений: ${c.warnings}.`,
      }),
    ];
    if (r.labels && (r.labels.D || r.labels.S)) {
      const sourceText = (which) => {
        const source = r.labelSources ? r.labelSources[which] : null;
        if (source === 'manual') return ' (задана в параметрах)';
        if (source === 'passport') return ' (из имени файла в ссылке на открытые данные)';
        if (source === 'data') return ' (совпадает с меткой D)';
        if (source === 'clock') return r.clock && r.clock.source === 'ntp' ? ` (текущее время, сервер ${r.clock.server})` : ' (текущее время, системные часы компьютера)';
        return '';
      };
      checkNodes.push(
        el('p', { class: 'hint', text: `Метки версий: D = ${r.labels.D || 'не определена'}${sourceText('D')}; S = ${r.labels.S || 'не определена'}${sourceText('S')}.` })
      );
    }
    for (const note of r.notes || []) checkNodes.push(el('p', { class: 'hint', text: note }));
    if (r.registry && r.registry.identifier) {
      checkNodes.push(el('p', { class: 'panel-title', text: 'Запись для реестра наборов поставщика' }));
      checkNodes.push(
        table(
          [{ text: 'property (идентификатор)', mono: true }, { text: 'title (название)' }, { text: 'value (URL паспорта)', pre: true }, { text: 'format', mono: true }],
          [[r.registry.identifier, r.registry.title, r.registry.url || 'не определён', r.registry.format]]
        )
      );
    }
    checkNodes.push(el('p', { class: 'panel-title', text: `Диагностика (${r.diagnostics.length})` }));
    checkNodes.push(r.diagnostics.length ? diagnosticsList(r.diagnostics) : el('p', { class: 'hint', text: 'Замечаний нет.' }));
    replace($('panel-check'), checkNodes);

    selectTab(!r.ok ? 'check' : r.mode === 'data' ? 'data' : 'passport');
    $('dlg-details').showModal();
  }

  // ── Привязка событий ─────────────────────────────────────────────────────

  function bind() {
    $('btn-passport').addEventListener('click', () => chooseBook('passport'));
    $('btn-passport-clear').addEventListener('click', clearPassport);
    $('btn-dataset').addEventListener('click', () => chooseBook('dataset'));
    for (const kind of ['passport', 'dataset']) {
      $(kind + '-sheet').addEventListener('change', (e) => {
        state[kind].sheet = e.target.value;
        if (kind === 'passport') state.dataUrlMode = null;
        invalidate();
      });
    }
    $('format').addEventListener('change', (e) => {
      state.format = e.target.value;
      api.saveSettings({ format: state.format });
      invalidate();
    });
    $('out-dir').addEventListener('input', (e) => {
      state.outDir = e.target.value;
      if (state.phase === 'exported') state.phase = 'ready', (state.exported = null);
      state.message = null;
      render();
    });
    $('btn-out').addEventListener('click', async () => {
      const dir = await api.chooseFolder(state.outDir);
      if (!dir) return;
      state.outDir = dir;
      if (state.phase === 'exported') {
        state.phase = 'ready';
        state.exported = null;
      }
      state.message = null;
      render();
    });
    bindTemplateEditor();
    $('btn-params').addEventListener('click', openParams);
    $('params-form').addEventListener('submit', applyParams);
    $('params-cancel').addEventListener('click', () => $('dlg-params').close());
    for (const radio of document.querySelectorAll('input[name="scenario"]')) radio.addEventListener('change', syncParamsVisibility);
    $('p-prev-structure-btn').addEventListener('click', async () => {
      const file = await api.chooseStructureFile();
      if (file) $('p-prev-structure').value = file;
    });

    $('btn-check').addEventListener('click', doCheck);
    $('btn-export').addEventListener('click', () => doExport());
    $('btn-cancel').addEventListener('click', doCancel);

    $('btn-details').addEventListener('click', openDetails);
    $('details-close').addEventListener('click', () => $('dlg-details').close());
    for (const t of TABS) $('tab-' + t).addEventListener('click', () => selectTab(t));
    document.querySelector('#dlg-details .tabs').addEventListener('keydown', (e) => {
      const current = TABS.findIndex((t) => $('tab-' + t).getAttribute('aria-selected') === 'true');
      let next = -1;
      if (e.key === 'ArrowRight') next = (current + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') next = (current + TABS.length - 1) % TABS.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = TABS.length - 1;
      if (next >= 0) {
        e.preventDefault();
        selectTab(TABS[next], true);
      }
    });

    $('btn-save-report').addEventListener('click', async () => {
      if (!state.reportText) return;
      const res = await api.saveReport(state.reportText);
      if (res.saved) toast(`Отчёт сохранён: ${res.path}`);
      else if (res.error) toast('Ошибка: ' + res.error);
    });
    $('btn-open-folder').addEventListener('click', async () => {
      if (!state.exported) return;
      const res = await api.openFolder(state.exported.dir);
      if (!res.ok) toast('Ошибка: не удалось открыть папку');
    });

    api.onStage((p) => {
      state.stage = p.text;
      $('progress-text').textContent = p.text;
    });
    api.onCommit(() => {
      state.committing = true;
      $('btn-cancel').hidden = true;
    });
  }

  async function init() {
    bind();
    try {
      const saved = await api.getSettings();
      state.format = saved.format;
      state.params.scenario = saved.scenario;
      state.params.textColumns = saved.textColumns;
      state.params.standardUrl = saved.standardUrl;
      state.templates = trimTemplates(saved.templates);
      const info = await api.appInfo();
      document.title = `${info.title} ${info.version}`;
    } catch (e) {
      /* настройки недоступны — используются значения по умолчанию */
    }
    render();
  }

  init();
})();
