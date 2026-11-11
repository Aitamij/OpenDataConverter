Конвертер открытых данных {VERSION} — Linux x86-64, папка с файлами

Запуск
  1. Распакуйте архив с сохранением прав:
       tar -xzf OpenDataConverter-{VERSION}-linux-x86_64.tar.gz
  2. Запустите файл OpenDataConverter из распакованной папки
     (двойным щелчком в файловом менеджере или из терминала).

Этот вариант работает без FUSE. Установка, права администратора, офисный пакет
и язык программирования не требуются. Приложение работает без подключения к сети.

Системные зависимости (обычно уже есть в графической среде):
  glibc 2.25 или новее, GTK 3, NSS, ALSA (libasound), libgbm, libdrm, libcups,
  at-spi2, библиотеки X11 (libX11, libxcb, libXcomposite, libXdamage, libXext,
  libXfixes, libXrandr, libxkbcommon), шрифт с поддержкой кириллицы.

Песочница Chromium включается автоматически, если в системе доступны
непривилегированные пространства имён пользователя. Если они отключены,
приложение запускается с ключом --no-sandbox. Чтобы использовать песочницу
в такой системе, администратор может выполнить:
       chown root:root chrome-sandbox && chmod 4755 chrome-sandbox

Если окно не появляется в сеансе Wayland, запустите:
       ./OpenDataConverter --ozone-platform=x11

Инструкция пользователя: USER_GUIDE.html (в приложении — «Справка» или F1).
Контрольные книги для пробного запуска: папка samples.
Настройки окна и формата хранятся в ~/.config/OpenDataConverter.
Сведения о сторонних компонентах: THIRD-PARTY-NOTICES.txt, LICENSE,
LICENSES.chromium.html.
