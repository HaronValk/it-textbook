# Централизованные логи: Graylog / ELK / Loki — развёртывание и анализ

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:14, срочность «высокая»:

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02
> **Что написала:** «С утра не могу войти в систему — пишет, что пароль неверный, хотя я его не меняла. Вчера всё работало. И ещё вчера вечером компьютер сам перезагрузился, я не нажимала. Помогите, у нас отчёт!»

Вы открываете WIN10-CL02, смотрите журнал безопасности — там пусто за ночь, потому что журнал перезаписался или потому что вы смотрите не тот журнал. Идёте на DC01 — там тысячи событий от всех пользователей домена. Ищете глазами «petrova» в Event Viewer, листаете, теряетесь. Через час выясняется, что кто-то из IT ночью менял GPO, а на клиенте слетела политика паролей. Но чтобы это увидеть, вам нужно было собрать события с трёх машин в одно место и найти их за минуту, а не за час.

Именно для этого и существуют **централизованные системы логирования** (centralized logging). Вместо того чтобы бегать по каждой ВМ и открывать Event Viewer или `journalctl`, вы настраиваете так, чтобы все машины сами отправляли свои логи на один сервер. Там они индексируются, и вы ищете по ним как в поисковике: «все события за ночь, где упоминается petrova», «все ошибки службы X за неделю», «кто логинился на DC01 в 03:00».

После этой главы вы будете уметь: понимать, чем отличаются три главных стека (Graylog, ELK, Loki) и когда какой брать; поднимать минимальный стек на существующей ВМ стенда; настраивать отправку логов с Windows и Linux; писать запросы для поиска корневой причины; и главное — не утонуть в объёме логов, а находить в них ответ.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Централизованное логирование — это конвейер из четырёх этапов. Понимание конвейера важнее знания конкретного продукта: все три стека устроены одинаково, отличаются деталями.

```text
[Источники логов]        [Сборщик/агент]      [Хранилище+индекс]     [Поиск/UI]
WIN11-CL01 (EventLog) ─┐
WIN10-CL02 (EventLog) ─┼─► агент/протокол ──► база с индексом ──► веб-интерфейс
DC01 (EventLog)       ─┤   (Winlogbeat,       (Elasticsearch,      (Kibana,
UBU01 (syslog)        ─┘    Filebeat,          OpenSearch,          Graylog,
                            Promtail,           Loki chunks)         Grafana)
                            rsyslog/syslog-ng)
```

**Этап 1. Источник.** На Windows это журналы событий (Application, System, Security), на Linux — `syslog`/`journald`. Логи бывают структурированные (поля: время, хост, пользователь, код события) и неструктурированные (просто строка текста).

**Этап 2. Транспорт.** Как лог попадает на сервер:
- **syslog** — старый протокол, UDP/514 (ненадёжно, без подтверждения) или TCP/514 (надёжнее). Linux умеет из коробки через `rsyslog`.
- **Beats** (Winlogbeat, Filebeat) — агенты Elastic, шлют по TCP на порт 5044 (Logstash) или 9200 (Elasticsearch).
- **Promtail** — агент Loki, читает файлы и `journald`, шлёт на HTTP-порт 3100.
- **GELF** (Graylog Extended Log Format) — формат Graylog, обычно UDP/12201 или TCP/12201.

**Этап 3. Хранилище и индекс.** Здесь ключевое различие стеков:
- **ELK** (Elasticsearch + Logstash + Kibana) — Elasticsearch хранит документы в инвертированном индексе, поиск по любому полю быстрый, но жрёт RAM и диск. С 2021 года лицензия изменилась (SSPL/Elastic License), поэтому в РФ часто берут форк **OpenSearch** (AWS, Apache 2.0).
- **Graylog** — надстройка над Elasticsearch/OpenSearch: сам он не хранит, а управляет потоками (streams), правилами разбора (extractors) и алертами. Удобнее для «просто собрать и искать», чем чистый ELK.
- **Loki** (Grafana Labs) — хранит только **индекс меток** (labels), а сам текст лога — в сжатых чанках. Поэтому дешёвый по ресурсам, но ищет только по меткам и подстроке, а не по произвольным полям. Идеален, если у вас уже есть Grafana.

