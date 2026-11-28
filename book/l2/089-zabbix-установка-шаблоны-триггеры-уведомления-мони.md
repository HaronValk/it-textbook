# Zabbix: установка, шаблоны, триггеры, уведомления, мониторинг Windows/Linux/сети

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, понедельник, 9:12.

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02
> **Что написала:** «С утра не могу зайти на `\\FS01\HR` — пишет "Недоступен". Иван из бухгалтерии говорит, что у него `\\FS01\Buh` открывается. У меня одной так или сервер упал?»
> **Срочность:** средняя, но с утра блокирует работу.

Что делает L1? Идёт на WIN10-CL02, пробует `net use`, `ping FS01`, смотрит `gpresult`. Что делает L2? Первым делом открывает Zabbix и смотрит: жив ли FS01, не забит ли диск, не упала ли служба LanmanServer, не было ли всплеска ошибок в журнале за ночь. Если в Zabbix видно, что FS01 в порядке — значит, проблема на стороне клиента, и вы не тратите 40 минут на «а вдруг сервер». Если в Zabbix видно, что диск FS01 заполнен на 98% с 3:40 ночи — вы уже знаете корневую причину, пока L1 ещё пингует.

Zabbix — это система мониторинга: она постоянно опрашивает серверы, коммутаторы, веб-сервисы, собирает метрики (CPU, память, диски, службы, логи), сравнивает их с порогами (триггеры) и шлёт уведомления, когда что-то выходит за рамки. В российских компаниях Zabbix — один из самых распространённых инструментов мониторинга: он бесплатный (GPL), работает на Linux, ставится за вечер, поддерживает Windows, Linux, сеть, SNMP, JMX, веб-проверки. После этой главы вы сможете: поставить Zabbix-сервер на UBU01, подключить к нему DC01 и WIN11-CL01 через агентов, настроить триггеры на диск/CPU/службу, сделать уведомление в Telegram или на почту, и читать дашборд так, чтобы за 30 секунд отвечать на вопрос «это сервер или клиент?».

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Zabbix состоит из четырёх частей:

- **Zabbix server** — мозг. Демон `zabbix_server`, который по расписанию опрашивает агентов, считает триггеры, шлёт уведомления. Работает на Linux (на нашем стенде — на UBU01).
- **Zabbix frontend** — веб-интерфейс на PHP (Apache/Nginx + PHP-FPM). Через него вы настраиваете хосты, шаблоны, триггеры, смотрите графики.
- **Zabbix database** — PostgreSQL или MySQL/MariaDB. Хранит конфигурацию и историю метрик. На нашем стенде — MariaDB.
- **Zabbix agent** — маленький демон на контролируемой машине (`zabbix_agentd` на Linux, `Zabbix Agent` служба на Windows). Принимает запросы от сервера на TCP 10050 и возвращает значения: `system.cpu.load`, `vfs.fs.size[/,pfree]`, `service.info[LanmanServer,state]` и т.д.

Схема:

```text
                    ┌──────────────────────────────────────┐
                    │  UBU01 (10.10.10.30)                 │
                    │  ┌────────────┐  ┌────────────────┐  │
                    │  │ zabbix_    │  │ Apache + PHP   │  │
                    │  │ server     │◄─┤ frontend       │  │
                    │  │ (10051)    │  │ (80)           │  │
                    │  └─────┬──────┘  └────────────────┘  │
                    │        │ MariaDB (3306, локально)    │
                    └────────┼─────────────────────────────┘
                             │ TCP 10050 (agent passive)
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
        DC01 (10.10.10.10)  WIN11-CL01   UBU01 (сам себя)
        Zabbix Agent        Zabbix Agent  Zabbix Agent
```

Ключевые понятия, которые надо знать наизусть:

