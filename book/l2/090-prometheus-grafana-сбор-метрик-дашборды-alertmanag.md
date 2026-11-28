# Prometheus + Grafana: сбор метрик, дашборды, alertmanager

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:14, срочность «Высокая»:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «С утра компьютер жутко тормозит, Excel открывается по две минуты, 1С не отвечает. Вчера всё было нормально. Срочно, закрываю отчётность!»
> **Срочность:** Высокая

Вы открываете Zabbix на UBU01 — там графики CPU и памяти за последние сутки. И видите: с 08:40 загрузка процессора 100%, память почти вся занята, диск в очереди. Zabbix показывает *что* происходит, но не отвечает на вопрос «почему именно сейчас и что изменилось». А вам нужно за 15 минут понять: это пользователь запустил что-то тяжёлое, это обновление Windows, это сбой на FS01, или это DC01 отвалился и клиент долбится в него запросами?

Вот тут и появляется связка **Prometheus + Grafana + Alertmanager** — стандарт де-факто в DevOps и в современной эксплуатации. Prometheus собирает числовые метрики (CPU, память, диски, сеть, состояние служб, HTTP-коды, очереди), Grafana рисует по ним дашборды, Alertmanager решает, кому и когда кричать. Zabbix вы уже прошли — он тоже умеет всё это, но Prometheus устроен принципиально иначе (pull вместо push, метки вместо хостов, язык PromQL вместо готовых триггеров), и на собеседовании на L2/DevOps его спрашивают почти всегда.

После этой главы вы будете уметь: поднять Prometheus и Grafana на уже существующей UBU01, настроить сбор метрик с Linux- и Windows-машин стенда, написать несколько запросов PromQL, собрать дашборд и настроить простой алерт. Всё — на том, что у вас уже есть, без новых ВМ.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Главное отличие Prometheus от Zabbix: **Prometheus сам ходит к целям и забирает метрики** (pull-модель), а не ждёт, пока агент пришлёт (push). Цель — это HTTP-эндпоинт `/metrics`, который отдаёт текстом пары «имя метрики + метки + число».

```
   ┌──────────────┐   HTTP GET /metrics (pull, каждые 15s)
   │  Prometheus  │───────────────┬───────────────┬──────────────┐
   │  (UBU01)     │               │               │              │
   │  :9090       │           ┌───▼───┐       ┌───▼───┐      ┌───▼────┐
   └──────┬───────┘           │UBU01  │       │ DC01  │      │WIN11-  │
          │                   │node_  │       │windows│      │CL01    │
          │ хранит TSDB       │export │       │_export│      │windows │
          │ (локальная БД)    │:9100  │       │:9182  │      │_export │
          │                   └───────┘       └───────┘      └────────┘
          │
          │ HTTP :3000 (запросы PromQL)
   ┌──────▼───────┐         ┌──────────────┐
   │   Grafana    │◄────────│ Alertmanager │◄── push алертов от Prometheus
   │  (UBU01)     │         │  (UBU01)     │    (правила в Prometheus)
   │  :3000       │         │  :9093       │
   └──────────────┘         └──────────────┘
```

Ключевые компоненты и порты:

- **Prometheus** (`:9090`) — сервер, хранит метрики в собственной time-series БД (TSDB) на диске, отвечает на запросы PromQL. По умолчанию хранит 15 дней.
- **Экспортёры** — маленькие HTTP-сервисы, которые отдают метрики в формате Prometheus. `node_exporter` (`:9100`) для Linux, `windows_exporter` (`:9182`) для Windows. Есть ещё `blackbox_exporter` для проверки доступности по HTTP/ICMP/TCP.
- **Grafana** (`:3000`) — визуализация. Prometheus — один из её источников данных (datasource).
- **Alertmanager** (`:9093`) — принимает алерты от Prometheus, группирует, глушит (silence), маршрутизирует по получателям (email, webhook, Telegram и т.д.).

**Метки (labels)** — это то, что делает Prometheus гибким. Каждая метрика — это имя + набор пар ключ=значение. Например, `node_cpu_seconds_total{cpu="0",mode="idle",instance="10.10.10.30:9100",job="linux"}`. Одна и та же метрика с разными метками — разные временные ряды. По меткам вы фильтруете и агрегируете в PromQL.