**Этап 4. Поиск и UI.** Kibana (для ELK), веб-интерфейс Graylog (порт 9000), Grafana (для Loki, порт 3000). Здесь вы пишете запросы.

**Порты, которые надо помнить:**

| Сервис | Порт | Протокол |
|--------|------|----------|
| Elasticsearch / OpenSearch REST | 9200 | HTTP |
| Kibana | 5601 | HTTP |
| Graylog web | 9000 | HTTP |
| Graylog GELF input | 12201 | UDP/TCP |
| Logstash beats input | 5044 | TCP |
| Loki HTTP API | 3100 | HTTP |
| syslog | 514 | UDP/TCP |
| Grafana | 3000 | HTTP |

**Что важно для L2.** Централизованные логи — это не «поставить и забыть». Это три задачи эксплуатации: (1) чтобы логи доходили (сеть, агент, права), (2) чтобы они не переполнили диск (retention, ротация), (3) чтобы по ним можно было найти ответ (структура, поля, запросы). Большинство инцидентов с логами — это «агент отвалился» или «диск забился», а не «продукт сломался».

## 3. Аналогия из жизни

Представьте библиотеку. Раньше у каждого отдела была своя коробка с бумагами (локальные логи на каждой ВМ): чтобы что-то найти, надо было обойти все отделы и порыться в каждой коробке. Централизованное логирование — это единый архив с картотекой: все бумаги свозят в одно здание (сервер), раскладывают по полкам с ярлыками (индексы/метки), и вы приходите в читальный зал (веб-интерфейс) и просите: «все документы за 12 марта, где упомянута Петрова». Картотека (индекс) позволяет найти за секунды, а не перебирать коробки.

Разница между стеками — это разница в устройстве картотеки. ELK — картотека, где у каждой бумаги расписан каждый абзац (индекс по всем полям): ищется всё, но места занимает много. Loki — картотека, где на полке ярлык «логи UBU01, март», а внутри бумаги лежат как есть: найти можно только по ярлыку и по тексту, зато полки дешёвые. Graylog — готовый архив с готовыми формами запросов и автоматическими оповещениями.

Где аналогия ломается: в библиотеке бумаги не портятся сами, а логи ротируются и удаляются по расписанию — если не настроить retention, «архив» тихо выбросит старые документы, и вы об этом узнаете, когда они понадобятся.

## 4. Практика и команды

Разворачивать полноценный ELK на стенде L2 мы не будем: Elasticsearch требует минимум 4 ГБ RAM только себе, а на нашем хосте уже крутятся DC01, DC02, FS01, UBU01, MON01, GW01 и клиенты. Поэтому лабораторная — на **Loki + Promtail + Grafana** (лёгкий стек, влезает в 1–2 ГБ) плюс **syslog-приёмник на rsyslog** для демонстрации классического протокола. ELK и Graylog разберём командами и теорией — их вы будете ставить в реальной работе, где есть ресурсы.

**1. Проверить, что уже есть на UBU01 (Grafana из L2 №90).**

```bash
sudo systemctl status grafana-server --no-pager
sudo ss -tlnp | grep -E '3000|3100'
```

`ss -tlnp` показывает слушающие TCP-порты (`-t` TCP, `-l` listen, `-n` числа вместо имён, `-p` процесс). Если Grafana уже стоит с L2 №90 — порт 3000 занят, и мы просто добавим к ней источник данных Loki. Если нет — поставим.

**2. Установить Loki (бинарник, без Docker — Docker в этом треке ещё не пройден).**

```bash
cd /tmp
curl -LO https://github.com/grafana/loki/releases/download/v3.1.0/loki-linux-amd64.zip
sudo apt install -y unzip
unzip loki-linux-amd64.zip
sudo install -m 0755 loki-linux-amd64 /usr/local/bin/loki
loki --version
```

`curl -LO` скачивает файл с сохранением имени, `install -m 0755` кладёт бинарник в `/usr/local/bin` с правами на исполнение. Версию `v3.1.0` помечаю `[ПРОВЕРИТЬ]` — актуальную смотрите на странице релизов Grafana Loki; главное, чтобы бинарник и Promtail были одной мажорной версии.