- **Host** — конкретная машина (DC01, WIN11-CL01).
- **Item** (элемент данных) — одна метрика: «свободно на C:», «загрузка CPU за 5 мин», «состояние службы». У каждого item есть ключ (например, `vfs.fs.size[C:,pfree]`), тип (Zabbix agent, SNMP, HTTP agent), интервал опроса.
- **Trigger** (триггер) — логическое выражение над item'ами: `last(/DC01/vfs.fs.size[C:,pfree])<10G`. Срабатывает, когда выражение становится истинным, и переходит в состояние PROBLEM. Когда ложным — в OK.
- **Template** (шаблон) — набор item'ов, триггеров, графиков, привязанный к группе хостов. Шаблон `Windows by Zabbix agent` даёт сразу 60+ метрик и 20+ триггеров.
- **Action** (действие) — правило «если сработал триггер с severity ≥ Warning и хост в группе X — отправить уведомление через media type Y на адрес Z».
- **Media type** — канал уведомлений: Email, Telegram, Slack, webhook, SMS-шлюз.

Порты, которые надо помнить: **10051** — Zabbix server (агенты в активном режиме и прокси подключаются сюда), **10050** — Zabbix agent (сервер опрашивает агента), **80/443** — frontend. SNMP — **161/udp**, если мониторите сеть.

Два режима агента: **passive** (сервер приходит к агенту на 10050 и спрашивает — так проще, так и делаем) и **active** (агент сам идёт на сервер на 10051 и забирает список проверок — нужен, когда агент за NAT). На стенде — passive.

## 3. Аналогия из жизни

Zabbix — это как диспетчерская в аэропорту. Каждый самолёт (сервер) раз в минуту выходит на связь и докладывает: «высота 10 000, топлива 40%, двигатель 2 в норме». Диспетчер (server) сверяет доклад с карточкой рейса (шаблоном): «топлива меньше 20% — тревога», «двигатель не отвечает — тревога». Если всё в норме — тишина, никто не звонит. Если тревога — диспетчер звонит дежурному (action → media type). Пока самолёт докладывает сам, диспетчер спокоен; как только связь пропала — это тоже тревога (триггер `nodata`). Аналогия ломается в одном: в аэропорту диспетчер видит самолёт на радаре всегда, а Zabbix видит сервер только если тот отвечает на 10050 — упал агент, и вы видите «нет данных», а не «сервер упал».

## 4. Практика и команды

Все команды — на UBU01 под `adm.student` (через `sudo`), если не указано иное.

**1. Установка Zabbix server + frontend + agent на UBU01 (Ubuntu 24.04).**

Zabbix ставится из официального репозитория. На 24.04 (Noble) актуальная LTS на 2026 — 7.0 [ПРОВЕРИТЬ актуальную LTS в вашей версии; на момент написания 7.0 LTS]. Пакет `zabbix-release` подключает репозиторий.

```bash
wget https://repo.zabbix.com/zabbix/7.0/ubuntu/pool/main/z/zabbix-release/zabbix-release_latest_7.0+ubuntu24.04_all.deb
sudo dpkg -i zabbix-release_latest_7.0+ubuntu24.04_all.deb
sudo apt update
sudo apt install -y zabbix-server-mysql zabbix-frontend-php zabbix-apache-conf zabbix-sql-scripts zabbix-agent mariadb-server
```

Что смотреть: `apt` не должен ругаться на зависимости; `dpkg -i` печатает «Setting up zabbix-release». Если репозиторий `repo.zabbix.com` недоступен из вашей сети — это известная проблема, легальная альтернатива: собрать из исходников или использовать зеркало вашей компании [ПРОВЕРИТЬ доступность зеркал из РФ].

**2. Создание БД и пользователя MariaDB.**

```bash
sudo mysql -uroot <<'SQL'
CREATE DATABASE zabbix CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
CREATE USER 'zabbix'@'localhost' IDENTIFIED BY 'Lab#2026-vektor';
GRANT ALL PRIVILEGES ON zabbix.* TO 'zabbix'@'localhost';
SET GLOBAL log_bin_trust_function_creators = 1;
QUIT;
SQL
```

`utf8mb4_bin` — обязательная кодировка для Zabbix, иначе часть символов в именах хостов ломается. `log_bin_trust_function_creators=1` нужен, чтобы Zabbix смог создать триггеры в БД (иначе ошибка про `BINLOG`).

**3. Импорт начальной схемы.**

