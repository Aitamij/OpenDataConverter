# Проверки OpenDataConverter 1.4.0

Приёмочные и модульные проверки запускаются командой `npm test`. Книги набора в `test/fixtures` имеют одну строку заголовков. Книги `samples/Шаблоны` содержат три шаблона для контрольных наборов. Проверяются выбор выходных форматов, предупреждения W610 и W611, валидация полей, чтение и запись шаблонов. Сквозная проверка использует редактор и повторный импорт сохранённой книги. Режим без паспорта проверяется на ODS, XLS и XLSX, включая состав файлов, отчёт, ошибки XML, текстовые столбцы, повторный экспорт, изменение книги и CLI. Для поставок предусмотрены сквозная проверка окна и сравнение файлов экспорта в обоих режимах. Результаты прогона и контрольные суммы приведены в [протоколе испытаний](../docs/TEST_PROTOCOL.md).

## Повторить проверки

Из корня исходников:

```sh
npm ci
npm test
npm run test:gui
```

Готовая сборка для Linux из tar.gz:

```sh
node test-gui/run.js --headless --exe /путь/к/OpenDataConverter
node test-gui/run.js --headless --scale 1.5 --exe /путь/к/OpenDataConverter
ELECTRON_RUN_AS_NODE=1 /путь/к/OpenDataConverter test-build/run-core.js /tmp/odc-tar
```

AppImage и сверка:

```sh
APPIMAGE_EXTRACT_AND_RUN=1 node test-gui/run.js --headless --exe /путь/к/OpenDataConverter-1.4.0-linux-x86_64.AppImage
APPIMAGE_EXTRACT_AND_RUN=1 ELECTRON_RUN_AS_NODE=1 /путь/к/OpenDataConverter-1.4.0-linux-x86_64.AppImage test-build/run-core.js /tmp/odc-appimage
node test-build/compare.js /tmp/odc-tar /tmp/odc-appimage
```

В графическом сеансе Linux флаг `--headless` можно опустить.
