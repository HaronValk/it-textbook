# Python для администратора: работа с API, SSH (paramiko), парсинг логов, отчёты, Telegram-уведомления

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, понедельник, 09:12.

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02
> **Что написала:** «Каждое утро мне нужно вручную проверять, что все серверы живы и что на FS01 хватает места. Я захожу на каждый по очереди, смотрю, пишу в блокнот. Уходит минут 40. Можно это как-то автоматизировать, чтобы мне приходила сводка в Telegram?»
> **Срочность:** средняя

Это классическая задача L2: не «починить», а «убрать ручную рутину». У вас уже есть Bash (L2 №83) и PowerShell (L2 №81, №82) — но Bash неудобен, когда нужно одновременно ходить по SSH на Linux, дёргать REST API и разбирать JSON. Python — универсальный «клей»: одна и та же программа работает и на UBU01, и на Windows-хосте, и в будущем контейнере.

После этой главы вы сможете: подключиться по SSH из Python и выполнить команду на UBU01; разобрать лог `/var/log/auth.log` регуляркой и посчитать неудачные входы; дёрнуть REST API (на стенде — публичный тестовый API, потому что Zabbix API появится только в L2 №89); собрать отчёт в CSV; отправить уведомление в Telegram через Bot API. Всё это — на тех машинах, что уже есть.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Python-скрипт администратора — это три слоя: **источник данных** (SSH, файл, HTTP API), **обработка** (парсинг, агрегация) и **вывод** (файл, консоль, Telegram). Каждый слой — отдельная библиотека, и это хорошо: сломался Telegram — отчёт всё равно записался в файл.

```text
   ┌──────────────┐   SSH (22/tcp)   ┌──────────────┐
   │  Скрипт.py   │ ───────────────► │    UBU01     │  uptime, df, lastb
   │  на хосте    │                  │ 10.10.10.30  │
   │  или UBU01   │                  └──────────────┘
   │              │   HTTPS (443)    ┌──────────────┐
   │              │ ───────────────► │  REST API    │  JSON-ответ
   │              │                  │ (внешний)    │
   │              │   HTTPS (443)    ┌──────────────┐
   │              │ ───────────────► │ api.telegram │  sendMessage
   └──────────────┘                  └──────────────┘
          │
          ▼
   report-YYYY-MM-DD.csv  (локальный файл)
```

Ключевые протоколы:
- **SSH** — TCP/22, шифрованный канал. Библиотека `paramiko` реализует клиент SSH на чистом Python (без вызова `ssh.exe`). Аутентификация — по паролю или по ключу (ключи вы уже делали в L1 №29).
- **HTTPS/REST** — обычный HTTP-запрос с методом GET/POST, тело в JSON. Библиотека `requests` (или встроенный `urllib`).
- **Telegram Bot API** — тот же HTTPS, но с токеном бота в URL. Метод `sendMessage` шлёт текст в чат.

Почему Python, а не Bash: в Bash парсинг JSON и работа с HTTP — это `curl | jq | sed`, хрупко и нечитаемо. Python даёт типы, исключения, библиотеки. Почему не PowerShell: он отличный на Windows, но на UBU01 его нет, а кроссплатформенность важна.

## 3. Аналогия из жизни

Python-скрипт — это **бригада курьеров**. Один курьер (`paramiko`) ходит по SSH на серверы и приносит записки. Второй (`requests`) звонит по телефону в API и записывает ответ. Третий (парсер) разбирает записки и считает, сколько раз что случилось. Четвёртый (Telegram) относит итоговую сводку вам на стол. Каждый курьер знает только свою работу — если один заболел, остальные продолжают. Аналогия ломается в одном: курьеры не умеют «договариваться» о формате, поэтому формат данных (JSON, CSV) вы задаёте сами, и если ошиблись — бригада принесёт мусор.

## 4. Практика и команды

Все примеры — для Python 3. На UBU01 (Ubuntu Server 24.04) Python 3 уже стоит. На хосте под Windows поставьте Python 3 с python.org (бесплатно) [ПРОВЕРИТЬ актуальную версию]. Пакеты ставим через `pip` в виртуальное окружение — это гигиена, а не роскошь.