```bash
zcat /usr/share/zabbix-sql-scripts/mysql/server.sql.gz | mysql -uzabbix -p'Lab#2026-vektor' zabbix
```

Идёт 1–3 минуты, вывода нет — это нормально. Проверка: `mysql -uzabbix -p zabbix -e "SHOW TABLES;" | wc -l` — должно быть несколько десятков таблиц.

**4. Настройка `zabbix_server.conf` и запуск.**

```bash
sudo sed -i 's/^# DBPassword=.*/DBPassword=Lab#2026-vektor/' /etc/zabbix/zabbix_server.conf
sudo systemctl restart zabbix-server zabbix-agent apache2
sudo systemctl enable zabbix-server zabbix-agent apache2
sudo ss -tlnp | grep -E '10050|10051|:80'
```

Ожидаемо: три строки — `:10051` (server), `:10050` (agent), `:80` (apache). Если `zabbix-server` не поднялся — `sudo journalctl -u zabbix-server -n 50` покажет, чаще всего «cannot connect to database» (неверный пароль) или «database is not initialized» (не импортировали схему).

**5. Первый вход в frontend.**

С хоста открываете `http://10.10.10.30/zabbix/`. Логин `Admin`, пароль `zabbix` (заводской). Сразу смените пароль: **Administration → Users → Admin → Change password**. На стенде можно оставить `Lab#2026-vektor`, но в реальной работе — только сильный пароль и отдельная учётка под себя, `Admin` — только для аварий.

**6. Установка агента на Windows (DC01 и WIN11-CL01).**

Скачиваете MSI Zabbix Agent 7.0 с `zabbix.com/download` (легально, GPL). Установка через PowerShell на DC01:

```powershell
msiexec /i "C:\Temp\zabbix_agent-7.0.0-windows-amd64.msi" /qn `
  SERVER=10.10.10.30 SERVERACTIVE=10.10.10.30 HOSTNAME=DC01 LISTENPORT=10050
Get-Service 'Zabbix Agent'
New-NetFirewallRule -DisplayName 'Zabbix Agent 10050' -Direction Inbound `
  -Protocol TCP -LocalPort 10050 -Action Allow
```

`SERVER=` — адрес, с которого разрешены подключения (наш Zabbix-сервер). `HOSTNAME=DC01` — имя, под которым агент представится; оно должно совпадать с именем хоста в Zabbix. Правило брандмауэра — иначе сервер не достучится. То же самое на WIN11-CL01 с `HOSTNAME=WIN11-CL01`.

**7. Добавление хоста в Zabbix и привязка шаблона.**

В UI: **Data collection → Hosts → Create host**. Поля:
- Host name: `DC01`
- Groups: `Windows servers` (создать, если нет)
- Interfaces: Agent, IP `10.10.10.10`, port `10050`
- Templates: `Windows by Zabbix agent` (для WIN11-CL01 — тот же шаблон, группа `Windows workstations`)

Через 1–2 минуты в **Monitoring → Latest data** появятся значения: `CPU utilization`, `Memory utilization`, `Free disk space on C:`. Если пусто — смотрите **Monitoring → Hosts** (зелёный `ZBX` = агент отвечает, красный = нет).

**8. Проверка агента вручную (диагностика).**

С UBU01:

```bash
zabbix_get -s 10.10.10.10 -p 10050 -k "system.cpu.load[percpu,avg5]"
zabbix_get -s 10.10.10.10 -p 10050 -k "service.info[LanmanServer,state]"
```

`zabbix_get` — утилита из пакета `zabbix-get` (`sudo apt install zabbix-get`). Первая команда вернёт число (например, `0.0234`), вторая — `0` (running). Если `zabbix_get` висит — брандмауэр на Windows или агент не слушает; если `Connection refused` — служба агента не запущена.

**9. Свой триггер на заполнение диска.**

В UI: **Data collection → Hosts → DC01 → Triggers → Create trigger**.
- Name: `DC01: C: free < 10%`
- Severity: `Warning`
- Expression: `last(/DC01/vfs.fs.size[C:,pfree])<10`

