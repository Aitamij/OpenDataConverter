#!/usr/bin/env python3
"""Генерация тестовых книг конвертера.

Создаёт книги XLSX средствами openpyxl и преобразует их в XLS и ODS через
LibreOffice (soffice --headless), чтобы тесты работали с файлами, записанными
настоящим табличным редактором.

Запуск:  python3 tools/make_fixtures.py
Требуется: python3, openpyxl, LibreOffice Calc (soffice в PATH).
Готовые книги хранятся в test/fixtures и для запуска тестов генерация не нужна.

Контрольные книги samples/Паспорт.* и samples/Таблица.* воссозданы по описанию
образцов в техническом задании (раздел 10, проверки 2 и 3): 5 записей × 12 полей,
код КЛАДР в столбце G, равные даты в N2 и L2, некорректный путь в P2 и ссылка
на каталог в Q2.
"""
import datetime as dt
import os
import shutil
import subprocess
import sys
import tempfile

from openpyxl import Workbook
from openpyxl.styles import Font

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "test", "fixtures")
SAMPLES = os.path.join(FIX, "samples")
CASES = os.path.join(FIX, "cases")

PASSPORT_HEADERS = [
    "Идентификационный номер",
    "Наименование набора ОД",
    "Описание набора ОД",
    "Владелец набора ОД",
    "Ответственное лицо",
    "Телефон ответственного лица",
    "Адрес электронной почты ответственного лица",
    "Гиперссылка (URL) на открытые данные",
    "Формат набора ОД",
    "Описание структуры набора ОД",
    "Дата первой публикации набора ОД",
    "Дата последнего внесения изменений",
    "Содержание последнего изменения",
    "Дата актуальности набора ОД",
    "Ключевые слова, соответствующие содержанию набора данных",
    "Гиперссылки (URL) на версии ОД",
    "Гиперссылки (URL) на версии структуры набора",
    "Версия методических рекомендаций",
]

BASE = "https://example.ru/opendata/7701234567-szn/"

PASSPORT_VALUES = [
    "7701234567-szn",
    "Сведения о центрах занятости населения",
    "Перечень центров занятости населения с адресами, контактными данными и режимом работы.",
    "Департамент труда и занятости населения",
    "Иванов Иван Иванович",
    "+7 (495) 123-45-67 доб. 101",
    "ivanov@example.ru",
    BASE + "data-20240315T0000-structure-20230110T0000.csv",
    "CSV",
    "Сведения о центре занятости: наименование, адрес, контакты, режим работы и код КЛАДР",
    dt.date(2023, 1, 10),
    dt.date(2024, 3, 15),
    "Актуализированы контактные данные центров занятости",
    dt.date(2024, 3, 15),  # равна дате последнего изменения — ошибка образца
    "занятость, центр занятости, труд, вакансии",
    BASE + "data-20240315T0000-structure-20230110T0000.csv/data-20230110T0000-structure-20230110T0000.csv",
    BASE,
    "4.0",
]

DATASET_HEADERS = [
    ("Наименование центра занятости", "Name of the employment center"),
    ("Адрес", "Address"),
    ("Телефон", "Phone number"),
    ("Факс", "Fax number"),
    ("Электронная почта", "E-mail address"),
    ("Режим работы", "Working hours"),
    ("Код КЛАДР", "KLADR code of the locality"),
    ("Руководитель", "Head of the center"),
    ("Дата открытия", "Opening date"),
    ("Количество сотрудников", "Number of employees"),
    ("Площадь, кв. м", "Floor area, square meters"),
    ("Примечание", "Note"),
]

# T(...) — значение хранится текстом.
DATASET_ROWS = [
    ["ГКУ «Центр занятости населения города Майкопа»", "385000, г. Майкоп, ул. Пролетарская, д. 2", "+7 (8772) 52-33-01",
     None, "maykop@example.ru", "Пн–Чт: 9:00–18:00\nПт: 9:00–17:00", "0100000100000", "Петрова Анна Сергеевна",
     dt.date(2005, 4, 1), 42, 512.5, "Приём граждан по предварительной записи"],
    ["ГКУ \"Центр занятости «Северный»\"", "163000, г. Архангельск, пр. Троицкий, д. 49, оф. 3", "+7 (8182) 20-11-22",
     "-", "sever@example.ru", "Пн–Пт: 8:30–17:30", "2900000100000", "Сидоров Пётр Ильич",
     dt.date(2010, 9, 15), 18, 240, "Здание \"А\", вход со двора, 2-й этаж"],
    ["Центр занятости населения Центрального округа", "101000, г. Москва, ул. Мясницкая, д. 1", "+7 (495) 000-11-22",
     "+7 (495) 000-11-23", "center@example.ru", "Пн–Пт: 9:00–18:00\nСб: 10:00–14:00\nВс: выходной", "7700000000000",
     "Кузнецова Ольга Викторовна", dt.date(1998, 12, 1), 120, 1830.75, None],
    ["Отдел занятости населения по г. Казани", "420000, г. Казань, ул. Баумана, д. 10", "8 (843) 200-30-40",
     None, "kazan@example.ru", "Пн–Пт: 8:00–17:00", "1600000100000", "Хабибуллин Марат Ринатович",
     dt.date(2015, 6, 30), 35, 410.2, "Работает «горячая линия», тел. 122"],
    ["ЦЗН г. Горно-Алтайска", "649000, г. Горно-Алтайск, пр. Коммунистический, д. 5", "+7 (38822) 2-45-67",
     "+7 (38822) 2-45-68", "altai@example.ru", "Пн–Пт: 8:00–17:00", "0400000100000", "Тадыкина Айана Эркиновна",
     dt.date(2001, 2, 14), 12, 96, "Перерыв: 13:00–14:00; выдача справок — окно № 3"],
]

