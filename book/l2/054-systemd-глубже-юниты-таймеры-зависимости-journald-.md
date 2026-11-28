# Systemd глубже: юниты, таймеры, зависимости, journald, диагностика падающих сервисов

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets` от Ивана Иванова (бухгалтерия, WIN11-CL01):

> «Не могу зайти на наш внутренний сервис на UBU01 — браузер пишет, что соединение отклонено. Вчера работало. Срочно, отчёт сдавать через час.»

Вы открываете UBU01, а там сервис, который вы сами же настраивали в L1 №51–53: он то запускается, то нет, после перезагрузки не поднимается, а в логах каша. Знакомо? В Linux почти всё, что «работает в фоне» — это systemd-юнит. И почти все заявки «сервис не работает» на Linux-сервере решаются через понимание юнитов, зависимостей и journald.

После этой главы вы будете: читать и писать юниты, понимать, почему сервис не стартует (зависимости, порядок, таймауты), настраивать таймеры вместо cron, разбирать логи через `journalctl` с фильтрами, находить корневую причину падения сервиса и оформлять это в runbook. Это база для всего, что дальше: веб-серверы, базы, мониторинг, автоматизация — всё это systemd-юниты.

## 2. Теория «под капотом»

**systemd** — это PID 1 в современных Linux-дистрибутивах (включая Ubuntu Server 24.04 на UBU01). Он запускает и контролирует всё остальное. Всё, чем управляет systemd, называется **юнитом** (unit). Основные типы:

| Тип | Расширение | Что описывает |
|-----|-----------|---------------|
| service | `.service` | служба (демон) |
| timer | `.timer` | расписание запуска другого юнита |
| socket | `.socket` | сокет активации |
| target | `.target` | группа юнитов (аналог runlevel) |
| mount | `.mount` | точка монтирования |
| path | `.path` | слежение за файлом/каталогом |

Юнит — это текстовый файл (INI-подобный), состоящий из секций: `[Unit]` (метаданные, зависимости), `[Service]` (как запускать), `[Install]` (при какой цели включать).

**Где лежат юниты:**
- `/usr/lib/systemd/system/` — пакетные, не трогать;
- `/etc/systemd/system/` — ваши и переопределения (приоритет выше);
- `/run/systemd/system/` — временные, генерируются.

**Зависимости и порядок.** Две разные вещи, которые новички путают:
- `Requires=` / `Wants=` — зависимость по факту (если A требует B, B должен быть запущен);
- `After=` / `Before=` — только порядок запуска, без зависимости.

Правильно: `Requires=network-online.target` + `After=network-online.target`. Одно без другого не даёт нужного эффекта.

**journald** — демон, собирающий логи от systemd, ядра и сервисов в бинарный журнал (`/var/log/journal/` или `/run/log/journal/`). Читается через `journalctl`. Ротация и хранение настраиваются в `/etc/systemd/journald.conf`.

Схема:

```text
       ┌─────────────────────────────────────────────┐
       │              systemd (PID 1)                │
       │  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
       │  │ service  │  │  timer   │  │  target  │   │
       │  └────┬─────┘  └────┬─────┘  └────┬─────┘   │
       │       │             │             │         │
       │       ▼             ▼             ▼         │
       │   запуск       запуск по      группировка   │
       │   демона       расписанию     юнитов        │
       └───────┬─────────────────────────────────────┘
               │ stdout/stderr, syslog
               ▼
       ┌──────────────┐
       │   journald   │──► journalctl (чтение)
       │  (журнал)    │──► /var/log/journal/ (хранение)
       └──────────────┘