`pfree` — процент свободного места. `last()` берёт последнее значение. Через 5 минут триггер начнёт считаться. Проверить: **Monitoring → Problems** — если условие выполнено, увидите строку.

**10. Уведомление в Telegram (media type + action).**

Media type: **Alerts → Media types → Telegram → Enabled**, вписать токен бота (получаете у `@BotFather` в Telegram) [ПРОВЕРИТЬ актуальный синтаксис параметров в вашей версии Zabbix]. У пользователя `Admin` в **Users → Admin → Media** добавить Telegram с вашим chat_id. Action: **Alerts → Actions → Trigger actions → Create action**, условие `Trigger severity ≥ Warning`, операция — `Send message to user Admin via Telegram`. Проверка: **Alerts → Actions → Test** (кнопка «Test» в media type) — должно прийти сообщение в чат.

**11. Мониторинг сети по SNMP (теория + пример).**

Для коммутаторов/принтеров Zabbix использует SNMP. В UI: **Data collection → Hosts → Create host**, интерфейс SNMP, IP устройства, community (на стенде `public` — только для теста, в бою SNMPv3 с авторизацией). Шаблон `Generic by SNMP` или `Network devices` [ПРОВЕРИТЬ точное имя шаблона в вашей версии]. На стенде SNMP-устройств нет, поэтому это только теория — реальная практика будет, когда появится управляемый коммутатор.

**12. Дашборд.**

**Dashboards → Create dashboard**, добавить виджеты `Problems`, `Graph` (CPU DC01), `Graph` (свободно на C: FS01). Дашборд — то, что вы держите открытым в браузере весь день.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком: DC01 (10.10.10.10, домен `corp.vektor.lab`, AD DS, DNS, DHCP), WIN11-CL01 (DHCP, в домене), WIN10-CL02 (DHCP, в домене), UBU01 (10.10.10.30, SSH, `adm.student`), FS01 (10.10.10.20, файлы), ASTRA01 (10.10.10.31).
- На UBU01 уже стоит Zabbix-сервер из L1 №51 (временно, через apt) и агенты на DC01 и WIN11-CL01. **В этом уроке мы переустанавливаем Zabbix начисто** — потому что в L1 №51 ставили «чтобы было», а сейчас нужна рабочая конфигурация с шаблонами и триггерами. Старую установку сносим.
- На DC01 и WIN11-CL01 — права локального администратора (`adm.student`).
- На хосте открыт `C:\Lab\vektor\stand-log.md`.

### Снапшот

На хосте, при выключенных ВМ (или через `vmrun` с `-T ws`):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-089
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-089
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-089
```

WIN11-CL01 зашифрована (vTPM), поэтому `-vp`. Если снапшот делаете через GUI VMware — просто «Snapshot → Take snapshot», имя `before-l2-089`.

### Шаги

1. **UBU01: снести старый Zabbix из L1 №51.**

    ```bash
    sudo systemctl stop zabbix-server zabbix-agent apache2 2>/dev/null
    sudo apt purge -y 'zabbix-*'
    sudo mysql -uroot -e "DROP DATABASE IF EXISTS zabbix; DROP USER IF EXISTS 'zabbix'@'localhost';"
    ```

    Ожидаемо: пакеты удалены, БД пустая. Если `apt purge` ругается на отсутствующие пакеты — не страшно, значит их уже нет.

2. **UBU01: подключить репозиторий Zabbix 7.0 LTS и поставить пакеты.**

    ```bash
    wget https://repo.zabbix.com/zabbix/7.0/ubuntu/pool/main/z/zabbix-release/zabbix-release_latest_7.0+ubuntu24.04_all.deb
    sudo dpkg -i zabbix-release_latest_7.0+ubuntu24.04_all.deb
    sudo apt update
    sudo apt install -y zabbix-server-mysql zabbix-frontend-php zabbix-apache-conf zabbix-sql-scripts zabbix-agent mariadb-server
    ```

    Ожидаемо: `apt` завершится без ошибок, `dpkg -l | grep zabbix` покажет 5–6 пакетов.

3. **UBU01: создать БД и импортировать схему** (команды из раздела 4, пункты 2–3).

    Ожидаемо: `mysql -uzabbix -p zabbix -e "SHOW TABLES;" | wc -l` вернёт число больше 100.

4. **UBU01: прописать пароль БД и запустить службы.**

    ```bash
    sudo sed -i 's/^# DBPassword=.*/DBPassword=Lab#2026-vektor/' /etc/zabbix/zabbix_server.conf
    sudo systemctl restart zabbix-server zabbix-agent apache2
    sudo systemctl enable zabbix-server zabbix-agent apache2
    sudo ss -tlnp | grep -E '10050|10051|:80'
    ```

    Ожидаемо: три строки в `ss`. `journalctl -u zabbix-server -n 20` — без ошибок, в конце «server #0 started».

5. **Хост: открыть `http://10.10.10.30/zabbix/`, войти `Admin`/`zabbix`, сменить пароль на `Lab#2026-vektor`.**

    Ожидаемо: попадаете на дашборд «Global view», вверху зелёная плашка «Zabbix server is running».