EXTRA_ROWS = [
    ["ЦЗН г. Воронежа", "394000, г. Воронеж, ул. Кирова, д. 6", "+7 (473) 255-00-01", None, "vrn@example.ru",
     "Пн–Пт: 9:00–18:00", "3600000100000", "Белов Игорь Олегович", dt.date(2003, 3, 3), 51, 620, None],
    ["ЦЗН г. Тулы", "300000, г. Тула, пр. Ленина, д. 40", "+7 (4872) 30-00-02", None, "tula@example.ru",
     "Пн–Пт: 9:00–18:00", "7100000100000", "Орлова Мария Павловна", dt.date(2004, 4, 4), 33, 380.4, None],
    ["ЦЗН г. Твери", "170000, г. Тверь, ул. Советская, д. 11", "+7 (4822) 40-00-03", "-", "tver@example.ru",
     "Пн–Пт: 9:00–18:00", "6900000100000", "Зайцев Олег Николаевич", dt.date(2006, 6, 6), 27, 305, None],
    ["ЦЗН г. Рязани", "390000, г. Рязань, ул. Почтовая, д. 50", "+7 (4912) 50-00-04", None, "rzn@example.ru",
     "Пн–Пт: 9:00–18:00", "6200000100000", "Громова Елена Юрьевна", dt.date(2007, 7, 7), 29, 333.3, None],
    ["ЦЗН г. Калуги", "248000, г. Калуга, ул. Кирова, д. 21", "+7 (4842) 60-00-05", None, "klg@example.ru",
     "Пн–Пт: 9:00–18:00", "4000000100000", "Волков Денис Андреевич", dt.date(2008, 8, 8), 24, 280, "Есть парковка"],
]


def put(ws, row, col, value, text=False):
    cell = ws.cell(row=row, column=col)
    if value is None:
        return cell
    cell.value = value
    if isinstance(value, dt.datetime):
        cell.number_format = "DD.MM.YYYY HH:MM:SS"
    elif isinstance(value, dt.date):
        cell.number_format = "DD.MM.YYYY"
    elif isinstance(value, dt.time):
        cell.number_format = "HH:MM:SS"
    elif isinstance(value, str):
        cell.number_format = "@"
    return cell


def passport_book(values=None, headers=None):
    wb = Workbook()
    ws = wb.active
    ws.title = "Паспорт"
    headers = headers or PASSPORT_HEADERS
    values = values or PASSPORT_VALUES
    for i, h in enumerate(headers, start=1):
        c = put(ws, 1, i, h)
        c.font = Font(bold=True)
        ws.column_dimensions[c.column_letter].width = 28
    for i, v in enumerate(values, start=1):
        put(ws, 2, i, v)
    return wb


def dataset_book(rows=None, headers=None):
    wb = Workbook()
    ws = wb.active
    ws.title = "Таблица"
    headers = headers or DATASET_HEADERS
    rows = DATASET_ROWS if rows is None else rows
    for i, (ru, _) in enumerate(headers, start=1):
        c = put(ws, 1, i, ru)
        c.font = Font(bold=True)
        ws.column_dimensions[c.column_letter].width = 24
    for r, row in enumerate(rows, start=2):
        for i, v in enumerate(row, start=1):
            put(ws, r, i, v)
    return wb


def template_book(headers):
    wb = Workbook()
    wb.remove(wb.active)
    for fmt in ('CSV', 'JSON', 'XML'):
        ws = wb.create_sheet(fmt)
        title_row = 1 if fmt == 'CSV' else 2
        for i, (ru, en) in enumerate(headers, start=1):
            put(ws, title_row, i, ru)
            put(ws, title_row + 1, i, en)
    return wb


def save(wb, folder, name):
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, name + ".xlsx")
    wb.save(path)
    return path


