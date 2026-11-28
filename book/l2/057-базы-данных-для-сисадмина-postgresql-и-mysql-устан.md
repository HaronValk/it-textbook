# Базы данных для сисадмина: PostgreSQL и MySQL — установка, бэкапы, пользователи, мониторинг

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, вторник, 09:40. От: Иван Иванов (бухгалтерия). ВМ: UBU01. Текст: «Здравствуйте! Вчера вечером наш тестовый сервис на UBU01 перестал открываться, в браузере пишет "502 Bad Gateway". Нам к обеду нужно показать отчёт, помогите, пожалуйста». Срочность: высокая.

Сисадмин L2 видит 502 от nginx — это значит, что веб-сервер жив, а бэкенд за ним (PHP, Python, что угодно) не отвечает. А бэкенд в 90% случаев падает не сам по себе, а потому что не может достучаться до базы данных. И вот тут начинается работа с PostgreSQL или MySQL: проверить, что служба запущена, что диск не переполнен, что пользователь БД не заблокирован, что бэкап вчерашний есть и восстанавливается.

В реальной работе сисадмин L2 не пишет SQL-запросы для бизнес-логики — этим занимаются разработчики и DBA. Но он отвечает за то, чтобы СУБД (система управления базами данных) была установлена, обновлена, бэкапилась, не жрала всю память и не открывала порт 5432 в интернет. В Москве почти в любой вакансии L2/сисадмина в требованиях стоит «опыт администрирования PostgreSQL или MySQL». После этой главы ты сможешь поставить обе СУБД на UBU01, создать пользователя и базу, снять логический бэкап и восстановить его, посмотреть, кто ест соединения и почему база тормозит.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

СУБД — это серверный процесс, который слушает сетевой порт и обслуживает клиентов по своему протоколу. Клиент подключается, аутентифицируется, отправляет запрос, получает результат. Всё остальное — детали.

**PostgreSQL** — процесс-«почтальон» (postmaster) принимает соединение и на каждое порождает отдельный процесс-бэкенд. Порт по умолчанию **5432**. Файлы: конфиг `/etc/postgresql/<версия>/main/postgresql.conf` и `pg_hba.conf` (правила аутентификации), данные в `/var/lib/postgresql/<версия>/main/`. Логи по умолчанию пишутся в journald (смотришь через `journalctl -u postgresql`). Утилиты: `psql` (клиент), `pg_dump`/`pg_dumpall` (логический бэкап), `pg_restore`, `pg_basebackup` (физический бэкап).

**MySQL** (и его форк MariaDB) — один процесс `mysqld` с пулом потоков на соединения. Порт по умолчанию **3306**. Конфиг `/etc/mysql/mysql.conf.d/mysqld.cnf` (в MariaDB — `/etc/mysql/mariadb.conf.d/50-server.cnf`), данные в `/var/lib/mysql/`, логи в `/var/log/mysql/error.log`. Утилиты: `mysql` (клиент), `mysqldump` (логический бэкап), `mysqladmin` (администрирование).

Схема взаимодействия:

```text
   Клиент (psql / mysql / приложение)
              │
              │ TCP 5432 (PostgreSQL)  или  3306 (MySQL)
              ▼
   ┌──────────────────────────────┐
   │  Сервер СУБД на UBU01        │
   │  ┌────────────┐              │
   │  │ postmaster │──► backend 1 │  ← отдельный процесс на соединение
   │  │  (PG)      │──► backend 2 │
   │  └────────────┘              │
   │  ┌────────────┐              │
   │  │  mysqld    │──► thread 1  │  ← поток в одном процессе
   │  │  (MySQL)   │──► thread 2  │
   │  └────────────┘              │
   └──────────────┬───────────────┘
                  │
                  ▼
        /var/lib/postgresql/...  или  /var/lib/mysql/
        (файлы данных на диске)
```

Ключевое различие для сисадмина: PostgreSQL на каждое соединение плодит процесс — при 500 соединениях будет 500 процессов, и это нормально, но память надо считать. MySQL — потоки в одном процессе, память считается иначе. Обе СУБД держат в памяти кэш (shared_buffers у PG, innodb_buffer_pool_size у MySQL) — если этот кэш больше, чем есть RAM, начнётся своп и всё встанет.