**Типы метрик:** counter (только растёт, например число запросов), gauge (может падать и расти, например температура), histogram (распределение, например время ответа), summary (похоже на histogram, но квантили считает клиент).

**PromQL** — язык запросов. Пример: `100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)` даёт процент загрузки CPU по каждой машине. `rate(...[5m])` — скорость роста counter'а за 5 минут.

**Правила алертов** — YAML-файл, где вы пишете `expr` (PromQL-выражение), `for` (сколько времени условие должно держаться) и `labels`/`annotations`. Prometheus сам вычисляет их и шлёт в Alertmanager.

**Как это связано с Zabbix (урок 89):** Zabbix — «всё в одном» (сервер + агенты + триггеры + UI), Prometheus — набор слабо связанных компонентов. Zabbix удобнее для классической инфраструктуры и SNMP-устройств, Prometheus — для контейнеров, микросервисов и облака. На L2 нужно понимать оба.

## 3. Аналогия из жизни

Представьте диспетчерскую таксопарка. **Prometheus** — это диспетчер, который каждые 15 секунд сам звонит каждому водителю и спрашивает: «где ты, сколько едешь, сколько бензина?» (pull). Водители не звонят сами — иначе диспетчер утонет в звонках. Все ответы диспетчер записывает в журнал (TSDB). **Экспортёры** — это бортовые приборы в машинах, которые показывают цифры. **Grafana** — это большая стена с экранами в офисе, где по журналу диспетчера рисуют графики: сколько машин в пробке, кто где. **Alertmanager** — это старший смены, которому диспетчер передаёт записки «машина №5 стоит на месте 10 минут» — и он решает, звонить ли водителю, писать ли начальнику или молчать, потому что водитель уже предупредил, что у него обед.

Аналогия ломается в одном: водитель может соврать или не ответить, а Prometheus, если цель не ответила, просто помечает её как `up=0` и продолжает работать — но не «додумывает» данные, которых нет.

## 4. Практика и команды

Все команды — на UBU01 (10.10.10.30, Ubuntu Server 24.04, sudo-пользователь `adm.student`), если не указано иное. Пакеты ставим через `apt`. Доступность зеркал из РФ для репозиториев Prometheus и Grafana помечайте `[ПРОВЕРИТЬ]` — если `apt` не находит пакет, используйте официальные `.deb`-пакеты с сайтов проектов или зеркала вроде `mirror.yandex.ru` `[ПРОВЕРИТЬ]`.

**1. Установка Prometheus и node_exporter (Ubuntu, apt).**

```bash
sudo apt update
sudo apt install -y prometheus prometheus-node-exporter
systemctl status prometheus --no-pager
systemctl status prometheus-node-exporter --no-pager
```

`prometheus` — сервер, `prometheus-node-exporter` — экспортёр для Linux. Оба стартуют как systemd-службы. Проверьте, что слушают порты:

```bash
sudo ss -tlnp | grep -E '9090|9100'
```

Ожидаемо: `:9090` (Prometheus) и `:9100` (node_exporter). Если пакета нет в репозитории — `[ПРОВЕРИТЬ]`, ставьте `.deb` с официального сайта.

**2. Проверка, что экспортёр отдаёт метрики.**

```bash
curl -s http://127.0.0.1:9100/metrics | head -20
curl -s http://127.0.0.1:9100/metrics | grep '^node_cpu_seconds_total' | head -3
```

Вывод примерный:

```text
# HELP node_cpu_seconds_total Seconds the CPUs spent in each mode.
# TYPE node_cpu_seconds_total counter
node_cpu_seconds_total{cpu="0",mode="idle"} 12345.67
node_cpu_seconds_total{cpu="0",mode="system"} 234.56
```

Смотрим: имя метрики, метки `cpu` и `mode`, значение. Это counter — он только растёт.

**3. Конфиг Prometheus — targets (цели).**

Файл `/etc/prometheus/prometheus.yml`. Добавьте job для Linux-машин стенда (UBU01, ASTRA01) и для Windows (DC01, WIN11-CL01 — но windows_exporter там ещё не стоит, см. шаг 6).