def convert_all(folder):
    """XLSX → XLS и ODS средствами LibreOffice."""
    xlsx = sorted(f for f in os.listdir(folder) if f.endswith(".xlsx"))
    profile = tempfile.mkdtemp(prefix="lo-profile-")
    try:
        for fmt in ("xls", "ods"):
            cmd = ["soffice", "--headless", "--norestore", "-env:UserInstallation=file://" + profile,
                   "--convert-to", fmt, "--outdir", folder] + [os.path.join(folder, f) for f in xlsx]
            subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=600)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def build_samples():
    save(passport_book(), SAMPLES, "Паспорт")
    save(dataset_book(), SAMPLES, "Таблица")
    save(template_book(DATASET_HEADERS), SAMPLES, "Шаблоны")
    # Копия паспорта для ручной загрузки (проверка 3): исправлена N2, очищены H2, P2 и Q2.
    values = list(PASSPORT_VALUES)
    values[13] = dt.date(2024, 12, 31)
    values[7] = values[15] = values[16] = None
    save(passport_book(values), SAMPLES, "Паспорт-ручной")
    # Контрольный набор из 10 записей для сценария HTML-парсера (проверка 6).
    save(dataset_book(DATASET_ROWS + EXTRA_ROWS), SAMPLES, "Таблица-10")
    save(parser_passport_book(), SAMPLES, "Паспорт-парсер")


def parser_passport_book():
    """Паспорт для сценария HTML-парсера (проверка 6): согласованные даты, URL и имена файлов."""
    values = list(PASSPORT_VALUES)
    values[13] = dt.date(2024, 12, 31)
    values[7] = BASE + "data-20240315T0000-structure-20230110T0000.csv"
    values[15] = BASE + "data-20240315T0000-structure-20230110T0000.csv"
    values[16] = BASE + "structure-20230110T0000.csv"
    return passport_book(values)


def build_cases():
    # Несколько подходящих листов и скрытый лист.
    wb = dataset_book()
    ws2 = wb.create_sheet("Архив")
    for i, (ru, _) in enumerate(DATASET_HEADERS[:3], start=1):
        put(ws2, 1, i, ru)
    put(ws2, 2, 1, "Архивная запись")
    put(ws2, 3, 1, "Архивная запись 2")
    ws3 = wb.create_sheet("Служебный")
    put(ws3, 1, 1, "скрытые данные")
    ws3.sheet_state = "hidden"
    save(wb, CASES, "two_sheets")

    # Один лист с данными, второй пустой, третий скрытый — лист выбирается автоматически.
    wb = dataset_book()
    wb.create_sheet("Лист2")
    ws3 = wb.create_sheet("Скрытый")
    put(ws3, 1, 1, "x")
    ws3.sheet_state = "hidden"
    save(wb, CASES, "one_data_sheet")

    # Повтор заголовка (с отличием в регистре и пробелах).
    headers = list(DATASET_HEADERS)
    headers[3] = ("  телефон ", "Second phone")
    save(dataset_book(headers=headers), CASES, "dup_header")

    # Объединение ячеек в записях.
    wb = dataset_book()
    wb.active.merge_cells("B3:C3")
    save(wb, CASES, "merged")

    # Формула.
    wb = dataset_book()
    wb.active["J4"] = "=J2+J3"
    save(wb, CASES, "formula")

    # Числовой КЛАДР.
    wb = dataset_book()
    wb.active["G3"].value = 2900000100000
    wb.active["G3"].number_format = "0"
    save(wb, CASES, "numeric_kladr")

    # Скрытая строка и скрытый столбец с данными.
    wb = dataset_book()
    wb.active.row_dimensions[4].hidden = True
    save(wb, CASES, "hidden_row")
    wb = dataset_book()
    wb.active.column_dimensions["D"].hidden = True
    save(wb, CASES, "hidden_col")

    # Значение за пределами шапки и пустая строка внутри записей.
    wb = dataset_book()
    put(wb.active, 3, 14, "лишнее значение")
    save(wb, CASES, "beyond_header")
    rows = DATASET_ROWS[:2] + [[None] * 12] + DATASET_ROWS[2:]
    save(dataset_book(rows), CASES, "empty_row_inside")

    # Паспорт: текст ячейки и цель гиперссылки расходятся.
    wb = passport_book()
    wb.active["H2"].hyperlink = BASE + "data-20240101T0000-structure-20230110T0000.csv"
    save(wb, CASES, "passport_link_mismatch")

    # Паспорт: ссылка с текстом-подписью, цель — корректный URL.
    values = list(PASSPORT_VALUES)
    values[7] = "Скачать набор"
    wb = passport_book(values)
    wb.active["H2"].hyperlink = BASE + "data-20240315T0000-structure-20230110T0000.csv"
    save(wb, CASES, "passport_link_caption")

    # Типы значений: числа, даты, время, логические, пробелы, табуляция, кавычки.
    typed_headers = [
        ("Текст", "Text"), ("Целое", "Integer"), ("Дробное", "Decimal"), ("Логическое", "Boolean"),
        ("Дата", "Date"), ("Дата и время", "Date and time"), ("Время", "Time"), ("Код", "Code"),
    ]
    typed_rows = [
        ["  пробелы по краям  ", 0, 0.1, True, dt.date(2024, 2, 29), dt.datetime(2024, 2, 29, 13, 45, 10), dt.time(8, 5, 0), "007"],
        ["внутри  два пробела", -15, 1234567.891, False, dt.date(1999, 12, 31), dt.datetime(2001, 1, 1, 0, 0, 1), dt.time(23, 59, 59), "00"],
        ["кавычки \"двойные\" и 'одинарные'", 1000000, 0.000125, True, dt.date(1900, 3, 1), dt.datetime(2023, 10, 5, 9, 0, 0), dt.time(0, 0, 1), "A-01"],
        ["запятая, точка с запятой; перенос\nвторая строка", 42, -0.5, None, dt.date(2030, 1, 1), None, None, "-"],
        ["Ёжик & <тег> — «ёлочки»", 99999999999, 3.14159265358979, False, dt.date(2024, 12, 31), dt.datetime(2024, 12, 31, 23, 59, 59), dt.time(12, 0, 0), "1.50"],
    ]
    save(dataset_book(typed_rows, typed_headers), CASES, "typed_values")
    save(template_book(typed_headers), CASES, "typed_templates")