Ещё важное: **аутентификация**. У PostgreSQL она настраивается в `pg_hba.conf` — можно разрешить подключение только с localhost по паролю, или всем по паролю, или вообще без пароля (последнее — только для стенда). У MySQL пользователь — это пара `'user'@'host'`, то есть `'app'@'localhost'` и `'app'@'10.10.10.%'` — это разные учётки с разными правами. Это частая причина «а я же пароль правильный ввожу».

## 3. Аналогия из жизни

Представь библиотеку. PostgreSQL — это библиотека, где на каждого посетителя выделяют отдельного библиотекаря: пришёл читатель — библиотекарь встаёт и ведёт его по стеллажам. Удобно, читателей можно обслуживать параллельно, но если пришло 500 человек — нужно 500 библиотекарей, и зарплатный фонд (память) растёт линейно. MySQL — это один библиотекарь за стойкой, который быстро переключается между посетителями: пока один ищет книгу на полке, второй уже задаёт вопрос. Экономичнее по людям, но если один посетитель задал очень сложный вопрос — остальные ждут.

`pg_dump` и `mysqldump` — это фотоснимок каталога: ты фотографируешь все полки и содержимое, а потом по фотографии можешь восстановить библиотеку в другом здании. `pg_basebackup` — это вывоз всей библиотеки вместе со зданием (физическая копия файлов).

Аналогия перестаёт работать, когда речь заходит о транзакциях и блокировках: в библиотеке два читателя могут взять одну книгу и ничего страшного, а в БД два процесса, меняющие одну строку, — это отдельная наука.

## 4. Практика и команды

Все команды — на UBU01 (Ubuntu Server 24.04, `adm.student` с sudo). Пакеты ставим из штатных репозиториев Ubuntu. Если зеркала из РФ недоступны — используй зеркало своего провайдера или официальное зеркало Ubuntu `[ПРОВЕРИТЬ актуальность зеркала в твоём регионе]`.

**1. Установка PostgreSQL и MySQL/MariaDB.**

```bash
sudo apt update
sudo apt install -y postgresql postgresql-client
sudo apt install -y mysql-server
```

На Ubuntu 24.04 пакет `mysql-server` — это MySQL 8.0 из репозитория Ubuntu `[ПРОВЕРИТЬ точную версию в твоём зеркале]`. Если хочешь MariaDB (полностью свободный форк, часто используется в РФ), ставь `mariadb-server` вместо `mysql-server` — команды почти идентичны. После установки обе службы стартуют автоматически.

**2. Проверка, что службы живы и слушают порты.**

```bash
systemctl status postgresql --no-pager
systemctl status mysql --no-pager
sudo ss -tlnp | grep -E '5432|3306'
```

`ss -tlnp` — слушающие TCP-сокеты с процессами. Ожидаемо увидишь `127.0.0.1:5432` и `127.0.0.1:3306` — по умолчанию обе СУБД слушают только localhost, что правильно. Если увидишь `0.0.0.0:5432` — это тревожный звонок, база открыта наружу.

**3. Вход в PostgreSQL под системным пользователем `postgres`.**

```bash
sudo -u postgres psql
```

`sudo -u postgres` — выполнить от имени системного пользователя `postgres`, который создаётся при установке. Внутри `psql` увидишь приглашение `postgres=#`. Выход — `\q`. Список баз — `\l`, список пользователей — `\du`, список таблиц текущей базы — `\dt`.

**4. Создание пользователя и базы в PostgreSQL.**

```sql
CREATE USER app_vektor WITH PASSWORD 'Lab#2026-vektor';
CREATE DATABASE vektor_app OWNER app_vektor;
GRANT ALL PRIVILEGES ON DATABASE vektor_app TO app_vektor;
```

Пароль — учебный, на стенде. В боевой среде пароль БД хранится в секрет-хранилище, а не в истории bash и не в git.

**5. Вход в MySQL как root и создание пользователя.**

```bash
sudo mysql
```

На Ubuntu 24.04 root в MySQL по умолчанию аутентифицируется через `auth_socket` — то есть системный root заходит без пароля. Внутри:

```sql
CREATE DATABASE vektor_app;
CREATE USER 'app_vektor'@'localhost' IDENTIFIED BY 'Lab#2026-vektor';
GRANT ALL PRIVILEGES ON vektor_app.* TO 'app_vektor'@'localhost';
FLUSH PRIVILEGES;
```