**3. Минимальный конфиг Loki.**

```yaml
# /etc/loki/config.yml
auth_enabled: false
server:
  http_listen_port: 3100
common:
  path_prefix: /var/lib/loki
  storage:
    filesystem:
      chunks_directory: /var/lib/loki/chunks
      rules_directory: /var/lib/loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory
schema_config:
  configs:
    - from: 2024-01-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h
limits_config:
  retention_period: 168h
```

`auth_enabled: false` — без аутентификации (на стенде допустимо, в проде — нет). `replication_factor: 1` — одна копия (у нас один узел). `retention_period: 168h` — хранить 7 дней, дальше удалять. Схему `v13`/`tsdb` помечаю `[ПРОВЕРИТЬ]` под вашу версию Loki — в старых версиях использовалась `boltdb-shipper`.

**4. Запустить Loki как службу systemd.**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin loki
sudo mkdir -p /var/lib/loki && sudo chown loki:loki /var/lib/loki
sudo tee /etc/systemd/system/loki.service >/dev/null <<'EOF'
[Unit]
Description=Grafana Loki
After=network-online.target
[Service]
User=loki
ExecStart=/usr/local/bin/loki -config.file=/etc/loki/config.yml
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now loki
sudo systemctl status loki --no-pager
```

`useradd --system` создаёт служебного пользователя без домашней папки и без логина — правильная практика для демонов. `tee ... <<'EOF'` пишет файл от root без экранирования переменных. `enable --now` включает автозапуск и сразу стартует.

**5. Установить Promtail (агент, который читает логи и шлёт в Loki).**

```bash
cd /tmp
curl -LO https://github.com/grafana/loki/releases/download/v3.1.0/promtail-linux-amd64.zip
unzip promtail-linux-amd64.zip
sudo install -m 0755 promtail-linux-amd64 /usr/local/bin/promtail
```

**6. Конфиг Promtail: собрать `journald` и `/var/log/syslog`.**

```yaml
# /etc/promtail/config.yml
server:
  http_listen_port: 9080
  grpc_listen_port: 0
positions:
  filename: /var/lib/promtail/positions.yaml
clients:
  - url: http://127.0.0.1:3100/loki/api/v1/push
scrape_configs:
  - job_name: syslog
    static_configs:
      - targets: [localhost]
        labels:
          job: syslog
          host: ubu01
          __path__: /var/log/syslog
  - job_name: journal
    journal:
      labels:
        job: journal
        host: ubu01
    relabel_configs:
      - source_labels: ['__journal__systemd_unit']
        target_label: unit
```

`positions.yaml` хранит, до какого места файл прочитан, чтобы после перезапуска не дублировать. `labels` — это и есть «ярлыки на полке»: по ним Loki ищет. `__path__` — служебная метка, указывает файл. `relabel_configs` вытаскивает имя systemd-юнита в отдельную метку `unit` — по ней потом удобно фильтровать.

**7. Запустить Promtail и проверить, что логи доходят.**

```bash
sudo mkdir -p /var/lib/promtail && sudo chown loki:loki /var/lib/promtail
sudo tee /etc/systemd/system/promtail.service >/dev/null <<'EOF'
[Unit]
Description=Promtail
After=network-online.target
[Service]
User=loki
ExecStart=/usr/local/bin/promtail -config.file=/etc/promtail/config.yml
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now promtail
curl -s http://127.0.0.1:3100/ready
```

`/ready` у Loki отвечает `ready`, когда он готов принимать данные. Если `not ready` — смотрите `journalctl -u loki -n 50`.

**8. Запрос к Loki через API (без Grafana).**

```bash
curl -sG http://127.0.0.1:3100/loki/api/v1/query_range \
  --data-urlencode 'query={job="syslog"}' \
  --data-urlencode 'limit=5' | head -c 800
```

`query_range` — запрос за период, `{job="syslog"}` — селектор по метке (обязателен хотя бы один), `limit` — сколько строк вернуть. Вывод — JSON, примерный вид: `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"job":"syslog",...},"values":[["<ns-таймстамп>","строка лога"]]}]}}`.

**9. Подключить Loki к Grafana как источник данных.**

В браузере на хосте: `http://10.10.10.30:3000` → Connections → Data sources → Add data source → Loki → URL `http://127.0.0.1:3100` → Save & test. Ожидаемо «Data source successfully connected». В Explore выбираете Loki, вводите `{job="journal"}` — видите строки.