6. **DC01: установить Zabbix Agent** (команда из раздела 4, пункт 6, `HOSTNAME=DC01`). Проверить: `Get-Service 'Zabbix Agent'` — `Running`; `Get-NetFirewallRule -DisplayName 'Zabbix Agent 10050'` — `Enabled: True`.

7. **WIN11-CL01: установить Zabbix Agent** тем же MSI с `HOSTNAME=WIN11-CL01`, добавить правило брандмауэра.

8. **UBU01: проверить агентов вручную.**

    ```bash
    sudo apt install -y zabbix-get
    zabbix_get -s 10.10.10.10 -p 10050 -k "system.cpu.load[percpu,avg5]"
    zabbix_get -s 10.10.10.51 -p 10050 -k "system.cpu.load[percpu,avg5]"
    ```

    Ожидаемо: два числа (например, `0.0234` и `0.0156`). Если `timeout` — брандмауэр; если `Connection refused` — служба.

9. **UI: добавить хосты DC01 и WIN11-CL01** (раздел 4, пункт 7). Шаблон `Windows by Zabbix agent` для обоих. Через 2 минуты **Monitoring → Latest data** — есть значения.

10. **UI: добавить хост UBU01** (Zabbix сам себя тоже должен мониторить). Интерфейс Agent, IP `127.0.0.1` или `10.10.10.30`, шаблон `Linux by Zabbix agent`.

11. **UI: создать триггер на диск DC01** (раздел 4, пункт 9). Проверить в **Monitoring → Problems** — пока пусто (диск не забит).

12. **UI: настроить Telegram-уведомление** (раздел 4, пункт 10). Проверить кнопкой «Test» в media type — сообщение приходит в чат.

13. **UI: собрать дашборд** с виджетами `Problems`, `Graph` CPU DC01, `Graph` свободно на C: DC01.

14. **Записать в `stand-log.md`:** «L2 №89: Zabbix 7.0 LTS переустановлен на UBU01 (MariaDB, Apache, frontend). Агенты: DC01, WIN11-CL01, UBU01. Шаблоны Windows by Zabbix agent / Linux by Zabbix agent. Триггер DC01 C: free < 10%. Telegram-уведомление на Admin. Дашборд "Vektor L2"».

### Проверка

- [ ] `http://10.10.10.30/zabbix/` открывается, вход `Admin`/`Lab#2026-vektor`.
- [ ] `sudo systemctl status zabbix-server` — `active (running)`.
- [ ] `zabbix_get -s 10.10.10.10 -p 10050 -k "system.cpu.load[percpu,avg5]"` возвращает число.
- [ ] `zabbix_get -s 10.10.10.51 -p 10050 -k "system.cpu.load[percpu,avg5]"` возвращает число.
- [ ] В **Monitoring → Hosts** DC01, WIN11-CL01, UBU01 — зелёные `ZBX`.
- [ ] В **Monitoring → Latest data** по DC01 есть `CPU utilization`, `Memory utilization`, `Free disk space on C:`.
- [ ] Триггер `DC01: C: free < 10%` существует в списке триггеров хоста.
- [ ] Кнопка «Test» в Telegram media type доставляет сообщение.
- [ ] Дашборд «Vektor L2» сохранён и открывается.