```yaml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

scrape_configs:
  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']

  - job_name: 'linux'
    static_configs:
      - targets:
          - '10.10.10.30:9100'   # UBU01
          - '10.10.10.31:9100'   # ASTRA01 (экспортёр поставить отдельно)

  - job_name: 'windows'
    static_configs:
      - targets:
          - '10.10.10.10:9182'   # DC01
          - '10.10.10.51:9182'   # WIN11-CL01
```

`scrape_interval` — как часто опрашивать. `job_name` — метка `job`, по ней фильтруем. `targets` — список `host:port`. После правки:

```bash
sudo systemctl restart prometheus
sudo promtool check config /etc/prometheus/prometheus.yml
```

`promtool check config` — встроенная проверка синтаксиса, всегда запускайте перед рестартом.

**4. Проверка targets в UI Prometheus.**

Откройте в браузере с хоста `http://10.10.10.30:9090/targets`. Ожидаемо: `prometheus` — UP, `linux` — UBU01 UP, ASTRA01 DOWN (экспортёра там нет), `windows` — оба DOWN (windows_exporter не установлен). Это нормально на этом шаге.

**5. Простые запросы PromQL в UI Prometheus (вкладка Graph).**

```promql
up
```

Показывает 1 для живых целей, 0 для мёртвых. Смотрим по метке `job` и `instance`.

```promql
100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
```

Процент загрузки CPU по каждой Linux-машине. `rate(...[5m])` — скорость роста counter'а за 5 минут, `avg by(instance)` — среднее по ядрам, `100 - ...` — потому что `idle` это простой.

```promql
(node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) * 100
```

Свободное место на корне в процентах.

```promql
node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes * 100
```

Доступная память в процентах.

**6. Установка windows_exporter на DC01 и WIN11-CL01.**

На каждой Windows-ВМ (через RDP или консоль VMware):

```powershell
# Скачать MSI с официального сайта prometheus-community (github.com/prometheus-community/windows_exporter)
# Установить с параметром, задающим порт по умолчанию:
msiexec /i windows_exporter-0.25.1-amd64.msi /qn ENABLED_COLLECTORS="cpu,cs,logical_disk,memory,net,os,service,system" LISTEN_PORT=9182
```

Версия `0.25.1` — пример, `[ПРОВЕРИТЬ]` актуальную. После установки:

```powershell
Get-Service windows_exporter
Get-NetFirewallRule -DisplayName '*windows_exporter*'
```

Служба должна быть Running. Если правила брандмауэра нет — создайте:

```powershell
New-NetFirewallRule -DisplayName 'windows_exporter 9182' -Direction Inbound -Protocol TCP -LocalPort 9182 -Action Allow
```

Проверка с UBU01:

```bash
curl -s http://10.10.10.10:9182/metrics | head -5
```

Ожидаемо: строки `# HELP windows_cpu_time_total ...`. Если пусто — брандмауэр или служба.

**7. Установка Grafana и подключение datasource.**

```bash
sudo apt install -y grafana
sudo systemctl enable --now grafana-server
sudo systemctl status grafana-server --no-pager
```

Открыть `http://10.10.10.30:3000`, логин/пароль по умолчанию `admin`/`admin` — Grafana попросит сменить. Смените на учебный пароль стенда `Lab#2026-vektor` (только для стенда!). Далее: **Connections → Data sources → Add data source → Prometheus**, URL `http://127.0.0.1:9090`, **Save & test** — должно быть «Data source is working».

**8. Импорт готового дашборда.**

В Grafana: **Dashboards → New → Import**, в поле ID введите `1860` (Node Exporter Full — популярный публичный дашборд `[ПРОВЕРИТЬ]`, что ID не изменился), выберите datasource Prometheus, Import. Через минуту увидите графики CPU, памяти, дисков UBU01. Для Windows — дашборд с ID `14694` (Windows Exporter Dashboard) `[ПРОВЕРИТЬ]`.

**9. Свой простой дашборд.**

**Dashboards → New → New dashboard → Add visualization → Prometheus**, в поле запроса:

```promql
100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
```

Тип визуализации — Time series, единицы — Percent (0-100), заголовок «CPU load, %». Сохранить как «Vektor — Linux CPU».

**10. Alertmanager и правило алерта.**

Установка:

```bash
sudo apt install -y prometheus-alertmanager
sudo systemctl status prometheus-alertmanager --no-pager
```

Файл `/etc/prometheus/alert.rules.yml`:

```yaml
groups:
  - name: vektor-basic
    rules:
      - alert: InstanceDown
        expr: up == 0
        for: 2m
        labels:
          severity: warning
        annotations:
          summary: "Цель {{ $labels.instance }} недоступна"
          description: "Job {{ $labels.job }} не отвечает более 2 минут."

      - alert: HighCPU
        expr: 100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100) > 85
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Высокая загрузка CPU на {{ $labels.instance }}"
```

В `prometheus.yml` добавьте:

```yaml
rule_files:
  - /etc/prometheus/alert.rules.yml

alerting:
  alertmanagers:
    - static_configs:
        - targets: ['localhost:9093']
```

Перезапуск и проверка:

```bash
sudo promtool check rules /etc/prometheus/alert.rules.yml
sudo systemctl restart prometheus prometheus-alertmanager
```

В UI Prometheus: **Alerts** — увидите правила и их состояние (Inactive/Firing). В UI Alertmanager `http://10.10.10.30:9093` — активные алерты.

**11. Проверка алерта вручную.**

Остановите node_exporter на UBU01:

```bash
sudo systemctl stop prometheus-node-exporter
```

Через ~2 минуты в Prometheus → Alerts → InstanceDown станет **Firing** для `10.10.10.30:9100`. Верните:

```bash
sudo systemctl start prometheus-node-exporter
```