```

Порты тут не при чём — systemd работает локально. Но именно он держит порт, на котором слушает ваш сервис, и именно он решает, поднимется ли сервис после перезагрузки.

## 3. Аналогия из жизни

Представьте диспетчерскую аэропорта. **Юнит** — это карточка рейса: кто летит, откуда, во сколько, что нужно перед вылетом. **Зависимости** — это «рейс не вылетит, пока не прилетел борт и не заправлен» (`Requires`), а **порядок** — это «сначала пассажиры на посадку, потом закрытие дверей» (`After`). **Таймер** — это расписание в диспетчерской: «каждый день в 03:00 запустить уборку». **journald** — это журнал диспетчера, куда пишется всё: и штатные события, и «рейс отменён из-за тумана». Если рейс не вылетел, вы идёте в журнал и читаете причину, а не гадаете.

Аналогия ломается в одном: в аэропорту диспетчер — человек и может импровизировать, а systemd строго следует конфигу и не прощает опечаток в имени юнита.

## 4. Практика и команды

Все команды — на UBU01 под `adm.student` (через `sudo`, где нужно).

**1. Посмотреть состояние сервиса.**
```bash
systemctl status ssh
```
Вывод (примерно):
```text
● ssh.service - OpenBSD Secure Shell server
     Loaded: loaded (/usr/lib/systemd/system/ssh.service; enabled; preset: enabled)
     Active: active (running) since ...
   Main PID: 812 (sshd)
```
Смотрим: `Loaded` (откуда взят юнит, включён ли), `Active` (running/failed/inactive), `Main PID`. Если `failed` — идём в `journalctl`.

**2. Список всех юнитов и фильтры.**
```bash
systemctl list-units --type=service --state=running
systemctl list-unit-files --type=service | grep enabled
```
Первая — что сейчас работает. Вторая — что включено в автозапуск. Разница критична: сервис может быть `running`, но не `enabled` — после перезагрузки не поднимется.

**3. Запуск, остановка, автозапуск.**
```bash
sudo systemctl start ssh
sudo systemctl stop ssh
sudo systemctl restart ssh
sudo systemctl enable ssh
sudo systemctl disable ssh
sudo systemctl enable --now ssh
```
`enable --now` = включить в автозапуск и сразу запустить. Частая ошибка — сделать только `start` и удивляться после ребута.

**4. Читать журнал по сервису.**
```bash
journalctl -u ssh -n 50 --no-pager
journalctl -u ssh -f
journalctl -u ssh --since "10 min ago"
journalctl -u ssh -p err
```
`-u` — по юниту, `-n` — последние N строк, `-f` — следить в реальном времени (как `tail -f`), `--since` — с момента, `-p err` — только ошибки и выше. Это ваш главный инструмент диагностики.

**5. Журнал с начала загрузки и по приоритетам.**
```bash
journalctl -b
journalctl -b -1
journalctl -p warning -b
```
`-b` — текущая загрузка, `-b -1` — предыдущая (если journald хранит на диске). Полезно, когда сервис упал при старте системы.

**6. Создать свой юнит.**
```bash
sudo nano /etc/systemd/system/vektor-hello.service
```
```ini
[Unit]
Description=Vektor hello service
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/bash -c 'while true; do echo "hello $(date)"; sleep 30; done'
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```
Затем:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vektor-hello
systemctl status vektor-hello
```
`daemon-reload` обязателен после любого изменения юнита — иначе systemd не увидит правок.