**10. Настроить приём syslog на UBU01 (классический протокол).**

```bash
sudo tee /etc/rsyslog.d/10-remote.conf >/dev/null <<'EOF'
module(load="imudp")
input(type="imudp" port="514")
template(name="PerHost" type="string" string="/var/log/remote/%HOSTNAME%/%PROGRAMNAME%.log")
*.* action(type="omfile" dynaFile="PerHost")
EOF
sudo systemctl restart rsyslog
sudo ss -ulnp | grep 514
```

`imudp` — модуль приёма UDP, `template` раскладывает по папкам с именем хоста-источника, `dynaFile` — динамическое имя файла. `ss -ulnp` — слушающие UDP-порты. На стенде UDP/514 открыт, потому что брандмауэр UBU01 по умолчанию пропускает? Нет — на Ubuntu `ufw` по умолчанию выключен, поэтому порт слушается. В проде открывайте только с доверенных адресов.

**11. Отправить лог с Windows-клиента на syslog-сервер (теория + проверка).**

На WIN11-CL01 в PowerShell от администратора:

```powershell
Get-WinEvent -LogName System -MaxEvents 5 | Format-List TimeCreated, Id, ProviderName, Message
```

Это локальный просмотр. Отправка Windows EventLog в syslog «из коробки» не работает — нужен агент (Winlogbeat, NXLog, evtsys). На стенде L2 агента нет, поэтому на Windows мы демонстрируем **чтение и фильтрацию** локально, а централизацию — с Linux. В реальной работе для Windows ставят Winlogbeat (ELK) или Graylog Sidecar.

**12. Полезные запросы Loki (LogQL).**

```text
{job="syslog"} |= "error"                    # строки, содержащие error
{job="syslog"} != "debug"                    # исключить debug
{job="journal", unit="ssh.service"}           # только SSH
{job="syslog"} |~ "(?i)fail|denied"          # regex, без регистра
sum(count_over_time({job="syslog"}[5m]))     # метрика: сколько строк за 5 мин
```

`|=` — подстрока, `!=` — исключение, `|~` — regex, `count_over_time` — превращает логи в метрику (это уже почти PromQL, знакомый вам по L2 №90).

**13. Проверить, что диск не переполнится.**

```bash
df -h /var/lib/loki
sudo du -sh /var/lib/loki/chunks
```