Алерт уйдёт в Inactive. Это и есть проверка «работает ли мониторинг».

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 полностью готов (см. хронологию): UBU01 (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student`), DC01 (10.10.10.10, домен `corp.vektor.lab`), WIN11-CL01 (10.10.10.51, в домене), ASTRA01 (10.10.10.31).
- На UBU01 уже стоит Zabbix (L1 №51) — его не трогаем, он продолжает работать.
- Домен и учётки есть, но для этой лабораторной они не нужны — работаем локально на UBU01 и с локальными администраторами Windows.
- Пароль стенда `Lab#2026-vektor`. Брандмауэр Windows включён, ICMP разрешён.
- На хосте открыт `C:\Lab\vektor\stand-log.md` для записи изменений.

### Снапшот

В VMware Workstation на хосте, при выключенных или работающих ВМ (лучше при выключенных):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-090
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-090
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-090
```

WIN11-CL01 зашифрована (vTPM), поэтому `-vp`. Синтаксис `[ПРОВЕРИТЬ]` в вашей версии VMware. ASTRA01 не меняем — снапшот не нужен.

### Шаги

1. **UBU01.** Установить Prometheus и node_exporter:
    ```bash
    sudo apt update
    sudo apt install -y prometheus prometheus-node-exporter
    sudo ss -tlnp | grep -E '9090|9100'
    ```
    Ожидаемо: два LISTEN на `:9090` и `:9100`.

2. **UBU01.** Проверить, что экспортёр отдаёт метрики:
    ```bash
    curl -s http://127.0.0.1:9100/metrics | grep '^node_cpu_seconds_total' | head -3
    ```
    Ожидаемо: 3 строки `node_cpu_seconds_total{cpu="0",mode="..."} <число>`.

3. **UBU01.** Отредактировать `/etc/prometheus/prometheus.yml` — добавить job `linux` (UBU01, ASTRA01) и `windows` (DC01, WIN11-CL01) по образцу из раздела 4, шаг 3. Проверить и перезапустить:
    ```bash
    sudo promtool check config /etc/prometheus/prometheus.yml
    sudo systemctl restart prometheus
    ```
    Ожидаемо: `SUCCESS: ... prometheus.yml is valid`.

4. **Хост.** Открыть `http://10.10.10.30:9090/targets`. Ожидаемо: `prometheus` UP, `linux` — UBU01 UP, ASTRA01 DOWN, `windows` — оба DOWN. Записать в журнал.

5. **DC01 и WIN11-CL01.** Установить `windows_exporter` (MSI, порт 9182), проверить службу и правило брандмауэра:
    ```powershell
    Get-Service windows_exporter
    New-NetFirewallRule -DisplayName 'windows_exporter 9182' -Direction Inbound -Protocol TCP -LocalPort 9182 -Action Allow
    ```
    Ожидаемо: служба Running, правило создано (если его не было).

6. **UBU01.** Проверить доступность экспортёров Windows:
    ```bash
    curl -s http://10.10.10.10:9182/metrics | head -3
    curl -s http://10.10.10.51:9182/metrics | head -3
    ```
    Ожидаемо: строки `# HELP windows_...`. Если пусто — вернуться к шагу 5.

7. **Хост.** Обновить `http://10.10.10.30:9090/targets` — `windows` теперь UP (оба). В Graph выполнить:
    ```promql
    up
    ```
    Ожидаемо: 5 рядов, у `prometheus`, `linux` (UBU01), `windows` (оба) — значение 1, у ASTRA01 — 0.

8. **UBU01.** Установить Grafana:
    ```bash
    sudo apt install -y grafana
    sudo systemctl enable --now grafana-server
    ```
    Открыть `http://10.10.10.30:3000`, войти `admin`/`admin`, сменить пароль на `Lab#2026-vektor`. Добавить datasource Prometheus `http://127.0.0.1:9090`, Save & test — «Data source is working».

9. **Grafana.** Импортировать дашборд `1860` (Node Exporter Full), выбрать datasource Prometheus. Ожидаемо: графики CPU/памяти/дисков UBU01. Импортировать `14694` (Windows Exporter Dashboard) — графики DC01 и WIN11-CL01.

10. **Grafana.** Создать свой дашборд «Vektor — Linux CPU» с запросом из раздела 4, шаг 9. Сохранить.

11. **UBU01.** Установить Alertmanager, создать `/etc/prometheus/alert.rules.yml` (правила `InstanceDown` и `HighCPU`), добавить в `prometheus.yml` блоки `rule_files` и `alerting`, перезапустить:
    ```bash
    sudo promtool check rules /etc/prometheus/alert.rules.yml
    sudo systemctl restart prometheus prometheus-alertmanager
    ```
    Ожидаемо: `SUCCESS: ... rules found`. В UI Prometheus → Alerts видны оба правила.

12. **UBU01.** Проверить алерт:
    ```bash
    sudo systemctl stop prometheus-node-exporter
    ```
    Подождать 2–3 минуты, в Prometheus → Alerts → InstanceDown для `10.10.10.30:9100` — Firing. Затем:
    ```bash
    sudo systemctl start prometheus-node-exporter
    ```
    Через 2 минуты — Inactive.

13. **Хост.** Записать в `C:\Lab\vektor\stand-log.md`: установлены Prometheus, node_exporter, Grafana, Alertmanager на UBU01; windows_exporter на DC01 и WIN11-CL01; созданы дашборды; правило InstanceDown проверено.

### Проверка

- [ ] На UBU01 слушают порты 9090, 9100, 3000, 9093.
- [ ] `http://10.10.10.30:9090/targets` — UBU01 и оба Windows UP, ASTRA01 DOWN (ожидаемо).
- [ ] В Grafana datasource Prometheus «working», дашборд 1860 показывает графики UBU01.
- [ ] Дашборд 14694 показывает DC01 и WIN11-CL01.
- [ ] Свой дашборд «Vektor — Linux CPU» сохранён и отображает процент.
- [ ] Правило `InstanceDown` сработало при остановке node_exporter и погасло после запуска.
- [ ] В `stand-log.md` записаны изменения.

### Сломай и почини

**Заявка:**

> **Пользователь:** Мария Петрова (HR)
> **ВМ:** WIN10-CL02
> **Что написал:** «Вчера вечером наш отдел перестал видеть общие папки на FS01, а сегодня утром Иван из бухгалтерии говорит, что у него тоже не открывается. Но у других вроде работает. Разберитесь, у нас отчёт.»
> **Срочность:** Средняя

**Как воспроизвести поломку** (на DC01, от `adm.student`):

```powershell
# На DC01 остановить службу DNS (это ломает разрешение имён в домене)
Stop-Service -Name DNS -Force
```

Через 1–2 минуты Prometheus на UBU01 увидит, что windows_exporter на DC01 ещё отвечает (он на другом порту), но если вы настроили проверку DNS через blackbox или через windows_exporter collector `service` — увидите, что служба DNS остановлена. Алерт `InstanceDown` не сработает (экспортёр жив), но в Grafana на дашборде Windows вы увидите падение метрики `windows_service_state{name="DNS",state="running"}` до 0.

**Диагностика:**

1. Открыть Grafana → дашборд 14694 → панель служб DC01. Видим: `windows_service_state{name="DNS"}` = 0 с 08:40.
2. Проверить в Prometheus:
    ```promql
    windows_service_state{instance="10.10.10.10:9182",name="DNS"}
    ```
    Ожидаемо: 0.
3. Проверить с UBU01:
    ```bash
    nslookup corp.vektor.lab 10.10.10.10
    ```
    Ожидаемо: таймаут или SERVFAIL — DNS не отвечает.
4. На DC01:
    ```powershell
    Get-Service DNS
    Get-EventLog -LogName System -Source 'DNS' -Newest 5
    ```
    Видим: служба Stopped, в журнале — записи об остановке.

**Решение** (на DC01):

```powershell
Start-Service -Name DNS
Get-Service DNS
```

Проверить с UBU01: `nslookup corp.vektor.lab 10.10.10.10` — отвечает. Через 1–2 минуты в Grafana метрика вернулась в 1.

**Ответ пользователю:** «Проблема была на контроллере домена DC01 — остановилась служба DNS, из-за этого клиенты не могли разрешить имя FS01. Служба запущена, доступ к папкам восстановлен. Причина остановки выясняется, добавлен алерт на состояние службы DNS.»

**Закрытие заявки:** категория «Инфраструктура / AD / DNS», решение — «перезапуск службы DNS на DC01», в примечании — ссылка на график Grafana и рекомендация добавить алерт `windows_service_state{name="DNS"} == 0` в правила.

### Что изменилось на стенде

- **UBU01 (10.10.10.30):** установлены `prometheus` (:9090), `prometheus-node-exporter` (:9100), `grafana` (:3000), `prometheus-alertmanager` (:9093). Созданы `/etc/prometheus/alert.rules.yml`, правки в `/etc/prometheus/prometheus.yml` (jobs `linux`, `windows`, `rule_files`, `alerting`). Zabbix (L1 №51) продолжает работать.
- **DC01 (10.10.10.10):** установлен `windows_exporter` (:9182), правило брандмауэра.
- **WIN11-CL01 (10.10.10.51):** установлен `windows_exporter` (:9182), правило брандмауэра.
- **ASTRA01 (10.10.10.31):** без изменений, экспортёр не ставили (цель DOWN — ожидаемо).
- **Grafana:** datasource Prometheus, дашборды 1860, 14694, «Vektor — Linux CPU».
- **Журнал:** запись в `C:\Lab\vektor\stand-log.md`.

### Откат

В VMware Workstation на хосте:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-090
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-090
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-090
```

После отката UBU01 вернётся к состоянию с Zabbix, но без Prometheus/Grafana. Запись в журнале о лабораторной оставьте — это история, а не состояние.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** открыть Prometheus и Grafana в интернет или на все интерфейсы без пароля. **К чему приводит:** Prometheus по умолчанию без аутентификации, любой в сети видит все метрики и может выполнять запросы. **Как правильно:** в боевой среде — за reverse proxy с аутентификацией, или включить встроенную basic auth `[ПРОВЕРИТЬ]` в вашей версии, или ограничить брандмауэром по IP. На стенде — только внутренняя сеть 10.10.10.0/24.

2. **Ошибка:** `scrape_interval: 1s` «чтобы точнее». **К чему приводит:** TSDB растёт в разы, диск забивается, Prometheus не успевает. **Как правильно:** 15–60 секунд для инфраструктуры, 5–15 для критичных сервисов. Для точных замеров — histogram, а не частый scrape.

3. **Ошибка:** хранить метрики вечно. **К чему приводит:** диск кончается, Prometheus падает. **Как правильно:** `--storage.tsdb.retention.time=15d` (по умолчанию) или явно задать; для долгого хранения — Thanos/VictoriaMetrics `[ПРОВЕРИТЬ]` (это уже за рамками L2).

4. **Ошибка:** писать алерты без `for`. **К чему приводит:** алерт срабатывает на каждый кратковременный скачок, дежурный перестаёт реагировать («алерт-фатиг»). **Как правильно:** `for: 5m` для большинства правил, кроме критичных (например, `InstanceDown` можно `for: 2m`).

5. **Ошибка:** ставить `windows_exporter` и забыть про брандмауэр. **К чему приводит:** target DOWN, вы думаете, что экспортёр не работает, а он работает — просто порт закрыт. **Как правильно:** сразу после установки — правило `New-NetFirewallRule` и проверка `curl` с UBU01.

6. **Ошибка:** менять `prometheus.yml` и перезапускать без `promtool check config`. **К чему приводит:** синтаксическая ошибка — Prometheus не стартует, мониторинг лежит. **Как правильно:** всегда `promtool check config` и `promtool check rules` перед рестартом.

7. **Ошибка:** путать `rate` и `irate`, применять `rate` к gauge. **К чему приводит:** бессмысленные графики. **Как правильно:** `rate`/`irate` — только к counter'ам; gauge (память, температура) — напрямую или через `avg_over_time`.

8. **Ошибка:** Grafana с дефолтным `admin/admin` в проде. **К чему приводит:** взлом. **Как правильно:** сменить пароль при первом входе, в идеале — LDAP/OAuth-аутентификация.

### Безопасность

- **Не выставляйте Prometheus/Grafana/Alertmanager в интернет.** Это внутренние сервисы. В боевой среде — только через VPN или reverse proxy с TLS и аутентификацией.
- **Метрики — это разведданные.** По ним видно версии ОС, открытые порты, нагрузку, имена служб. Утечка метрик помогает атакующему.
- **Пароли в конфигах.** В `prometheus.yml` и `alertmanager.yml` могут быть токены (Telegram, webhook). Не коммитьте их в Git в открытом виде — используйте `secrets` или переменные окружения (подробнее в уроке 102).
- **Учебный пароль `Lab#2026-vektor`** — только для стенда. В реальной работе пароль администратора Grafana/Prometheus — уникальный, в менеджере секретов (урок 76).

## 7. Вопросы на собеседовании

**Вопрос 1. Чем Prometheus отличается от Zabbix? Когда что выбрать?**

*Как спросят:* «У нас Zabbix, зачем нам Prometheus?» или «Что бы вы поставили в новую инфраструктуру?»

*Ответ:* Prometheus — pull-модель, метки вместо хостов, язык PromQL, TSDB, слабая связность компонентов. Zabbix — push/pull, хосты и шаблоны, готовые триггеры, всё в одном, сильная сторона — SNMP и классические серверы. Prometheus лучше для контейнеров, микросервисов, облака, динамических целей (service discovery). Zabbix — для классической инфраструктуры, сетевого оборудования, где нужен SNMP и готовые шаблоны. На стенде у меня работают оба: Zabbix на UBU01 с L1, Prometheus рядом — я вижу разницу на практике.

*Что хочет услышать интервьюер:* понимание архитектурных различий, а не «Prometheus моднее».

*Красный флаг:* «Prometheus лучше во всём» или «Zabbix устарел».

**Вопрос 2. Что такое экспортёр и зачем он нужен?**

*Как спросят:* «Как вы собираете метрики с Linux-сервера?»

*Ответ:* Экспортёр — HTTP-сервис, отдающий метрики в формате Prometheus на `/metrics`. `node_exporter` для Linux (CPU, память, диски, сеть), `windows_exporter` для Windows, `blackbox_exporter` для проверки доступности по HTTP/ICMP/TCP. Prometheus сам ходит к экспортёру каждые `scrape_interval` секунд. Если приложение не умеет отдавать метрики — пишут свой экспортёр или используют sidecar-паттерн.

*Что хочет услышать интервьюер:* понимание pull-модели и роли экспортёра.

*Красный флаг:* «Экспортёр шлёт метрики в Prometheus» (это push, неверно).

**Вопрос 3. Как написать алерт на высокую загрузку CPU?**

*Как спросят:* «Покажите, как вы настроите алерт».

*Ответ:* В `alert.rules.yml`:
```yaml
- alert: HighCPU
  expr: 100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100) > 85
  for: 5m
  labels:
    severity: warning
  annotations:
    summary: "Высокая загрузка CPU на {{ $labels.instance }}"
```
`expr` — условие, `for` — сколько держаться, `labels` — для маршрутизации в Alertmanager, `annotations` — текст. Prometheus вычисляет, шлёт в Alertmanager, тот маршрутизирует по получателям. Проверяю `promtool check rules` и в UI Prometheus → Alerts.

*Что хочет услышать интервьюер:* понимание `for`, меток и роли Alertmanager.

*Красный флаг:* алерт без `for` или без проверки синтаксиса.

**Вопрос 4. Что такое PromQL и приведите пример?**

*Как спросят:* «Напишите запрос, который покажет свободное место на диске».

*Ответ:* PromQL — язык запросов Prometheus. Пример свободного места в процентах:
```promql
(node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) * 100
```
`rate()` — для counter'ов, `avg by()` — агрегация по метке, `{}` — фильтр по меткам. Для CPU:
```promql
100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
```

*Что хочет услышать интервьюер:* умение писать базовые запросы и понимать разницу counter/gauge.

*Красный флаг:* «PromQL — это SQL» или незнание `rate`.

**Вопрос 5. Как вы проверяете, что мониторинг работает?**

*Как спросят:* «Как понять, что алерты реально приходят?»

*Ответ:* Три уровня: (1) targets в UI Prometheus — все UP; (2) правила в Alerts — Inactive, но видны; (3) искусственно ломаю цель (останавливаю `node_exporter`), жду `for`, вижу Firing, возвращаю — вижу Inactive. Плюс проверяю, что Alertmanager получил алерт (UI `:9093`). На стенде я так и делал — остановил `prometheus-node-exporter` на UBU01, через 2 минуты `InstanceDown` сработал.

*Что хочет услышать интервьюер:* что вы не просто «поставили и забыли», а проверяете end-to-end.

*Красный флаг:* «Алерты приходят сами, я не проверяю».

## 8. Источники (официальная документация)

- **Prometheus** — официальный сайт `prometheus.io`, раздел **Documentation → Getting started**, **Configuration**, **Querying basics**, **Alerting rules**. Поиск: `prometheus configuration scrape_configs`, `prometheus alerting rules for`.
- **PromQL** — `prometheus.io`, раздел **Querying → Query functions** (`rate`, `irate`, `avg_over_time`). Поиск: `promql rate function examples`.
- **node_exporter** — репозиторий `github.com/prometheus/node_exporter`, README и раздел **Collectors**. Поиск: `node_exporter collectors list`.
- **windows_exporter** — `github.com/prometheus-community/windows_exporter`, README, раздел **Installation** и **Collectors**. Поиск: `windows_exporter msi install collectors`.
- **Alertmanager** — `prometheus.io`, раздел **Alerting → Alertmanager**, **Configuration**. Поиск: `alertmanager configuration route receivers`.
- **Grafana** — `grafana.com`, раздел **Docs → Data sources → Prometheus**, **Dashboards → Import**. Поиск: `grafana prometheus datasource setup`, `grafana import dashboard id`.
- **Grafana dashboards** — `grafana.com/grafana/dashboards`, поиск по названиям «Node Exporter Full», «Windows Exporter Dashboard». ID дашбордов `[ПРОВЕРИТЬ]` на момент чтения.
- **promtool** — `prometheus.io`, раздел **Command-line → promtool**. Поиск: `promtool check config rules`.
- **Zabbix (для сравнения)** — `zabbix.com/documentation`, раздел **Manual → Configuration → Hosts**. Поиск: `zabbix vs prometheus comparison`.
