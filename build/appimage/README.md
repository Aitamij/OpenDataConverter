# Среда выполнения AppImage

`runtime-x86_64` — статически собранная среда выполнения AppImage (type 2) из проекта
[AppImage/type2-runtime](https://github.com/AppImage/type2-runtime), лицензия MIT.

| Параметр | Значение |
| --- | --- |
| Источник | https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 |
| Коммит   | `fedfad5` |
| SHA-256  | `617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46` |

Файл хранится в репозитории, потому что выпуск `continuous` в исходном проекте перезаписывается,
а сборка конвертера должна быть воспроизводимой. Скрипт сборки сверяет SHA-256 файла с указанным
в `build/config.json`. AppImage формируется как «среда выполнения + образ SquashFS» — так же,
как это делает `appimagetool`.