`FLUSH PRIVILEGES` — перечитать таблицы привилегий. `'app_vektor'@'localhost'` — учётка только для локальных подключений. Если приложение ходит с другого хоста, нужна отдельная учётка `'app_vektor'@'10.10.10.%'`.

**6. Логический бэкап PostgreSQL.**

```bash
sudo -u postgres pg_dump -Fc -d vektor_app -f /tmp/vektor_app.dump
ls -lh /tmp/vektor_app.dump
```

`-Fc` — формат custom (сжатый, восстанавливается через `pg_restore`), `-d` — база, `-f` — файл. Для всех баз сразу — `pg_dumpall -f /tmp/all.sql`. Восстановление:

```bash
sudo -u postgres createdb vektor_app_restore
sudo -u postgres pg_restore -d vektor_app_restore /tmp/vektor_app.dump
```

**7. Логический бэкап MySQL.**

```bash
sudo mysqldump --single-transaction --routines --triggers vektor_app > /tmp/vektor_app.sql
ls -lh /tmp/vektor_app.sql
```

`--single-transaction` — снять консистентный снимок без блокировки таблиц (работает для InnoDB). Восстановление:

```bash
sudo mysql -e "CREATE DATABASE vektor_app_restore;"
sudo mysql vektor_app_restore < /tmp/vektor_app.sql
```

**8. Просмотр активных соединений и «тяжёлых» запросов.**

PostgreSQL:

```sql
SELECT pid, usename, state, query_start, left(query, 60) AS q
FROM pg_stat_activity WHERE state <> 'idle' ORDER BY query_start;
```

MySQL:

```sql
SHOW PROCESSLIST;
SELECT * FROM information_schema.processlist WHERE command <> 'Sleep';
```

Смотришь, кто висит в состоянии `active`/`Query` дольше нескольких минут — это кандидат на «убить» (`SELECT pg_terminate_backend(pid);` или `KILL <id>;`) и разобраться с разработчиком.

**9. Размер баз и таблиц.**

PostgreSQL:

```sql
SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database ORDER BY pg_database_size(datname) DESC;
```

MySQL:

```sql
SELECT table_schema, ROUND(SUM(data_length+index_length)/1024/1024, 1) AS mb
FROM information_schema.tables GROUP BY table_schema ORDER BY mb DESC;
```

Это нужно, чтобы понять, куда уходит место на диске и не пора ли расширять раздел.

**10. Логи и журналы.**

```bash
sudo journalctl -u postgresql --since "1 hour ago" --no-pager
sudo tail -n 50 /var/log/mysql/error.log
```

PostgreSQL в стандартной установке Ubuntu пишет в journald, MySQL — в файл. При проблемах со стартом смотришь именно сюда: «could not bind to address», «permission denied», «out of memory».

**11. Проверка, что бэкап реально восстанавливается.**

```bash
sudo -u postgres psql -d vektor_app_restore -c "\dt"
sudo mysql -e "SHOW TABLES FROM vektor_app_restore;"
```

Бэкап без проверки восстановления — это не бэкап, а надежда. Это правило номер один в работе с БД.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- UBU01 (Ubuntu Server 24.04, 10.10.10.30) — работает, SSH доступен, `adm.student` с sudo.
- WIN11-CL01 (10.10.10.51, DHCP) — работает, домен `corp.vektor.lab` есть (L1 №42–44), учётка `ivanov` доменная.
- DC01 (10.10.10.10) — работает, AD и DNS в порядке.
- Домен и учётки из L1 №42–44 уже есть. Веб-сервер nginx на UBU01 уже стоит (L2 №56).
- PostgreSQL и MySQL на UBU01 ещё не установлены.

### Снапшот

В VMware Workstation на UBU01: правый клик → Snapshot → Take Snapshot, имя `before-l2-057`. На WIN11-CL01 тоже сними снапшот с тем же именем — пригодится, если будем ломать что-то на клиенте.

### Шаги

1. **На UBU01 — установить PostgreSQL и MySQL.**

    ```bash
    sudo apt update
    sudo apt install -y postgresql postgresql-client mysql-server
    ```

    Ожидаемо: обе службы стартуют, `systemctl status postgresql` и `systemctl status mysql` показывают `active (running)`.