**1. Виртуальное окружение и установка библиотек (UBU01).**
```bash
sudo apt update
sudo apt install -y python3-venv python3-pip
python3 -m venv ~/venv-admin
source ~/venv-admin/bin/activate
pip install paramiko requests
```
`venv` изолирует пакеты проекта от системных. `source .../activate` активирует окружение — в приглашении появится `(venv-admin)`. Выход — `deactivate`. В рабочей среде ставьте пакеты только из доверенных источников и фиксируйте версии (`pip freeze > requirements.txt`).

**2. Первый SSH-скрипт через paramiko.**
```python
import paramiko

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect("10.10.10.30", username="adm.student",
               password="Lab#2026-vektor", timeout=10)
stdin, stdout, stderr = client.exec_command("uptime; df -h /")
print(stdout.read().decode())
client.close()
```
`AutoAddPolicy` автоматически принимает неизвестный host key — **на стенде удобно, в бою опасно** (см. раздел 6). `exec_command` возвращает три потока: stdin, stdout, stderr — как в терминале. Вывод примерный:
```text
 10:15:02 up 3 days,  2:11,  1 user,  load average: 0.00, 0.01, 0.05
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda2        24G  6.1G   17G  27% /
```

**3. Аутентификация по ключу (правильнее, чем пароль).**
```python
key = paramiko.Ed25519Key.from_private_key_file("/home/adm.student/.ssh/id_ed25519")
client.connect("10.10.10.30", username="adm.student", pkey=key, timeout=10)
```
Ключ вы уже создавали в L1 №29. Пароль в коде — плохо; ключ без пароля — тоже (лучше с passphrase и `paramiko.Agent`).

**4. Парсинг лога регуляркой.**
```python
import re
from collections import Counter

pattern = re.compile(r"Failed password for (\S+) from (\d+\.\d+\.\d+\.\d+)")
fails = Counter()
with open("/var/log/auth.log", encoding="utf-8", errors="replace") as f:
    for line in f:
        m = pattern.search(line)
        if m:
            fails[m.group(2)] += 1
for ip, n in fails.most_common(5):
    print(f"{ip}: {n}")
```
`re.compile` один раз — быстрее в цикле. `Counter` считает вхождения. `errors="replace"` спасает от битых байтов. Вывод примерный:
```text
10.10.10.51: 7
10.10.10.52: 2
```

**5. Вызов REST API и разбор JSON.**
```python
import requests

r = requests.get("https://api.github.com/repos/python/cpython",
                 timeout=10, headers={"User-Agent": "vektor-admin"})
r.raise_for_status()
data = r.json()
print(data["stargazers_count"], data["updated_at"])
```
`raise_for_status()` бросает исключение на 4xx/5xx — не нужно вручную проверять код. `r.json()` парсит тело. GitHub API выбран как публичный тестовый; Zabbix API появится в L2 №89 — там будете делать то же самое, но с токеном.

**6. Запись отчёта в CSV.**
```python
import csv, datetime

with open(f"report-{datetime.date.today()}.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["host", "check", "value"])
    w.writerow(["UBU01", "uptime_days", 3])
    w.writerow(["UBU01", "disk_used_pct", 27])
```
`newline=""` обязателен на Windows, иначе будут пустые строки. `encoding="utf-8"` — чтобы Excel не подавился кириллицей (в РФ Excel часто с локалью cp1251, тогда `encoding="cp1251"`).

**7. Отправка в Telegram.**
```python
import requests

TOKEN = "123456:ABC-DEF..."   # токен от @BotFather
CHAT_ID = "123456789"
requests.post(f"https://api.telegram.org/bot{TOKEN}/sendMessage",
              data={"chat_id": CHAT_ID, "text": "UBU01: OK, диск 27%"},
              timeout=10)
```
Токен получают у бота `@BotFather` в Telegram (бесплатно). `chat_id` — числовой ID чата; узнать можно методом `getUpdates` после того, как напишете боту. **Токен — секрет**, в коде его держать нельзя (см. раздел 6).