### Сломай и почини

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02
> **Что написала:** «С утра не открывается `\\FS01\HR`, а у Иванова `\\FS01\Buh` открывается. У меня одной так?»
> **Срочность:** средняя.

**Как воспроизвести поломку.** На FS01 (10.10.10.20) от `adm.student`:

```powershell
# Забиваем диск C: мусорным файлом (только на стенде!)
fsutil file createnew C:\fill.tmp 5000000000
```

Это создаст файл ~5 ГБ. Если на C: FS01 свободно меньше 5 ГБ — команда упадёт с «Not enough space»; тогда создайте файл поменьше (`2000000000`). Цель — довести свободное место до < 10%. Проверить: `Get-PSDrive C` — колонка `Free`.

**Диагностика.**

1. Открываете Zabbix → **Monitoring → Problems**. Ожидаемо: строка `FS01: C: free < 10%` со severity Warning, время начала — когда файл создан. **Но FS01 у нас не в мониторинге!** Значит, триггер не сработает — и это первый урок: мониторить надо всё, что критично. Добавляем FS01 в Zabbix (шаг 9 лабораторной, `HOSTNAME=FS01`, шаблон `Windows by Zabbix agent`), ждём 2 минуты — триггер появляется.

2. Смотрим **Latest data** по FS01: `Free disk space on C:` — например, `4.2G` (или `8%`). Подтверждаем причину.

3. Проверяем, что это не сеть: с WIN11-CL01 `ping 10.10.10.20` — отвечает; `Test-NetConnection FS01 -Port 445` — `TcpTestSucceeded: True`. Значит, сеть в порядке, проблема — диск.

4. Смотрим, что занимает место: на FS01 `Get-ChildItem C:\ -Recurse -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 5 FullName, Length`. Находим `C:\fill.tmp` (5 ГБ).

**Решение.** Удаляем `C:\fill.tmp` на FS01. Через 1–2 минуты триггер в Zabbix переходит в OK (или исчезает из Problems). Петрова проверяет `\\FS01\HR` — открывается.

**Ответ пользователю:** «Мария, проблема была на файловом сервере: закончилось место на системном диске, из-за этого служба перестала отдавать вашу папку. Место освободили, доступ восстановлен. Причина — временный файл, оставшийся от ночной задачи; мы её поправим, чтобы больше не забивала диск. Если снова увидите ошибку — сразу пишите, у нас теперь настроен мониторинг, увидим раньше вас».

**Закрытие заявки:** категория «Файловый сервер / диск», решение «освобождено место, добавлен триггер на FS01», root cause «временный файл от задачи, нет ротации», preventive action «добавить FS01 в Zabbix, настроить триггер на < 15% заранее, почистить задачу».

### Что изменилось на стенде

- UBU01: Zabbix 7.0 LTS переустановлен начисто (MariaDB, Apache, frontend, server, agent). Старая установка из L1 №51 удалена.
- DC01: установлен Zabbix Agent, служба `Zabbix Agent`, правило брандмауэра TCP 10050.
- WIN11-CL01: установлен Zabbix Agent, служба `Zabbix Agent`, правило брандмауэра TCP 10050.
- FS01: установлен Zabbix Agent (в разделе «Сломай и почини»), правило брандмауэра TCP 10050.
- Zabbix UI: хосты DC01, WIN11-CL01, UBU01, FS01; шаблоны `Windows by Zabbix agent`, `Linux by Zabbix agent`; триггер `DC01: C: free < 10%`; Telegram media type; action «Notify Admin on Warning+»; дашборд «Vektor L2».
- Пароль `Admin` в Zabbix изменён на `Lab#2026-vektor`.

### Откат