2. **Проверить порты.**

    ```bash
    sudo ss -tlnp | grep -E '5432|3306'
    ```

    Ожидаемо: `127.0.0.1:5432` и `127.0.0.1:3306`. Если видишь `0.0.0.0` — остановись и разберись, почему.

3. **Создать пользователя и базу в PostgreSQL.**

    ```bash
    sudo -u postgres psql
    ```

    Внутри:

    ```sql
    CREATE USER app_vektor WITH PASSWORD 'Lab#2026-vektor';
    CREATE DATABASE vektor_app OWNER app_vektor;
    \q
    ```

    Ожидаемо: `CREATE ROLE`, `CREATE DATABASE`.

4. **Создать пользователя и базу в MySQL.**

    ```bash
    sudo mysql
    ```

    Внутри:

    ```sql
    CREATE DATABASE vektor_app;
    CREATE USER 'app_vektor'@'localhost' IDENTIFIED BY 'Lab#2026-vektor';
    GRANT ALL PRIVILEGES ON vektor_app.* TO 'app_vektor'@'localhost';
    FLUSH PRIVILEGES;
    \q
    ```

    Ожидаемо: `Query OK` на каждой команде.

5. **Создать тестовую таблицу в обеих базах и вставить пару строк.**

    PostgreSQL:

    ```bash
    sudo -u postgres psql -d vektor_app -c "CREATE TABLE t(id serial primary key, note text); INSERT INTO t(note) VALUES ('hello'),('world');"
    ```

    MySQL:

    ```bash
    sudo mysql vektor_app -e "CREATE TABLE t(id INT AUTO_INCREMENT PRIMARY KEY, note VARCHAR(64)); INSERT INTO t(note) VALUES ('hello'),('world');"
    ```

    Ожидаемо: `CREATE TABLE`, `INSERT 0 2` (PG) и `Query OK, 2 rows affected` (MySQL).

6. **Снять логические бэкапы.**

    ```bash
    sudo -u postgres pg_dump -Fc -d vektor_app -f /tmp/vektor_app.dump
    sudo mysqldump --single-transaction vektor_app > /tmp/vektor_app.sql
    ls -lh /tmp/vektor_app.dump /tmp/vektor_app.sql
    ```

    Ожидаемо: два файла, размер — единицы килобайт.

7. **Восстановить бэкапы в новые базы и проверить данные.**

    ```bash
    sudo -u postgres createdb vektor_app_restore
    sudo -u postgres pg_restore -d vektor_app_restore /tmp/vektor_app.dump
    sudo -u postgres psql -d vektor_app_restore -c "SELECT * FROM t;"

    sudo mysql -e "CREATE DATABASE vektor_app_restore;"
    sudo mysql vektor_app_restore < /tmp/vektor_app.sql
    sudo mysql vektor_app_restore -e "SELECT * FROM t;"
    ```

    Ожидаемо: в обеих восстановленных базах две строки `hello` и `world`.

8. **Посмотреть активные соединения и размер баз.**

    ```bash
    sudo -u postgres psql -c "SELECT pid, usename, state, left(query,40) FROM pg_stat_activity WHERE state <> 'idle';"
    sudo -u postgres psql -c "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database ORDER BY 2 DESC;"
    sudo mysql -e "SHOW PROCESSLIST;"
    sudo mysql -e "SELECT table_schema, ROUND(SUM(data_length+index_length)/1024/1024,1) AS mb FROM information_schema.tables GROUP BY table_schema;"
    ```

    Ожидаемо: несколько строк, размеры баз — единицы мегабайт.

9. **Проверить логи.**

    ```bash
    sudo journalctl -u postgresql --since "10 min ago" --no-pager | tail -n 20
    sudo tail -n 20 /var/log/mysql/error.log
    ```

    Ожидаемо: сообщения о старте, никаких `FATAL`/`ERROR` после старта.

10. **Записать в `C:\Lab\vektor\stand-log.md`** (на хосте): «L2 №57 — на UBU01 установлены PostgreSQL и MySQL, созданы пользователи `app_vektor` и базы `vektor_app`, `vektor_app_restore`; бэкапы в `/tmp/vektor_app.dump` и `/tmp/vektor_app.sql`».

### Проверка