**8. Запуск по расписанию (systemd timer на UBU01).**
```bash
systemctl --user list-timers
```
Пока просто проверьте, что таймеры существуют. Полноценный планировщик — L2 №87. На этом уроке запускаем скрипт вручную.

**9. Логирование самого скрипта.**
```python
import logging
logging.basicConfig(filename="/home/adm.student/admin.log",
                    level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
logging.info("start check")
```
Без логов скрипт — чёрный ящик. `basicConfig` один раз в начале.

**10. Обработка ошибок, чтобы скрипт не падал целиком.**
```python
try:
    client.connect("10.10.10.30", username="adm.student", timeout=5)
except Exception as e:
    logging.error("SSH failed: %s", e)
```
Один недоступный сервер не должен убивать весь отчёт.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия
- Стенд L1 готов целиком. Домен `corp.vektor.lab` работает (с L1 №42), DC01 и DC02 в домене.
- UBU01 (10.10.10.30) — Ubuntu Server 24.04, SSH включён, пользователь `adm.student`, пароль `Lab#2026-vektor`.
- WIN11-CL01 (10.10.10.51) — рабочее место ivanov, в домене.
- На хосте есть `C:\Lab\vektor\docs` и `C:\Support\Tickets`.
- Python 3 на UBU01 уже стоит. На хосте — установите с python.org, если ещё нет.

### Снапшот
В VMware Workstation: снапшот `before-l2-084` на **UBU01** и **WIN11-CL01**. На хосте — просто скопируйте `C:\Lab\vektor\docs` в `C:\Lab\vektor\docs.bak-084`.

### Шаги

1. **На UBU01** создайте рабочую папку и venv.
    ```bash
    mkdir -p ~/admin-scripts && cd ~/admin-scripts
    python3 -m venv venv && source venv/bin/activate
    pip install paramiko requests
    ```
    Ожидаемо: в приглашении `(venv)`, `pip` пишет `Successfully installed paramiko-... requests-...`.

2. **На UBU01** создайте `check_ssh.py` — подключение к самому себе по SSH и вывод `uptime`.
    ```python
    import paramiko
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect("127.0.0.1", username="adm.student", password="Lab#2026-vektor", timeout=10)
    _, out, _ = c.exec_command("uptime")
    print(out.read().decode())
    c.close()
    ```
    Запуск: `python check_ssh.py`. Ожидаемо: строка вида `10:20:01 up 3 days, ... load average: 0.00, ...`.

3. **На UBU01** создайте `parse_auth.py` — считает неудачные входы по IP из `/var/log/auth.log`.
    ```python
    import re
    from collections import Counter
    pat = re.compile(r"Failed password for (\S+) from (\d+\.\d+\.\d+\.\d+)")
    c = Counter()
    with open("/var/log/auth.log", encoding="utf-8", errors="replace") as f:
        for line in f:
            m = pat.search(line)
            if m:
                c[m.group(2)] += 1
    for ip, n in c.most_common(10):
        print(ip, n)
    ```
    Ожидаемо: либо пусто (если неудачных входов не было), либо строки `10.10.10.51 3`. Если пусто — сымитируйте: с WIN11-CL01 выполните `ssh adm.student@10.10.10.30` и введите неверный пароль 2–3 раза.

4. **На UBU01** создайте `api_check.py` — запрос к публичному API и вывод двух полей.
    ```python
    import requests
    r = requests.get("https://api.github.com/repos/python/cpython",
                     timeout=10, headers={"User-Agent": "vektor-admin"})
    r.raise_for_status()
    d = r.json()
    print("stars:", d["stargazers_count"])
    ```
    Ожидаемо: число звёзд. Если нет интернета — увидите `ConnectionError`; это нормально для изолированного стенда, тогда пропустите шаг и вернитесь, когда сеть есть.

5. **На UBU01** создайте `report.py` — собирает данные с UBU01 по SSH и пишет CSV.
    ```python
    import csv, datetime, paramiko
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect("127.0.0.1", username="adm.student", password="Lab#2026-vektor", timeout=10)
    _, out, _ = c.exec_command("df -h / | tail -1 | awk '{print $5}'")
    used = out.read().decode().strip().rstrip("%")
    c.close()
    fn = f"report-{datetime.date.today()}.csv"
    with open(fn, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["host", "disk_used_pct"])
        w.writerow(["UBU01", used])
    print("written", fn)
    ```
    Ожидаемо: `written report-2026-...csv`, в файле две строки.