def build_protected():
    """Книги, защищённые паролем, во всех трёх форматах (через UNO-интерфейс LibreOffice)."""
    import time
    import uno
    from com.sun.star.beans import PropertyValue

    def prop(name, value):
        p = PropertyValue()
        p.Name = name
        p.Value = value
        return p

    profile = tempfile.mkdtemp(prefix="lo-profile-")
    port = 2139
    proc = subprocess.Popen(
        ["soffice", "--headless", "--norestore", "-env:UserInstallation=file://" + profile,
         "--accept=socket,host=127.0.0.1,port=%d;urp;" % port],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
        ctx = None
        for _ in range(60):
            try:
                ctx = resolver.resolve("uno:socket,host=127.0.0.1,port=%d;urp;StarOffice.ComponentContext" % port)
                break
            except Exception:
                time.sleep(0.5)
        if ctx is None:
            raise RuntimeError("LibreOffice не ответил по UNO")
        desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
        src = os.path.join(SAMPLES, "Таблица.xlsx")
        doc = desktop.loadComponentFromURL(uno.systemPathToFileUrl(src), "_blank", 0, (prop("Hidden", True),))
        filters = {"xlsx": "Calc MS Excel 2007 XML", "xls": "MS Excel 97", "ods": "calc8"}
        for ext, flt in filters.items():
            out = os.path.join(CASES, "password." + ext)
            doc.storeToURL(uno.systemPathToFileUrl(out), (prop("FilterName", flt), prop("Password", "secret")))
        doc.close(True)
        try:
            desktop.terminate()
        except Exception:
            pass
    finally:
        try:
            proc.wait(timeout=20)
        except Exception:
            proc.kill()
        shutil.rmtree(profile, ignore_errors=True)


def build_broken():
    """Повреждённая книга, пустой файл и несоответствие расширения содержимому."""
    src = os.path.join(SAMPLES, "Таблица.xlsx")
    data = open(src, "rb").read()
    with open(os.path.join(CASES, "corrupt.xlsx"), "wb") as f:
        f.write(data[: len(data) // 2])
    with open(os.path.join(CASES, "empty.xlsx"), "wb") as f:
        pass
    shutil.copyfile(src, os.path.join(CASES, "xlsx_named.xls"))
    shutil.copyfile(os.path.join(SAMPLES, "Таблица.ods"), os.path.join(CASES, "ods_named.xlsx"))
    shutil.copyfile(os.path.join(SAMPLES, "Таблица.xls"), os.path.join(CASES, "xls_named.ods"))
    with open(os.path.join(CASES, "text_named.xls"), "w", encoding="utf-8") as f:
        f.write("Наименование;Адрес\nЦЗН;г. Москва\n")


def main():
    if shutil.which("soffice") is None:
        sys.exit("Не найден LibreOffice (soffice): преобразование в XLS и ODS невозможно.")
    for folder in (SAMPLES, CASES):
        shutil.rmtree(folder, ignore_errors=True)
    build_samples()
    build_cases()
    convert_all(SAMPLES)
    convert_all(CASES)
    build_protected()
    build_broken()
    for folder in (SAMPLES, CASES):
        print(folder + ":", len(os.listdir(folder)), "файлов")


if __name__ == "__main__":
    main()