- [ ] `systemctl status postgresql` и `systemctl status mysql` — `active (running)`.
- [ ] `ss -tlnp` показывает `127.0.0.1:5432` и `127.0.0.1:3306`, не `0.0.0.0`.
- [ ] В PostgreSQL есть пользователь `app_vektor` и база `vektor_app`.
- [ ] В MySQL есть пользователь `'app_vektor'@'localhost'` и база `vektor_app`.
- [ ] Оба бэкапа сняты и успешно восстановлены в `vektor_app_restore`.
- [ ] В `pg_stat_activity` и `SHOW PROCESSLIST` видны только твои сессии.
- [ ] В логах нет `FATAL`/`ERROR` после старта.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка.** Пользователь: Иван Иванов (бухгалтерия). ВМ: UBU01. Что написал: «После обеда наш тестовый сервис на UBU01 перестал открываться, в браузере 502 Bad Gateway. Вчера работало. Срочно, отчёт к 17:00». Срочность: высокая.

**Как воспроизвести поломку.** На UBU01:

```bash
sudo systemctl stop postgresql
```

Сервис на UBU01 (nginx + бэкенд, который ходит в PostgreSQL) перестаёт получать ответ от БД и отдаёт 502. Это ровно то, что видит пользователь.

**Диагностика по шагам.**

1. На UBU01 проверить, что nginx жив: `systemctl status nginx` — `active`. Значит, проблема не в веб-сервере.
2. Проверить, что бэкенд-приложение живо: `systemctl status <имя-сервиса>` (тот, что ставили в L2 №56) — тоже `active`. Значит, проблема глубже.
3. Проверить порт БД: `sudo ss -tlnp | grep 5432` — пусто. Порт не слушается.
4. Проверить службу: `systemctl status postgresql` — `inactive (dead)`.
5. Посмотреть логи: `sudo journalctl -u postgresql --since "1 hour ago" --no-pager | tail -n 30` — видно, что служба была остановлена вручную (`Stopped PostgreSQL`), а не упала сама.
6. Спросить у Ивана, не делал ли он чего-нибудь на сервере — обычно ответ «нет», но иногда выясняется, что кто-то из разработчиков «перезагружал для теста».

**Решение.**

```bash
sudo systemctl start postgresql
sudo systemctl status postgresql --no-pager
sudo ss -tlnp | grep 5432
```

Проверить, что сервис на UBU01 снова отвечает: `curl -I http://10.10.10.30/` — код 200 или 302.

**Ответ пользователю.** «Иван, добрый день. Причина 502 — остановленная служба PostgreSQL на UBU01. Служба запущена, сервис работает, проверьте, пожалуйста. Если повторится — напишите, разберёмся, кто её останавливает».

**Закрытие заявки.** Категория: «Служба БД остановлена». Решение: запуск службы. Root cause: ручная остановка (уточнить у разработчиков). Профилактика: включить автозапуск (`systemctl enable postgresql` — обычно уже включён), добавить в мониторинг проверку порта 5432.

### Что изменилось на стенде

- UBU01: установлены пакеты `postgresql`, `postgresql-client`, `mysql-server`.
- UBU01: запущены службы `postgresql` и `mysql`, слушают `127.0.0.1:5432` и `127.0.0.1:3306`.
- UBU01: в PostgreSQL создан пользователь `app_vektor`, базы `vektor_app`, `vektor_app_restore`.
- UBU01: в MySQL создан пользователь `'app_vektor'@'localhost'`, базы `vektor_app`, `vektor_app_restore`.
- UBU01: файлы бэкапов `/tmp/vektor_app.dump`, `/tmp/vektor_app.sql`.
- Запись в `C:\Lab\vektor\stand-log.md`.

### Откат

В VMware Workstation на UBU01: Snapshot Manager → выбрать `before-l2-057` → Revert. То же на WIN11-CL01, если там что-то менял. После отката UBU01 вернётся к состоянию «nginx стоит, СУБД нет».

## 6. Ошибки новичков и безопасность

1. **Открыть порт БД в интернет.** Ошибка: в `postgresql.conf` поменять `listen_addresses = '*'` и в `pg_hba.conf` поставить `host all all 0.0.0.0/0 md5`. К чему приводит: база доступна из интернета, боты за сутки подберут пароль и зашифруют данные (ransomware). Как правильно: слушать только `localhost` или конкретный внутренний адрес, доступ через VPN или bastion-хост, firewall на уровне сети.