6. **На UBU01** создайте `notify.py` — отправка в Telegram. Токен и chat_id положите в переменные окружения, не в код.
    ```python
    import os, requests
    token = os.environ["TG_TOKEN"]
    chat = os.environ["TG_CHAT"]
    requests.post(f"https://api.telegram.org/bot{token}/sendMessage",
                  data={"chat_id": chat, "text": "UBU01: отчёт готов"},
                  timeout=10)
    ```
    Запуск: `TG_TOKEN=... TG_CHAT=... python notify.py`. Ожидаемо: сообщение в Telegram. Если бота нет — создайте у `@BotFather` (бесплатно), это 2 минуты.

7. **На UBU01** объедините всё в `daily.py`: SSH-проверка + CSV + Telegram, с `try/except` вокруг каждого блока.
    ```python
    import csv, datetime, logging, os, paramiko, requests
    logging.basicConfig(filename="admin.log", level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    rows = []
    try:
        c = paramiko.SSHClient()
        c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        c.connect("127.0.0.1", username="adm.student", password="Lab#2026-vektor", timeout=10)
        _, out, _ = c.exec_command("df -h / | tail -1 | awk '{print $5}'")
        rows.append(["UBU01", out.read().decode().strip().rstrip("%")])
        c.close()
    except Exception as e:
        logging.error("ssh: %s", e)
    fn = f"report-{datetime.date.today()}.csv"
    with open(fn, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(["host","disk_used_pct"]); w.writerows(rows)
    try:
        requests.post(f"https://api.telegram.org/bot{os.environ['TG_TOKEN']}/sendMessage",
                      data={"chat_id": os.environ["TG_CHAT"], "text": f"Отчёт: {rows}"},
                      timeout=10)
    except Exception as e:
        logging.error("tg: %s", e)
    ```
    Ожидаемо: CSV создан, в Telegram пришло сообщение, в `admin.log` — строка `INFO start` (если добавите).

8. **На WIN11-CL01** проверьте, что скрипт можно запустить и с Windows (для будущего): установите Python, `pip install paramiko requests`, скопируйте `daily.py`. Запуск из PowerShell:
    ```powershell
    $env:TG_TOKEN="..."; $env:TG_CHAT="..."; python daily.py
    ```
    Ожидаемо: тот же CSV в текущей папке. Это доказывает кроссплатформенность.