Через VMware GUI: правый клик по ВМ → Snapshot Manager → выбрать `before-l2-089` → Revert. Или через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-089
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-089
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-089
```

После отката Zabbix на UBU01 вернётся в состояние L1 №51 (старая установка), агенты на DC01 и WIN11-CL01 останутся (они были в L1 №51). FS01 вернётся без агента.

## 6. Ошибки новичков и безопасность

1. **Ставят Zabbix на тот же сервер, что и БД, и фронтенд, и агент — на боевом.** На стенде это нормально (UBU01 — учебная), в бою — разделяют: сервер отдельно, БД отдельно (или хотя бы на быстром диске), фронтенд за реверс-прокси. Иначе при падении БД вы теряете и мониторинг, и данные.
2. **Оставляют пароль `Admin`/`zabbix`.** Через 10 минут после установки в интернете появятся сканеры, которые его знают. В бою — сменить в первый час, завести личную учётку, `Admin` — только для аварий.
3. **Не открывают порт 10050 в брандмауэре Windows.** Агент стоит, служба работает, а Zabbix видит «нет данных». Всегда проверяйте `zabbix_get` с сервера — это самый быстрый тест.
4. **Ставят шаблон, но не проверяют, что item'ы собираются.** Шаблон `Windows by Zabbix agent` содержит 60+ item'ов; часть может быть `Not supported` (например, если у агента нет прав на WMI). Смотрите **Monitoring → Latest data** с фильтром «Not supported» — это ваши будущие дыры в мониторинге.
5. **Настраивают триггеры «на всё».** 200 триггеров severity `Information` — и вы перестаёте читать уведомления. В бою — только `Warning` и выше в Telegram, остальное — на дашборд.
6. **Забывают про `nodata`.** Если агент упал, item'ы просто перестают обновляться, и вы этого не видите. Триггер `nodata(/DC01/...,5m)=1` — обязательный для критичных хостов.
7. **Мониторят только серверы, не сеть.** Коммутатор, который лёг, — это 50 человек без сети. SNMP-мониторинг сети — обязательная часть, даже если на стенде его пока нет.
8. **Не документируют, что мониторится.** Через полгода вы не вспомните, почему триггер `DC01: C: free < 10%` стоит именно на 10%, а не на 15%. Всё — в runbook и в `stand-log.md`.

### Безопасность

- **Не ставьте Zabbix frontend в интернет без HTTPS и аутентификации.** На стенде `http://10.10.10.30/zabbix/` — только внутри VMnet8. В бою — TLS, отдельный vhost, ограничение по IP.
- **SNMP community `public` — только для теста.** В бою — SNMPv3 с авторизацией и шифрованием, иначе любой в сети прочитает конфигурацию коммутатора.
- **Telegram-бот — это секрет.** Токен бота = доступ к вашему чату. Храните в менеджере секретов (тема L2 №76), не в Git.
- **Zabbix-агент на Windows работает под LocalSystem** — у него широкие права. Ограничьте, с кем он может говорить (`SERVER=` в MSI), и не открывайте 10050 в интернет.
- **Пароль БД Zabbix** (`Lab#2026-vektor` на стенде) — в бою отдельный, длинный, в конфиге с правами `0600`.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем Zabbix отличается от Prometheus? Что бы вы выбрали для 50 серверов?»**

Ответ: «Zabbix — классический pull-мониторинг с агентом, БД (MySQL/PostgreSQL) и готовым веб-интерфейсом. Prometheus — pull по HTTP `/metrics`, time-series БД, язык запросов PromQL, но без готового UI (Grafana отдельно). Для 50 серверов и команды без опыта с PromQL я бы выбрал Zabbix: быстрее старт, готовые шаблоны под Windows и Linux, меньше порог входа. Prometheus — когда есть Kubernetes и нужна гибкая агрегация. На стенде я ставил Zabbix на Ubuntu 24.04, подключал агентов на Windows Server 2022 и Windows 11, настраивал триггеры и Telegram-уведомления».

*Что хочет услышать интервьюер:* понимание, что инструмент выбирают под задачу, а не «потому что модно». *Красный флаг:* «Prometheus лучше, потому что Google».

**Вопрос 2. «Как вы мониторите Windows-сервер? Что именно проверяете?»**