2. **Хранить пароль root БД в git или в истории bash.** Ошибка: `mysql -uroot -pMyPass123` в скрипте. К чему приводит: пароль в `~/.bash_history`, в логах CI, в репозитории. Как правильно: `~/.my.cnf` с правами 600, `PGPASSWORD` через env из секрет-хранилища, `pgpass` файл.

3. **Считать, что бэкап есть, если файл создан.** Ошибка: `mysqldump` упал с ошибкой, но `>` создал пустой файл, а скрипт вернул 0. К чему приводит: при аварии восстанавливать нечего. Как правильно: проверять код возврата, размер файла, регулярно восстанавливать в тестовую базу.

4. **Дать приложению права суперпользователя.** Ошибка: `GRANT ALL ON *.* TO 'app'@'%' WITH GRANT OPTION`. К чему приводит: любая уязвимость в приложении = полный контроль над СУБД. Как правильно: минимальные права на конкретную базу, отдельный пользователь для миграций и для рантайма.

5. **Игнорировать `pg_hba.conf` и `mysql.user.host`.** Ошибка: «пароль правильный, а не пускает». К чему приводит: часы диагностики. Как правильно: помнить, что в MySQL `'app'@'localhost'` и `'app'@'10.10.10.%'` — разные учётки; в PostgreSQL порядок строк в `pg_hba.conf` определяет, какое правило сработает первым.

6. **Ставить `shared_buffers` = вся RAM.** Ошибка: «у нас 16 ГБ, поставлю 16 ГБ кэша». К чему приводит: OOM-killer убивает postgres, база падает. Как правильно: `shared_buffers` = 25% RAM, `innodb_buffer_pool_size` = 50–70% RAM, остальное — ОС и соединениям.

7. **Не настроить ротацию логов.** Ошибка: `log_min_duration_statement = 0` без ротации. К чему приводит: лог съедает диск, база падает. Как правильно: `logrotate` для файловых логов, `log_min_duration_statement = 1000` (логировать только медленные запросы).

8. **Удалять WAL/binlog «чтобы освободить место».** Ошибка: `rm /var/lib/postgresql/.../pg_wal/*`. К чему приводит: база не запускается, восстановление только из бэкапа. Как правильно: настраивать `archive_command` и `wal_keep_size`, чистить через штатные механизмы.

### Безопасность

В боевой среде нельзя: запускать СУБД от root (только от выделенного пользователя `postgres`/`mysql`), открывать порт в интернет без VPN, использовать пароли из примеров, хранить бэкапы на том же диске, что и данные (диск умрёт — умрут и данные, и бэкапы). Бэкапы БД содержат персональные данные — их надо шифровать и хранить по политике (152-ФЗ в РФ). На стенде мы используем учебный пароль `Lab#2026-vektor` и `/tmp` для бэкапов — в работе так нельзя.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем PostgreSQL отличается от MySQL с точки зрения администратора?**

Как задают: «Вот у нас есть выбор — PostgreSQL или MySQL. Что выберете и почему?»

Ответ: PostgreSQL — процесс на соединение, богаче типами данных, строже к SQL-стандарту, лучше с сложными запросами и аналитикой. MySQL/MariaDB — потоки в одном процессе, исторически проще в установке и репликации, очень распространён в веб-хостинге. Для сисадмина разница в эксплуатации: у PG конфиг в `pg_hba.conf` + `postgresql.conf`, логи в journald; у MySQL — `mysqld.cnf`, логи в файле. Бэкапы: `pg_dump`/`pg_restore` против `mysqldump`. Обе требуют настройки `shared_buffers`/`innodb_buffer_pool_size` под RAM.

Что хочет услышать интервьюер: что ты понимаешь архитектурную разницу и умеешь эксплуатировать обе, а не «PostgreSQL лучше, потому что модно».

Красный флаг: «MySQL — это устаревшая база, её надо заменить на PostgreSQL» без аргументов.

**Вопрос 2. Как вы делаете бэкап базы и как проверяете, что он восстанавливается?**

Как задают: «Расскажите про бэкапы БД. Как часто, куда, как проверяете?»

Ответ: логический бэкап (`pg_dump -Fc` / `mysqldump --single-transaction`) — раз в сутки по cron, в отдельное хранилище, не на тот же диск. Физический (`pg_basebackup` для PG, `xtrabackup` для MySQL — `[ПРОВЕРИТЬ]` актуальность) — для больших баз и point-in-time recovery. Проверка: раз в неделю автоматически восстанавливать в тестовую базу и сверять количество строк в ключевых таблицах. Бэкап без проверки восстановления — не бэкап.