9. **На хосте** сохраните скрипты в `C:\Lab\vektor\docs\scripts\` (через общую папку VMware или scp с UBU01). Запишите в `C:\Lab\vektor\stand-log.md` строку: «L2 №84: на UBU01 созданы admin-scripts/daily.py, report-*.csv; Telegram-бот настроен».

### Проверка
- [ ] `python check_ssh.py` на UBU01 выводит `uptime`.
- [ ] `parse_auth.py` считает неудачные входы (после симуляции — не пусто).
- [ ] `api_check.py` возвращает число звёзд (при наличии интернета).
- [ ] `report-YYYY-MM-DD.csv` создан и открывается в Excel/LibreOffice без «кракозябр».
- [ ] Telegram-сообщение пришло.
- [ ] `admin.log` содержит записи об ошибках, если они были.
- [ ] Скрипты скопированы в `C:\Lab\vektor\docs\scripts\`.

### Сломай и почини

> **Пользователь:** Петрова Мария (HR)
> **ВМ:** WIN10-CL02
> **Что написала:** «Утренняя сводка в Telegram перестала приходить с понедельника. В CSV за пятницу данные есть, а сообщений нет.»
> **Срочность:** средняя

**Как воспроизвести поломку.** На UBU01 в `daily.py` замените `os.environ["TG_TOKEN"]` на заведомо неверный токен (например, `"000:bad"`). Запустите `python daily.py`. Скрипт не упадёт (у нас `try/except`), CSV создастся, но Telegram вернёт `401 Unauthorized`, а в `admin.log` появится `ERROR tg: 401 Client Error`. Симптом совпадает с заявкой: файл есть, сообщения нет.

**Диагностика.**
1. На UBU01: `tail -20 ~/admin-scripts/admin.log` — видим `ERROR tg: 401`.
2. Проверяем переменные: `echo $TG_TOKEN` — пусто или неверно (в cron/systemd переменные окружения не наследуются — классическая причина).
3. Проверяем вручную: `curl -s "https://api.telegram.org/bot$TG_TOKEN/getMe"` — вернёт `{"ok":false,"error_code":401,...}`.

**Решение.** Прописать токен в файл `~/.config/vektor/tg.env` с правами `chmod 600`, в скрипте читать его через `python-dotenv` или простой парсер. Перезапустить — сообщение приходит.

**Ответ пользователю:** «Мария, проблема была в истёкшем токене бота — сводка не могла отправиться. Токен обновлён, проверка проходит, завтрашняя сводка придёт в обычное время. CSV за пятницу корректен.»

**Закрытие заявки:** категория «Автоматизация», решение — «обновлён токен Telegram-бота, добавлено чтение из защищённого файла», привязка к runbook «Telegram-уведомления».

### Что изменилось на стенде
- UBU01: создана папка `/home/adm.student/admin-scripts/` с venv и скриптами `check_ssh.py`, `parse_auth.py`, `api_check.py`, `report.py`, `notify.py`, `daily.py`, `admin.log`, `report-YYYY-MM-DD.csv`.
- UBU01: установлены пакеты `paramiko`, `requests` в venv.
- WIN11-CL01: установлен Python 3, пакеты `paramiko`, `requests` (для проверки кроссплатформенности).
- Хост: скрипты скопированы в `C:\Lab\vektor\docs\scripts\`.
- Внешний сервис: создан Telegram-бот (вне стенда), токен хранится в `~/.config/vektor/tg.env` на UBU01.
- `stand-log.md`: добавлена запись L2 №84.

### Откат
1. VMware Workstation → UBU01 → Snapshot Manager → `before-l2-084` → Revert.
2. То же для WIN11-CL01.
3. На хосте: удалите `C:\Lab\vektor\docs\scripts\`, при необходимости восстановите `docs` из `docs.bak-084`.
4. В Telegram удалите бота у `@BotFather` (команда `/deletebot`), если он был создан только для лабораторной.

## 6. Ошибки новичков и безопасность

1. **Пароль в коде.** → Утечка при первом же коммите в Git (L2 №85). → Переменные окружения, файл с `chmod 600`, менеджер секретов (L2 №76).
2. **`AutoAddPolicy()` в проде.** → MITM-атака: подменяют сервер, вы отдаёте пароль. → На стенде допустимо, в бою — `RejectPolicy` + заранее известный `known_hosts`.
3. **`shell=True` в `subprocess`.** → Инъекция команд, если в строку попадает пользовательский ввод. → Список аргументов: `subprocess.run(["df","-h","/"])`.
4. **Регулярка без `re.escape`.** → Спецсимволы в шаблоне ломают парсинг. → Экранируйте или используйте `re.escape`.
5. **Чтение лога целиком в память.** → На большом `/var/log/auth.log` скрипт съест RAM. → Читайте построчно (`for line in f`), ротируйте логи.
6. **Нет `timeout` в `requests`/`paramiko`.** → Скрипт висит вечно, таймер не срабатывает. → Всегда `timeout=10`.
7. **`print` вместо `logging`.** → Нет истории, невозможно разобрать инцидент. → `logging` с файлом и уровнями.
8. **Токен Telegram в публичном репозитории.** → Бота угоняют, шлют спам от вашего имени. → Секреты только в env/секрет-хранилище, при утечке — `/revoke` у `@BotFather`.

**Безопасность.** В боевой среде нельзя: хранить пароли и токены в коде и в Git; запускать скрипты от root без необходимости; отключать проверку host key; логировать пароли и токены (маскируйте). На стенде мы используем учебный пароль `Lab#2026-vektor` — в реальной работе так нельзя, пароли уникальные и в менеджере секретов.