`df -h` — свободное место, `du -sh` — сколько заняли чанки. Если растёт быстрее ожидаемого — уменьшайте `retention_period` или настройте `compactor` в конфиге Loki `[ПРОВЕРИТЬ]` под вашу версию.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком, трек L2 пройден до №90 включительно.
- UBU01 (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student`) доступен, Grafana из L2 №90 установлена и работает на порту 3000 (если нет — поставьте по инструкции L2 №90 или пропустите шаг 9 и работайте через API).
- DC01 (10.10.10.10), WIN11-CL01 (DHCP, домен `corp.vektor.lab`), WIN10-CL02 (DHCP, домен) — в работе, домен и DNS живы.
- На хосте открыты `C:\Lab\vektor\stand-log.md` и `C:\Support\Tickets`.
- Свободно не менее 5 ГБ на диске UBU01.

### Снапшот

На хосте, при выключенных ВМ (или через `vmrun` с работающими — но для консистентности лучше выключить UBU01):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-091
```

Для WIN11-CL01 (зашифрована из-за vTPM):

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-091
```

Для WIN10-CL02 и DC01 — аналогично без `-vp`. Синтаксис `[ПРОВЕРИТЬ]` в вашей версии VMware Workstation.

### Шаги

1. **На UBU01** проверьте, что Grafana жива: `sudo systemctl status grafana-server --no-pager`. Ожидаемо: `active (running)`. Если нет — поднимите `sudo systemctl start grafana-server`.

2. **На UBU01** поставьте Loki и Promtail по командам из раздела 4 (пункты 2, 5). Ожидаемо: `loki --version` и `promtail --version` печатают версию, например `loki, version 3.1.0`.

3. **На UBU01** создайте `/etc/loki/config.yml` (пункт 3), пользователя `loki`, папку `/var/lib/loki`, службу `loki.service` (пункт 4). Ожидаемо: `systemctl status loki` — `active (running)`, `curl -s http://127.0.0.1:3100/ready` — `ready`.

4. **На UBU01** создайте `/etc/promtail/config.yml` (пункт 6), папку `/var/lib/promtail`, службу `promtail.service` (пункт 7). Ожидаемо: `systemctl status promtail` — `active (running)`.

5. **На UBU01** проверьте, что данные дошли: `curl -sG http://127.0.0.1:3100/loki/api/v1/query_range --data-urlencode 'query={job="syslog"}' --data-urlencode 'limit=3'`. Ожидаемо: JSON со `"status":"success"` и непустым `result`.

6. **На UBU01** настройте приём syslog (пункт 10). Ожидаемо: `ss -ulnp | grep 514` показывает `udp UNCONN ... 0.0.0.0:514`.

7. **На UBU01** сгенерируйте тестовое событие в syslog: `logger -p user.warning "vektor test log from ubu01"`. Ожидаемо: строка появилась в `/var/log/syslog` и через несколько секунд — в Loki (проверьте запросом `{job="syslog"} |= "vektor test"`).

8. **На хосте** откройте `http://10.10.10.30:3000`, войдите в Grafana (учётка из L2 №90), добавьте источник Loki `http://127.0.0.1:3100` (пункт 9). Ожидаемо: «Data source successfully connected».

9. **В Grafana Explore** выполните запрос `{job="journal", unit="ssh.service"}`. Ожидаемо: строки SSH-сессий (там будут ваши входы с WIN11-CL01 из L1 №29 и L2 №51).

10. **На WIN11-CL01** откройте PowerShell от администратора и выполните:

    ```powershell
    Get-WinEvent -LogName Security -MaxEvents 20 |
      Where-Object { $_.Id -in 4624,4625 } |
      Select-Object TimeCreated, Id, @{n='User';e={$_.Properties[5].Value}} |
      Format-Table -AutoSize
    ```

    Ожидаемо: таблица входов (4624 — успешный, 4625 — неуспешный) с именами учёток. Это то, что в реальной работе вы бы отправили в центральный лог через Winlogbeat.

11. **На UBU01** проверьте расход места: `df -h /var/lib/loki` и `sudo du -sh /var/lib/loki/chunks`. Ожидаемо: занято несколько десятков МБ, свободного места много.

12. **На хосте** запишите в `C:\Lab\vektor\stand-log.md`: «L2 №91: на UBU01 развёрнуты Loki 3.1.0 (порт 3100, retention 168h) и Promtail (journald + /var/log/syslog), rsyslog принимает UDP/514 в /var/log/remote/<host>/, Loki подключён к Grafana как источник данных».

### Проверка

- [ ] `systemctl status loki` и `systemctl status promtail` — `active (running)`.
- [ ] `curl http://127.0.0.1:3100/ready` возвращает `ready`.
- [ ] Запрос `{job="syslog"}` в Grafana Explore возвращает строки.
- [ ] Запрос `{job="journal", unit="ssh.service"}` возвращает записи SSH.
- [ ] `ss -ulnp | grep 514` показывает слушающий UDP/514.
- [ ] `logger "vektor test"` появляется в Loki в течение минуты.
- [ ] `df -h /var/lib/loki` — свободного места > 3 ГБ.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов Иван (бухгалтерия), ВМ WIN11-CL01
> **Что написал:** «После обеда не могу зайти на сервер по SSH с UBU01 — пишет `Permission denied`. Пароль тот же, что и утром. И ещё: в Grafana пропали все логи SSH за сегодня, хотя раньше были.»
> **Срочность:** средняя

**Как воспроизвести поломку (на UBU01, от `adm.student`):**

1. Остановите Promtail: `sudo systemctl stop promtail`.
2. Испортите конфиг: `sudo sed -i 's|/var/log/syslog|/var/log/syslog.old|' /etc/promtail/config.yml`.
3. Запустите обратно: `sudo systemctl start promtail` — служба стартует, но файл `/var/log/syslog.old` не существует, поэтому новых строк нет.
4. Дополнительно «сломайте» SSH: `sudo sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && sudo systemctl restart ssh`.

**Диагностика (по шагам):**

1. На UBU01: `sudo systemctl status promtail --no-pager` — служба `active`, но это ничего не значит: Promtail не падает, если файла нет.
2. `sudo journalctl -u promtail -n 30 --no-pager` — ищем строки вида `error watching file /var/log/syslog.old: no such file` (примерно). Это и есть корневая причина: путь в конфиге неверный.
3. `sudo grep __path__ /etc/promtail/config.yml` — видим `/var/log/syslog.old`. Сверяем с реальностью: `ls -l /var/log/syslog*` — файл `syslog` есть, `syslog.old` нет.
4. По SSH: `sudo grep -i passwordauth /etc/ssh/sshd_config` — видим `PasswordAuthentication no`. Вторая независимая поломка (в реальной заявке так бывает: пользователь смешал два симптома).
5. `sudo tail -n 20 /var/log/auth.log` — видим `Failed password for ivanov` и `Connection closed by authenticating user` — подтверждает, что дело в конфиге SSH, а не в пароле.

**Решение:**

```bash
sudo sed -i 's|/var/log/syslog.old|/var/log/syslog|' /etc/promtail/config.yml
sudo systemctl restart promtail
sudo sed -i 's/^PasswordAuthentication no/PasswordAuthentication yes/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

Проверка: `logger "after fix"` → строка появляется в Loki; вход по SSH с WIN11-CL01 проходит.

**Ответ пользователю:** «Иван, две проблемы. Первая — на UBU01 в конфиге агента логов был указан несуществующий файл, поэтому новые записи не попадали в Grafana; исправил, логи снова идут. Вторая — в настройках SSH был отключён вход по паролю (видимо, осталось от hardening-эксперимента); вернул, вход работает. Пароль менять не нужно. Если снова пропадут логи — пишите, проверим агент.»

**Закрытие заявки:** категория «Мониторинг/логирование», решение «исправлен путь в конфиге Promtail, возвращён PasswordAuthentication», корневая причина «ошибка конфигурации после эксперимента с hardening», в базу знаний — заметка «проверять `journalctl -u promtail` при пропаже логов».

### Что изменилось на стенде

- **UBU01:** установлены Loki 3.1.0 (`/usr/local/bin/loki`, конфиг `/etc/loki/config.yml`, данные `/var/lib/loki`, служба `loki.service`, порт 3100) и Promtail (`/usr/local/bin/promtail`, конфиг `/etc/promtail/config.yml`, служба `promtail.service`, порт 9080).
- **UBU01:** rsyslog принимает UDP/514, пишет в `/var/log/remote/<host>/<program>.log` (конфиг `/etc/rsyslog.d/10-remote.conf`).
- **UBU01:** создан системный пользователь `loki`.
- **Grafana на UBU01:** добавлен источник данных Loki `http://127.0.0.1:3100`.
- **Остальные ВМ:** без изменений.

### Откат

Остановить ВМ UBU01, в VMware Workstation: правый клик по UBU01 → Snapshot Manager → выбрать `before-l2-091` → Restore. Либо с хоста:

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-091
vmrun -T ws start "C:\Lab\vektor\VMs\UBU01\UBU01.vmx"
```

Для WIN11-CL01, WIN10-CL02, DC01 — снапшоты `before-l2-091` есть, но откатывать их не нужно: лабораторная их не меняла. Удалите снапшоты после успешной проверки, чтобы не копить цепочки.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** ставить Elasticsearch на ВМ с 2 ГБ RAM «для теста». **К чему приводит:** OOM-killer убивает процесс, Kibana не подключается, вы полдня ищете «почему не работает». **Как правильно:** для ELK минимум 4 ГБ heap + 4 ГБ системе, либо берите Loki/Graylog с OpenSearch на слабых стендах.

2. **Ошибка:** открыть syslog UDP/514 в интернет. **К чему приводит:** любой желающий шлёт вам мусор и забивает диск, а в худшем случае — подделывает записи (syslog не аутентифицирует источник). **Как правильно:** только внутренняя сеть, фильтр по IP источника, для критичных логов — TCP + TLS (RFC 5425).

3. **Ошибка:** не настроить retention. **К чему приводит:** через месяц `/var/lib/loki` или индекс Elasticsearch съедает весь диск, падает не только логирование, но и соседние сервисы на той же ВМ. **Как правильно:** `retention_period` в Loki, ILM-политики в Elasticsearch, алерт на заполнение диска > 80%.

4. **Ошибка:** логировать всё подряд, включая debug. **К чему приводит:** объём растёт в разы, поиск замедляется, нужное тонет. **Как правильно:** уровень info и выше в проде, debug — точечно и на время.

5. **Ошибка:** хранить в логах пароли и токены. **К чему приводит:** центральный лог становится источником утечки; при инциденте ИБ злоумышленник читает его как справочник. **Как правильно:** маскирование на агенте (processors в Promtail/Filebeat), запрет логирования секретов в коде приложений.

6. **Ошибка:** считать, что «лог дошёл, значит агент работает». **К чему приводит:** агент может стартовать с битым конфигом и молча ничего не слать (как в лабораторной). **Как правильно:** мониторить не только сервис, но и «свежесть» последней записи по каждому источнику (алерт «нет логов с хоста X > 15 мин»).

7. **Ошибка:** давать Grafana/Kibana доступ без аутентификации в проде. **К чему приводит:** любой сотрудник читает логи безопасности и видит учётки, IP, пути. **Как правильно:** аутентификация (LDAP/AD в Grafana), роли viewer/editor/admin, доступ только из офисной сети или через VPN.

**Безопасность.** В лабораторной мы сознательно поставили `auth_enabled: false` и открыли syslog без TLS — на изолированном стенде это допустимо. В рабочей среде центральный лог — это конфиденциальные данные: имена пользователей, IP, события входов, иногда фрагменты данных приложений. Поэтому: аутентификация обязательна, шифрование транспорта (TLS для GELF/Beats/Loki), разграничение доступа по ролям, отдельное хранение логов безопасности (их часто требуют хранить дольше и защищённее — см. L2 №75 про SIEM и L2 №78 про нормативку РФ). И помните: сам лог-сервер — это актив, который надо бэкапить и патчить, как любой другой.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем отличается ELK от Loki и когда вы выберете что?»**

Ответ: «ELK (Elasticsearch + Logstash + Kibana) индексирует все поля документа, поэтому поиск по любому атрибуту быстрый, но требует много RAM и диска. Loki индексирует только метки, а текст хранит сжатыми чанками — дешёвый по ресурсам, но искать можно по меткам и подстроке, не по произвольным полям. Я выбираю ELK, когда нужен сложный поиск и аналитика по структурированным полям (например, разбор событий безопасности). Loki — когда уже есть Grafana и нужно недорого собрать логи с большого числа хостов. Graylog — когда нужен готовый продукт с потоками, разбором и алертами поверх OpenSearch без сборки всего руками».

*Что хочет услышать интервьюер:* понимание компромисса «ресурсы против гибкости поиска», а не заученные названия.

*Красный флаг:* «Loki — это то же самое, что ELK, только бесплатно».

**Вопрос 2. «Как вы отправите логи Windows-сервера в центральную систему?»**

Ответ: «Штатного механизма в Windows нет — EventLog не умеет syslog. Ставлю агент: Winlogbeat для ELK, Graylog Sidecar с winlogbeat/nxlog для Graylog, либо Promtail с конфигом на Windows Event Log для Loki. Агент читает нужные каналы (Application, System, Security), добавляет метки (хост, роль) и шлёт по сети. Важно: для Security-канала агенту нужны права, и надо следить, чтобы он не читал весь журнал целиком каждый раз — иначе нагрузка и дубли».

*Что хочет услышать интервьюер:* знание, что «из коробки» не работает, и что нужен агент с правами.

*Красный флаг:* «Просто включаю в Event Viewer отправку на сервер» — такой опции нет.

**Вопрос 3. «Логи перестали приходить с одного хоста. Ваши действия?»**

Ответ: «Сначала проверяю агент на самом хосте: `systemctl status promtail` (или служба Winlogbeat), `journalctl -u promtail -n 50` — ищу ошибки чтения файла или соединения. Потом проверяю сеть до сервера: `ss -tlnp` на приёмнике, `curl` до API, `tcpdump` на порту. Дальше — конфиг: правильный ли путь к файлу, не сменился ли формат, не ротировался ли файл так, что агент потерял inode. И проверяю на стороне сервера: не сработал ли retention, не забился ли диск, не отвалился ли индекс. В идеале у меня уже настроен алерт "нет логов с хоста X", и я узнаю об этом раньше пользователя».

*Что хочет услышать интервьюер:* системный подход «источник → транспорт → приёмник», а не «перезагружу сервер».

*Красный флаг:* «Перезапущу всё, вдруг заработает».

**Вопрос 4. «Как защитить центральный лог-сервер?»**

Ответ: «Аутентификация обязательна — в Grafana через LDAP/AD, в Kibana через встроенные роли или reverse proxy. Транспорт шифрую: TLS для Beats/GELF/Loki, syslog по TLS. Разграничиваю доступ по ролям: L1 видит свои хосты, безопасники — Security-канал, разработчики — свои приложения. Настраиваю retention и бэкап: логи безопасности часто надо хранить дольше по требованиям регуляторов. И маскирую секреты на агенте, чтобы пароли и токены не попадали в индекс».

*Что хочет услышать интервьюер:* что вы думаете о логах как о конфиденциальных данных, а не как о «текстовых файлах».

*Красный флаг:* «Логи — не секрет, их можно всем показать».

**Вопрос 5. «Что такое retention и как вы его выбираете?»**

Ответ: «Retention — срок хранения логов до удаления. Выбираю по трём факторам: требования бизнеса и регуляторов (для событий безопасности часто дольше, чем для прикладных), объём диска и скорость поиска (чем больше данных, тем дороже индекс). На практике: прикладные логи — 7–30 дней, события безопасности — от 90 дней до года в зависимости от нормативки. Настраиваю автоматическое удаление (retention_period в Loki, ILM в Elasticsearch) и алерт на заполнение диска, чтобы retention не превратился в "пока не кончится место"».

*Что хочет услышать интервьюер:* что вы не «поставили и забыли», а управляете объёмом осознанно.

*Красный флаг:* «Храню всё вечно, места хватит».

## 8. Источники (официальная документация)

- **Grafana Loki** — домен `grafana.com`. Раздел «Loki documentation»: «Install Loki», «Configuration», «LogQL». Поиск: `grafana loki install binary configuration logql`.
- **Grafana Promtail** — домен `grafana.com`. Раздел «Promtail»: «Configuration», «Scrape configs», «Journal». Поиск: `grafana promtail configuration journal scrape`.
- **Grafana** — домен `grafana.com`. Раздел «Data sources → Loki». Поиск: `grafana loki data source`.
- **Elastic — Elasticsearch, Logstash, Kibana, Beats** — домен `elastic.co`. Разделы «Elasticsearch Guide», «Winlogbeat», «Filebeat», «Kibana». Поиск: `elastic winlogbeat install windows event log`.
- **OpenSearch** (форк Elasticsearch, Apache 2.0) — домен `opensearch.org`. Раздел «Documentation». Поиск: `opensearch install documentation`.
- **Graylog** — домен `graylog.org`. Раздел «Documentation»: «Installing Graylog», «GELF», «Streams». Поиск: `graylog documentation install gelf`.
- **rsyslog** — домен `rsyslog.com`. Раздел «Documentation»: «Modules imudp», «Templates». Поиск: `rsyslog imudp template dynaFile`.
- **Microsoft Learn** — домен `learn.microsoft.com`. Раздел «Windows Event Log» и «Get-WinEvent». Поиск: `get-winevent powershell event log`.
- **RFC 5424 (syslog protocol)** и **RFC 5425 (syslog over TLS)** — домен `rfc-editor.org`. Поиск: `rfc 5424 syslog protocol`.
- **GELF (Graylog Extended Log Format)** — спецификация в документации Graylog. Поиск: `gelf format specification graylog`. `[ПРОВЕРИТЬ]` актуальный URL спецификации в вашей версии документации.