Что хочет услышать интервьюер: что ты понимаешь разницу логического и физического бэкапа и что проверяешь восстановление.

Красный флаг: «Делаю mysqldump раз в месяц, всё нормально».

**Вопрос 3. Пользователь пишет «база тормозит». Ваши действия?**

Как задают: «Приложение жалуется на медленную БД. С чего начнёте?»

Ответ: сначала смотрю на ресурсы — `top`, `iostat`, `free -m`, не упирается ли в CPU/диск/память. Потом — активные сессии: `pg_stat_activity` или `SHOW PROCESSLIST`, ищу долгие запросы. Смотрю медленные запросы в логах (`log_min_duration_statement` / `slow_query_log`). Проверяю блокировки (`pg_locks` / `SHOW ENGINE INNODB STATUS`). Проверяю размер баз и не пора ли вакуумировать (`VACUUM` в PG, `OPTIMIZE TABLE` в MySQL). Дальше — к разработчику с конкретным запросом и планом (`EXPLAIN`).

Что хочет услышать интервьюер: системный подход, а не «перезагружу базу».

Красный флаг: «Сразу перезапускаю PostgreSQL».

**Вопрос 4. Как создать пользователя БД и почему `'app'@'localhost'` — не то же самое, что `'app'@'%'`?**

Как задают: «Создайте пользователя для приложения. Какие грабли?»

Ответ: в MySQL пользователь — это пара логин + хост, с которого он подключается. `'app'@'localhost'` пустит только с того же сервера, `'app'@'10.10.10.%'` — с подсети, `'app'@'%'` — отовсюду (опасно). Права выдаются на конкретную базу: `GRANT SELECT, INSERT, UPDATE, DELETE ON vektor_app.* TO 'app'@'10.10.10.%'`. В PostgreSQL пользователь один, а правила подключения — в `pg_hba.conf`, порядок строк важен.

Что хочет услышать интервьюер: что ты знаешь про модель доступа и не выдаёшь `ALL ON *.*`.

Красный флаг: «Создаю root и даю приложению его пароль».

**Вопрос 5. Что делать, если диск с базой заполнен на 100%?**

Как задают: «Кончилось место на диске с PostgreSQL. Ваши действия?»

Ответ: сначала освободить минимум — почистить старые логи (`journalctl --vacuum-size=...`, `logrotate`), старые бэкапы в `/tmp` или `/var/backups`. Проверить, не раздулся ли WAL (`pg_wal`) — если archive_command не настроен, WAL копится. Не удалять файлы из `pg_wal` руками. Если места мало — расширить раздел (LVM) или перенести данные на другой диск (`pg_basebackup` + смена `data_directory`). После — настроить мониторинг свободного места и алерт на 80%.

Что хочет услышать интервьюер: что ты не удаляешь файлы данных и WAL, а действуешь через штатные механизмы.

Красный флаг: «Удалю пару файлов из `/var/lib/postgresql`, чтобы освободить место».

## 8. Источники (официальная документация)

- PostgreSQL. Официальная документация: домен `postgresql.org`, раздел «Documentation» → «Backup and Restore», «Client Authentication», «Monitoring Database Activity». Поиск: `postgresql pg_dump pg_restore documentation`, `postgresql pg_hba.conf example`.
- MySQL. Официальная документация: домен `dev.mysql.com`, раздел «MySQL Documentation» → «Backup and Recovery», «Access Control and Account Management», «Server Administration». Поиск: `mysql mysqldump single-transaction documentation`, `mysql create user grant privileges`.
- MariaDB. Официальная документация: домен `mariadb.com`, раздел «Documentation» → «Backup and Restore», «SQL Statements». Поиск: `mariadb knowledge base mysqldump`.
- Ubuntu Server Guide. Домен `ubuntu.com`, раздел «Server» → «Databases». Поиск: `ubuntu server guide postgresql mysql`.
- DigitalOcean Community Tutorials (англоязычные, бесплатные): домен `digitalocean.com`, раздел «Community» → «Databases». Поиск: `how to install postgresql ubuntu 24.04`, `how to backup mysql database`. `[ПРОВЕРИТЬ актуальность статей под 24.04]`