## 7. Вопросы на собеседовании

**Вопрос 1. «Как вы автоматизируете сбор данных с серверов на Python?»**
Ответ: «Через `paramiko` подключаюсь по SSH, выполняю команды, читаю stdout. Для повторяющихся проверок — обёртка с `try/except` и таймаутом, чтобы один недоступный сервер не ломал отчёт. Результат пишу в CSV и отправляю сводку в Telegram через Bot API. На стенде делал именно так: скрипт `daily.py` на UBU01 собирал `df -h` и слал отчёт.»
*Что хочет услышать:* понимание слоёв (источник → обработка → вывод) и отказоустойчивости.
*Красный флаг:* «пишу `os.system("ssh ...")` и парсю вывод глазами».

**Вопрос 2. «Чем `paramiko` лучше вызова `ssh` через `subprocess`?»**
Ответ: «`paramiko` — это библиотека, а не внешний процесс: не нужно ставить SSH-клиент, легко ловить исключения, работать с ключами и каналами из кода. `subprocess` с `ssh` хрупок: зависит от версии клиента, пароль приходится передавать через `sshpass` (небезопасно), вывод парсить регулярками. Для сложных сценариев — только библиотека.»
*Что хочет услышать:* осознанный выбор инструмента.
*Красный флаг:* «всегда `subprocess`, так проще».

**Вопрос 3. «Как безопасно хранить токен Telegram-бота?»**
Ответ: «Не в коде и не в Git. В переменных окружения или в файле с правами `600`, читаемом только владельцем. В идеале — менеджер секретов. При утечке — отозвать токен у `@BotFather` и выпустить новый. В лабораторной я вынес токен в `~/.config/vektor/tg.env` и читал через `os.environ`.»
*Что хочет услышать:* гигиену секретов.
*Красный флаг:* «положу в конфиг рядом со скриптом, там же всё равно».

**Вопрос 4. «Как распарсить лог и посчитать топ-10 IP по неудачным входам?»**
Ответ: «Регулярка `Failed password for (\S+) from (\d+\.\d+\.\d+\.\d+)`, `collections.Counter` по IP, `most_common(10)`. Читаю файл построчно, `errors="replace"` на случай битых байтов. На стенде так разбирал `/var/log/auth.log` на UBU01.»
*Что хочет услышать:* знание `re` и `Counter`, аккуратность с кодировкой.
*Красный флаг:* «читаю весь файл в память и сплитую по пробелам».

**Вопрос 5. «Скрипт упал ночью, отчёт не пришёл. Ваши действия?»**
Ответ: «Смотрю лог скрипта (`admin.log`), проверяю код возврата, смотрю, на каком шаге упало: SSH, API или Telegram. Проверяю доступность сервера, токен, сеть. Если скрипт запускался по таймеру — смотрю `journalctl` таймера. Чиню причину, а не симптом: например, добавляю ретраи и таймауты.»
*Что хочет услышать:* системную диагностику, а не «перезапущу и посмотрю».
*Красный флаг:* «просто запущу ещё раз, авось пройдёт».

## 8. Источники (официальная документация)

- **Python.org** — раздел «The Python Tutorial», поиск: `python tutorial venv`.
- **Paramiko** — официальная документация на `paramiko.org`, раздел «Client», поиск: `paramiko SSHClient exec_command`.
- **Requests** — `requests.readthedocs.io`, раздел «Quickstart», поиск: `python requests quickstart`.
- **Telegram Bot API** — `core.telegram.org/bots/api`, раздел «sendMessage», поиск: `telegram bot api sendmessage`.
- **Python `re`** — `docs.python.org`, раздел «Regular expression operations», поиск: `python re module`.
- **Python `csv`** — `docs.python.org`, раздел «csv — CSV File Reading and Writing», поиск: `python csv module`.
- **Python `logging`** — `docs.python.org`, раздел «Logging HOWTO», поиск: `python logging howto`.
- **Ubuntu Server** — `ubuntu.com/server/docs`, раздел про пакеты и systemd, поиск: `ubuntu server python3 venv` [ПРОВЕРИТЬ актуальный URL раздела].