**7. Таймер вместо cron.**
```bash
sudo nano /etc/systemd/system/vektor-hello.timer
```
```ini
[Unit]
Description=Run vektor-hello every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
Unit=vektor-hello.service

[Install]
WantedBy=timers.target
```
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vektor-hello.timer
systemctl list-timers --all
```
`OnBootSec` — первый запуск через минуту после загрузки, `OnUnitActiveSec` — повтор каждые 5 минут после предыдущего запуска. `list-timers` показывает, когда следующий запуск.

**8. Зависимости юнита.**
```bash
systemctl list-dependencies ssh
systemctl show ssh -p Requires -p After -p Wants
```
Первая — дерево зависимостей, вторая — конкретные свойства. Так вы видите, чего не хватает сервису.

**9. Проверить конфиг юнита без запуска.**
```bash
systemd-analyze verify /etc/systemd/system/vektor-hello.service
```
Ловит опечатки в путях и секциях до того, как сервис упадёт.

**10. Анализ времени загрузки.**
```bash
systemd-analyze
systemd-analyze blame
systemd-analyze critical-chain
```
`blame` — кто сколько грузился, `critical-chain` — критическая цепочка. Полезно, когда сервер «долго грузится».

**11. Переопределение без правки пакетного юнита.**
```bash
sudo systemctl edit ssh
```
Создаёт `/etc/systemd/system/ssh.service.d/override.conf`. Правильный способ менять поведение пакетного сервиса — не трогать `/usr/lib/...`.

**12. Маскировка (полный запрет запуска).**
```bash
sudo systemctl mask ssh
sudo systemctl unmask ssh
```
`mask` — жёстче, чем `disable`: сервис нельзя запустить даже вручную. Используется, когда сервис не нужен вообще.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия
- UBU01 (Ubuntu Server 24.04, 10.10.10.30) работает, SSH включён, `adm.student` с sudo.
- WIN11-CL01 (10.10.10.51) — рабочее место ivanov, для проверки «сервиса» через браузер/`curl` (если `curl` нет — используем `Test-NetConnection` в PowerShell).
- DC01 (10.10.10.10) — не задействован в этой лабораторной, но существует.
- Домен `corp.vektor.lab` уже есть (L1 №42), но для этой темы не нужен.

### Снапшот
В VMware Workstation на UBU01: снапшот `before-l2-054`. На WIN11-CL01 снапшот не обязателен (машина не меняется), но можно сделать для порядка.

### Шаги

1. **Подключиться к UBU01 по SSH с WIN11-CL01.**
   ```powershell
   ssh adm.student@10.10.10.30
   ```
   Ожидаемо: приглашение `adm.student@UBU01:~$`.

2. **Посмотреть, что уже работает.**
   ```bash
   systemctl list-units --type=service --state=running
   ```
   Ожидаемо: список, среди прочего `ssh.service`, `systemd-journald.service`, `cron.service` (если установлен). Запомните, что `ssh` — `running` и `enabled`.

3. **Создать «сервис» `vektor-hello`.**
   ```bash
   sudo tee /etc/systemd/system/vektor-hello.service > /dev/null <<'EOF'
   [Unit]
   Description=Vektor hello service
   After=network.target

   [Service]
   Type=simple
   ExecStart=/usr/bin/bash -c 'while true; do echo "hello $(date)"; sleep 30; done'
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=multi-user.target
   EOF
   sudo systemctl daemon-reload
   sudo systemctl enable --now vektor-hello
   ```
   Ожидаемо: `Created symlink .../multi-user.target.wants/vektor-hello.service`.

4. **Проверить статус и лог.**
   ```bash
   systemctl status vektor-hello --no-pager
   journalctl -u vektor-hello -n 5 --no-pager
   ```
   Ожидаемо: `Active: active (running)`, в логе строки `hello <дата>`.

5. **Сломать сервис: опечатка в ExecStart.**
   ```bash
   sudo sed -i 's|/usr/bin/bash|/usr/bin/bashX|' /etc/systemd/system/vektor-hello.service
   sudo systemctl daemon-reload
   sudo systemctl restart vektor-hello
   ```
   Ожидаемо: `Job for vektor-hello.service failed because the control process exited with error code.` Статус — `failed`.

6. **Диагностика через journald.**
   ```bash
   journalctl -u vektor-hello -n 20 --no-pager
   ```
   Ожидаемо (примерно): строка вида `Failed to locate executable /usr/bin/bashX: No such file or directory` и `Main process exited, code=exited, status=203/EXEC`. Код `203/EXEC` — классика «не нашёл бинарник».

7. **Починить и убедиться.**
   ```bash
   sudo sed -i 's|/usr/bin/bashX|/usr/bin/bash|' /etc/systemd/system/vektor-hello.service
   sudo systemctl daemon-reload
   sudo systemctl restart vektor-hello
   systemctl is-active vektor-hello
   ```
   Ожидаемо: `active`.

8. **Сделать таймер.**
   ```bash
   sudo tee /etc/systemd/system/vektor-hello.timer > /dev/null <<'EOF'
   [Unit]
   Description=Run vektor-hello every 5 minutes

   [Timer]
   OnBootSec=1min
   OnUnitActiveSec=5min
   Unit=vektor-hello.service

   [Install]
   WantedBy=timers.target
   EOF
   sudo systemctl daemon-reload
   sudo systemctl enable --now vektor-hello.timer
   systemctl list-timers --all | grep vektor
   ```
   Ожидаемо: строка с `vektor-hello.timer`, колонка `NEXT` — время через ~5 минут.

9. **Проверить зависимости.**
   ```bash
   systemctl list-dependencies vektor-hello
   systemctl show vektor-hello -p Requires -p After -p Wants
   ```
   Ожидаемо: в дереве `network.target`, `basic.target`, `sysinit.target` и т.д. В `After` — `network.target`.

10. **Проверить переопределение.**
    ```bash
    sudo systemctl edit vektor-hello
    ```
    В открывшемся редакторе добавить:
    ```ini
    [Service]
    Environment=VEKTOR_MODE=lab
    ```
    Сохранить, затем:
    ```bash
    sudo systemctl daemon-reload
    sudo systemctl restart vektor-hello
    systemctl show vektor-hello -p Environment
    ```
    Ожидаемо: `Environment=VEKTOR_MODE=lab`.

11. **Проверить, что сервис переживает перезагрузку.**
    ```bash
    sudo reboot
    ```
    После возврата:
    ```bash
    systemctl is-enabled vektor-hello
    systemctl is-active vektor-hello
    ```
    Ожидаемо: `enabled` и `active`.

### Проверка
- [ ] `systemctl status vektor-hello` — `active (running)`.
- [ ] `journalctl -u vektor-hello` показывает строки `hello <дата>`.
- [ ] `systemctl list-timers --all` содержит `vektor-hello.timer`.
- [ ] `systemctl is-enabled vektor-hello` — `enabled`.
- [ ] После `reboot` сервис снова `active`.
- [ ] `systemctl show vektor-hello -p Environment` содержит `VEKTOR_MODE=lab`.
- [ ] В `C:\Lab\vektor\stand-log.md` записано, что добавлены юниты `vektor-hello.service` и `vektor-hello.timer`.

### Сломай и почини

**Заявка:**
- Пользователь: Иван Иванов (бухгалтерия)
- ВМ: WIN11-CL01
- Что написал: «Не открывается внутренний сервис на UBU01, браузер пишет "connection refused". Вчера работало. Срочно.»
- Срочность: Высокая

**Как воспроизвести поломку** (на UBU01):
```bash
sudo systemctl stop vektor-hello
sudo systemctl disable vektor-hello
```
Сервис остановлен и не поднимется после перезагрузки. Порт, на котором он «слушал» (в нашем случае — просто процесс), недоступен.

**Диагностика:**
1. С WIN11-CL01:
   ```powershell
   Test-NetConnection 10.10.10.30 -Port 22
   ```
   SSH работает — значит, сеть в порядке, проблема в конкретном сервисе.
2. На UBU01:
   ```bash
   systemctl status vektor-hello
   ```
   Ожидаемо: `Active: inactive (dead)`, `Loaded: ... disabled`.
3. Смотрим журнал:
   ```bash
   journalctl -u vektor-hello -n 30 --no-pager
   ```
   Ожидаемо: последние записи — обычные `hello ...`, затем `Stopped Vektor hello service.` Явной ошибки нет — сервис остановлен вручную.
4. Проверяем, кто и когда останавливал:
   ```bash
   journalctl -u vektor-hello --since "1 hour ago" | grep -i stop
   ```
   Ожидаемо: строка `Stopped Vektor hello service.` с временем.

**Решение:**
```bash
sudo systemctl enable --now vektor-hello
systemctl is-active vektor-hello
```
Ожидаемо: `active`.

**Ответ пользователю:** «Сервис на UBU01 был остановлен и снят с автозапуска. Восстановил запуск и автозапуск, проверил — работает. Причина: ручная остановка (по журналу — в <время>). Рекомендую не останавливать сервисы без согласования; если нужно — через заявку.»

**Закрытие заявки:** категория «Linux / службы», решение «восстановлен запуск и автозапуск юнита vektor-hello.service», в базе знаний — запись «как проверить, что сервис включён в автозапуск: `systemctl is-enabled`».

### Что изменилось на стенде
- На UBU01 созданы юниты `/etc/systemd/system/vektor-hello.service` и `/etc/systemd/system/vektor-hello.timer`.
- Создан drop-in `/etc/systemd/system/vektor-hello.service.d/override.conf` с `Environment=VEKTOR_MODE=lab`.
- `vektor-hello.service` и `vektor-hello.timer` включены в автозапуск.
- В `C:\Lab\vektor\stand-log.md` добавлена запись о новых юнитах и таймере.
- Другие ВМ не менялись.

### Откат
1. На UBU01:
   ```bash
   sudo systemctl disable --now vektor-hello.timer
   sudo systemctl disable --now vektor-hello
   sudo rm -f /etc/systemd/system/vektor-hello.service /etc/systemd/system/vektor-hello.timer
   sudo rm -rf /etc/systemd/system/vektor-hello.service.d
   sudo systemctl daemon-reload
   ```
2. Либо в VMware Workstation: выключить UBU01, восстановить снапшот `before-l2-054`, включить.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** забыть `systemctl daemon-reload` после правки юнита.
   **К чему приводит:** systemd работает со старым конфигом, правки «не применяются», вы ищете проблему не там.
   **Как правильно:** после любого изменения файла юнита — `daemon-reload`, потом `restart`.

2. **Ошибка:** сделать `start`, но не `enable`.
   **К чему приводит:** после перезагрузки сервис не поднимается, заявка «вчера работало».
   **Как правильно:** `enable --now` или явно `enable` + `start`.

3. **Ошибка:** путать `Requires` и `After`.
   **К чему приводит:** сервис стартует до сети и падает с «network unreachable».
   **Как правильно:** для сетевых сервисов — `After=network-online.target` и `Wants=network-online.target`.

4. **Ошибка:** править `/usr/lib/systemd/system/...` напрямую.
   **К чему приводит:** при обновлении пакета правки затираются.
   **Как правильно:** `systemctl edit` (drop-in в `/etc/systemd/system/<unit>.d/`).

5. **Ошибка:** `Type=simple` для сервиса, который форкается.
   **К чему приводит:** systemd теряет процесс, статус `active`, но сервис не работает.
   **Как правильно:** для форкающихся — `Type=forking` + `PIDFile=`, либо `Type=notify`, если сервис умеет.

6. **Ошибка:** смотреть только `systemctl status`, не открывая `journalctl`.
   **К чему приводит:** видите `failed`, но не видите причину.
   **Как правильно:** `status` → `journalctl -u <unit> -n 50` → искать код выхода (`203/EXEC`, `1/FAILURE` и т.п.).

7. **Ошибка:** `mask` вместо `disable` «на всякий случай».
   **К чему приводит:** сервис нельзя запустить даже вручную, вы тратите время на разбор.
   **Как правильно:** `disable` — обычное отключение, `mask` — только когда сервис не нужен совсем.

### Безопасность
- Не запускайте сервисы от `root`, если можно от отдельного пользователя (`User=` в `[Service]`). На стенде мы запускаем от `adm.student` только потому, что это учебная среда; в бою — отдельный сервисный пользователь без shell.
- Не давайте юниту `ExecStart` с `bash -c` и внешними командами без кавычек — это путь к инъекциям. В бою — прямой вызов бинарника с аргументами.
- `journalctl` может содержать чувствительные данные (пароли в логах, токены). Не выкладывайте полные логи в открытые тикеты — вырезайте.
- `systemctl edit` создаёт drop-in с правами root — проверяйте, что не переопределяете `ExecStart` на что-то небезопасное.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем `Requires` отличается от `After` в systemd?**
Ответ: `Requires` — это зависимость: если зависимый юнит не запустился, наш тоже не запустится (или будет остановлен). `After` — только порядок: наш юнит стартует после указанного, но не требует его. Для сетевых сервисов обычно нужно и то, и другое: `Wants=network-online.target` + `After=network-online.target`.
*Что хочет услышать интервьюер:* что вы понимаете разницу между зависимостью и порядком и не путаете их.
*Красный флаг:* «это одно и то же» или путаница в терминах.

**Вопрос 2. Сервис `failed`, как найти причину?**
Ответ: `systemctl status <unit>` — смотрю `Loaded`, `Active`, код выхода. Затем `journalctl -u <unit> -n 50 --no-pager` — ищу ошибку и код (`203/EXEC` — не найден бинарник, `1/FAILURE` — общая ошибка). Если падает при старте системы — `journalctl -b -u <unit>`. Проверяю `systemd-analyze verify` на опечатки в юните.
*Что хочет услышать интервьюер:* системный подход, а не «перезапустил и заработало».
*Красный флаг:* «смотрю в /var/log/syslog» без упоминания journalctl.

**Вопрос 3. Зачем таймеры systemd, если есть cron?**
Ответ: таймеры интегрированы с systemd: логи идут в journald, можно задавать `OnBootSec`, `OnUnitActiveSec`, `RandomizedDelaySec`, зависимости от других юнитов, `Persistent=true` для догона пропущенных запусков. Плюс единый инструмент управления (`systemctl list-timers`). Cron проще, но менее гибок и хуже логируется.
*Что хочет услышать интервьюер:* понимание, что таймер — это не «модно», а конкретные преимущества.
*Красный флаг:* «cron устарел» без аргументов.

**Вопрос 4. Как переопределить параметр пакетного юнита, не трогая его файл?**
Ответ: `systemctl edit <unit>` — создаёт drop-in в `/etc/systemd/system/<unit>.d/override.conf`. Приоритет выше, чем у `/usr/lib/systemd/system/`. После — `daemon-reload` и `restart`. Так правки не затираются при обновлении пакета.
*Что хочет услышать интервьюер:* знание drop-in механизма.
*Красный флаг:* «правлю файл в /usr/lib».

**Вопрос 5. Что такое `Type=simple` и когда он не подходит?**
Ответ: `simple` — процесс не форкается, systemd считает его запущенным сразу после `ExecStart`. Не подходит для сервисов, которые демонизируются (форкаются): для них `Type=forking` + `PIDFile=`, либо `Type=notify`, если сервис умеет сообщать о готовности через sd_notify. Иначе systemd теряет процесс и статус врёт.
*Что хочет услышать интервьюер:* что вы понимаете разницу между типами и умеете выбрать правильный.
*Красный флаг:* «всегда simple, работает же».

## 8. Источники (официальная документация)

- **systemd.io** — официальный сайт проекта. Раздел «System and Service Manager», статьи про юниты и таймеры. Поиск: `systemd unit file syntax`.
- **freedesktop.org / systemd** — man-страницы: `man systemd.unit`, `man systemd.service`, `man systemd.timer`, `man journalctl`. Поиск: `systemd.service man page`.
- **Ubuntu Documentation** (ubuntu.com/server/docs) — раздел про systemd и управление службами. Поиск: `ubuntu server systemd service management`.
- **Red Hat Documentation** (docs.redhat.com) — «Managing systemd» в RHEL-документации, хорошо структурировано. Поиск: `redhat managing systemd services`.
- **DigitalOcean Community** — статьи про systemd (не официальный, но проверенный). Поиск: `digitalocean systemd unit file tutorial` [ПРОВЕРИТЬ актуальность].
