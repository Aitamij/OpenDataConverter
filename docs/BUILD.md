# Воспроизводимая сборка

Все три поставки собираются одной командой на Linux x86-64. Сборка для Windows не требует Windows и Wine: значок и сведения о версии записываются в исполняемый файл средствами Node.js.

## Что нужно на машине сборки

| Компонент | Версия | Зачем |
| --- | --- | --- |
| Linux x86-64 | проверено на Ubuntu 24.04 | Машина сборки |
| Node.js и npm | Node.js 20 или новее, проверено на 22 | Сценарий сборки и тесты |
| gcc и статическая libc | проверено на gcc 13.3 | Запускающий файл `OpenDataConverter` для Linux |
| `unzip`, `tar`, `gzip` | — | Распаковка Electron, архив tar.gz |
| `mksquashfs` (пакет `squashfs-tools`) с zstd | проверено на 4.6.1 | Образ AppImage |
| Доступ к `registry.npmjs.org` и `github.com` | — | Зависимости и дистрибутивы Electron |

В Debian и Ubuntu: `sudo apt-get install -y build-essential unzip squashfs-tools`.

## Команды

```bash
git clone <адрес репозитория> opendata-converter
cd opendata-converter
npm ci                 # зависимости строго по package-lock.json
npm test               # автоматические проверки ядра
npm run build          # все три поставки
```

Результат в каталоге `dist`:

```
OpenDataConverter-<версия>-windows-x64.zip
OpenDataConverter-<версия>-linux-x86_64.tar.gz
OpenDataConverter-<версия>-linux-x86_64.AppImage
SHA256SUMS.txt
```

Отдельные цели: `npm run build:win`, `npm run build:linux`. Пересчитать контрольные суммы готовых файлов: `npm run checksums`.

## Что делает сборка

1. **Каталог приложения** `resources/app` — общий для всех поставок: `src`, зависимости времени выполнения из `package-lock.json`, инструкция пользователя в HTML, лицензии.
2. **Electron** нужной версии (`build/config.json`, `electronVersion`) загружается с GitHub для `win32-x64` и `linux-x64`. Архивы сверяются с контрольными суммами SHA-256 из пакета `electron`, зафиксированного в `package-lock.json`, и кешируются в `build/cache`.
3. **Windows.** `electron.exe` переименовывается в `OpenDataConverter.exe`, в него записываются значок и сведения о версии. Папка упаковывается в ZIP.
4. **Linux, папка с файлами.** Исполняемый файл Electron получает имя `OpenDataConverter-bin`. Рядом собирается статический ELF `OpenDataConverter` (`build/linux/launcher.c`): он находит приложение относительно собственного расположения и добавляет ключ `--no-sandbox` только там, где «песочница» Chromium недоступна.
5. **AppImage.** Формируется AppDir с исполняемым `AppRun`, записью `.desktop` и значком; образ SquashFS присоединяется к среде выполнения `build/appimage/runtime-x86_64`. Абсолютных путей в образе нет.
6. **Контрольные суммы** записываются в `dist/SHA256SUMS.txt`.

## Воспроизводимость

Повторная сборка из тех же исходников даёт файлы с теми же SHA-256. Для этого:

- версии зависимостей зафиксированы в `package-lock.json`, версия Electron — в `build/config.json`;
- время изменения всех файлов в архивах равно `sourceDateEpoch` из `build/config.json`, права приведены к 755 и 644, владелец — 0:0;
- порядок файлов в архивах — по имени; gzip вызывается с ключом `-n`;
- среда выполнения AppImage хранится в репозитории и сверяется с `appimageRuntimeSha256`.

Запускающий файл для Linux компилируется локально, поэтому побайтное совпадение `tar.gz` и `AppImage` гарантируется при одной и той же версии gcc и libc. Архив для Windows от компилятора не зависит.

Проверка:

```bash
npm run build && cp dist/SHA256SUMS.txt /tmp/first.txt
npm run build && diff /tmp/first.txt dist/SHA256SUMS.txt && echo "сборка воспроизводима"
```

## Проверка собранных поставок

```bash
# Сквозная проверка окна собранного приложения (Linux)
tar -xzf dist/OpenDataConverter-*-linux-x86_64.tar.gz -C /tmp
xvfb-run -a node test-gui/run.js --exe /tmp/OpenDataConverter-*-linux-x86_64/OpenDataConverter

# Побайтная сверка результатов сборок: скрипт выполняется средой выполнения каждой поставки
ELECTRON_RUN_AS_NODE=1 /tmp/OpenDataConverter-*-linux-x86_64/OpenDataConverter test-build/run-core.js /tmp/check/tar
ELECTRON_RUN_AS_NODE=1 dist/OpenDataConverter-*.AppImage test-build/run-core.js /tmp/check/appimage
node test-build/compare.js /tmp/check/tar /tmp/check/appimage
```

В Windows (командная строка, из каталога репозитория):

```bat
set ELECTRON_RUN_AS_NODE=1
"C:\путь\OpenDataConverter.exe" test-build\run-core.js C:\check\windows
set ELECTRON_RUN_AS_NODE=
```

Затем каталог `C:\check\windows` сравнивается с каталогами Linux командой `node test-build/compare.js`.

## Выпуск релиза

1. Обновить версию в `package.json` (`npm version <версия> --no-git-tag-version`) и раздел в `CHANGELOG.md`.
2. `npm ci && npm test && npm run build`.
3. Выполнить проверки из раздела выше и испытания на целевых системах по `docs/TEST_PROTOCOL.md`; заполнить протокол.
4. Опубликовать три файла поставок и `SHA256SUMS.txt`. В описании выпуска указать версию, архитектуру, проверенные версии ОС и графические окружения.

Сборку и публикацию выполняет также GitHub Actions (`.github/workflows/build.yml`): при отправке тега `v<версия>` создаётся черновик выпуска с поставками и контрольными суммами.

## Обновление компонентов

| Что | Как |
| --- | --- |
| Electron | `npm install --save-dev --save-exact electron@<версия>`, затем то же значение в `build/config.json` (`electronVersion`) |
| Библиотеки ядра | `npm install --save-exact <пакет>@<версия>`, затем `npm test` |
| Среда выполнения AppImage | заменить `build/appimage/runtime-x86_64`, обновить `appimageRuntimeSha256` и `build/appimage/README.md` |
| Контрольные книги | `npm run fixtures` (нужны Python 3, openpyxl и LibreOffice) |
| Значки | `node tools/make_icons.js` из `build/icon/icon.svg` |
| Справочник диагностик | `npm run docs:diagnostics` |

### SheetJS

Проект SheetJS распространяет актуальные версии только со своего сайта, а в реестре npm под именем `xlsx` осталась устаревшая версия 0.18.5 с известными уязвимостями. Поэтому библиотека подключена как `npm:@e965/xlsx@0.20.3` — сторонняя публикация пакета SheetJS CE 0.20.3 в npm (проект `e965/sheetjs-npm-publisher`). Целостность пакета фиксирует поле `integrity` в `package-lock.json`.

Если машина сборки имеет доступ к `cdn.sheetjs.com`, зависимость можно заменить официальным архивом:

```bash
npm install --save-exact xlsx@https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
npm test
```