Ответ: «Ставлю Zabbix Agent на Windows, открываю TCP 10050 в брандмауэре, привязываю шаблон `Windows by Zabbix agent`. Из коробки получаю CPU, память, диски, сеть, службы. Дополнительно настраиваю триггеры на: свободное место на системном диске < 10%, служба LanmanServer не running, очередь печати, событие 4740 (блокировка учётки) в Security-логе, `nodata` 5 минут. Проверяю через `zabbix_get` с сервера — это быстрый тест, что агент отвечает».

*Что хочет услышать:* конкретные метрики, а не «всё подряд». *Красный флаг:* «мониторю только CPU».

**Вопрос 3. «Триггер сработал ночью, вы спите. Что происходит?»**

Ответ: «Срабатывает action: severity Warning и выше → уведомление в Telegram дежурному. В уведомлении — имя хоста, имя триггера, время, ссылка на график. Дежурный по runbook решает: разбудить L2 или подождать до утра. Если триггер `nodata` — значит, агент или сервер недоступен, это всегда будит. Если `Information` — копится на дашборде, утром разбираем. На стенде я настраивал Telegram media type и action на severity ≥ Warning».

*Что хочет услышать:* понимание эскалации и того, что не все триггеры одинаково срочны. *Красный флаг:* «все уведомления будят».

**Вопрос 4. «Пользователь говорит, что сервер недоступен. Ваши действия?»**

Ответ: «Сначала Zabbix: хост зелёный? Агент отвечает? Если `nodata` — проблема на сервере или сети, иду на сервер. Если зелёный — проблема на клиенте, иду к пользователю. Дальше по цепочке: ping, `Test-NetConnection` на порт, `zabbix_get` вручную, журнал на сервере. Zabbix экономит первые 5 минут диагностики — сразу видно, куда идти».

*Что хочет услышать:* что мониторинг — первый шаг диагностики, а не «пойду пинговать». *Красный флаг:* «сразу перезагружаю сервер».

**Вопрос 5. «Как добавить новый сервер в мониторинг?»**

Ответ: «Три шага: (1) поставить агент на сервер, открыть 10050, указать `SERVER=` с адресом Zabbix; (2) в UI создать хост, указать IP, привязать шаблон; (3) проверить `zabbix_get` с сервера и `Monitoring → Latest data`. Если item'ы `Not supported` — смотреть, какие именно, и почему (права, WMI, отсутствующая утилита). Всё это — в runbook, чтобы коллега повторил».

*Что хочет услышать:* что процесс повторяемый и документированный. *Красный флаг:* «просто добавляю хост и всё».

## 8. Источники (официальная документация)

- **Zabbix Documentation** — домен `zabbix.com`, раздел «Documentation» → «Zabbix 7.0» → «Installation» → «Requirements» и «Installation from packages» (поиск: `zabbix 7.0 ubuntu 24.04 install`).
- **Zabbix Documentation** — раздел «Configuration» → «Hosts», «Templates», «Triggers», «Actions», «Media types» (поиск: `zabbix trigger expression syntax`).
- **Zabbix Documentation** — раздел «Configuration» → «Items» → «Zabbix agent» (поиск: `zabbix agent item keys windows`).
- **Zabbix Documentation** — раздел «Configuration» → «Templates» → «Windows by Zabbix agent» (поиск: `zabbix windows by zabbix agent template`).
- **Zabbix Documentation** — раздел «Configuration» → «Media types» → «Telegram» (поиск: `zabbix telegram media type setup`).
- **Zabbix Documentation** — раздел «Configuration» → «Triggers» → «Expression syntax» (поиск: `zabbix trigger functions last nodata`).
- **Zabbix Documentation** — раздел «Installation» → «Zabbix agent on Windows» (поиск: `zabbix agent windows msi install`).
- **Zabbix Documentation** — раздел «Configuration» → «SNMP» (поиск: `zabbix snmp monitoring network devices`).
- **Zabbix Documentation** — раздел «Best practices» → «Monitoring Windows» [ПРОВЕРИТЬ точное название раздела в вашей версии].
- **MariaDB Documentation** — домен `mariadb.com`, раздел «SQL Statements» → «CREATE DATABASE» (поиск: `mariadb create database utf8mb4`).
