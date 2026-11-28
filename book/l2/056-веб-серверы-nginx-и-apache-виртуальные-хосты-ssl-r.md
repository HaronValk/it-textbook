# Веб-серверы: Nginx и Apache, виртуальные хосты, SSL, reverse proxy, логи

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, приоритет «Средний»:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Открываю в браузере внутренний портал `portal.corp.vektor.lab` — Chrome пишет "NET::ERR_CERT_AUTHORITY_INVALID", а в Firefox вообще пустая страница. Вчера работало. Мне до обеда нужны формы отчётности».
> **Срочность:** Средняя, но с дедлайном.

Портал — это учебный веб-сервер на UBU01, который вы же и подняли. Значит, разбираться вам. В реальной работе L2-инженер постоянно сталкивается с веб-серверами: внутренние порталы, админки 1С, Zabbix, GitLab, тестовые стенды, реверс-прокси перед сервисами. Даже если веб — не ваша основная зона, вы обязаны уметь: посмотреть, что слушает порт 80/443, найти нужный виртуальный хост, проверить сертификат, прочитать `access.log` и `error.log`, понять, отвечает ли сам nginx или бэкенд за ним.

После этой главы вы сможете: поднять nginx и Apache на UBU01, настроить два виртуальных хоста на одном IP, выпустить самоподписанный сертификат и включить HTTPS, поставить nginx реверс-прокси перед Apache, разобрать логи и найти причину 502/403/SSL-ошибки. Это ровно тот набор, который на собеседовании L2 звучит как «расскажите, что вы делали с nginx».

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Веб-сервер — программа, которая слушает TCP-порт, принимает HTTP-запрос, отдаёт HTTP-ответ. Всё остальное — детали.

**Порты и протоколы.** HTTP — TCP/80, HTTPS — TCP/443 (HTTP внутри TLS). TLS-рукопожатие: клиент и сервер договариваются о версии, шифрах, сервер присылает сертификат, клиент проверяет цепочку до доверенного корневого ЦС. Если корневой ЦС не в хранилище клиента — браузер ругается `ERR_CERT_AUTHORITY_INVALID`. Именно это и в заявке.

**Виртуальные хосты (VirtualHost / server block).** Один IP, один порт — много сайтов. Сервер различает их по заголовку `Host:` в HTTP-запросе. В Apache это `<VirtualHost>`, в nginx — `server { ... }`. Если хост не совпал ни с одним — срабатывает «хост по умолчанию» (первый в конфиге или помеченный `default_server`).

**Reverse proxy.** nginx стоит «спереди», принимает запросы на 80/443, а сам обращается к бэкенду (Apache, приложение на 8080 и т.п.) и возвращает ответ клиенту. Зачем: TLS-терминация в одном месте, кэш, балансировка, скрытие бэкенда, единая точка логирования. Ключевая директива — `proxy_pass`.

**Логи.** У nginx два основных: `access.log` (кто, что, когда, код ответа) и `error.log` (ошибки самого nginx и бэкенда). У Apache — `access.log` и `error.log` в `/var/log/apache2/`. Формат access-лога (combined) — это ровно то, что вы уже видели в Wireshark и Zabbix-агентах: `IP - - [дата] "МЕТОД путь HTTP/версия" код размер "referer" "user-agent"`.

Схема стенда после этой лабораторной:

```text
   WIN11-CL01 (10.10.10.51)          UBU01 (10.10.10.30)
   браузер ivanov                    ┌─────────────────────────────┐
        │                            │ nginx :80 :443              │
        │  https://portal...         │  server portal.corp...      │
        ├───────────────────────────▶│  server reports.corp...     │
        │                            │  proxy_pass → 127.0.0.1:8080│
        │                            │        │                    │
        │                            │        ▼                    │
        │                            │ Apache :8080 (backend)      │
        │                            │  /var/www/portal            │
        │                            │  /var/www/reports           │
        │                            └─────────────────────────────┘
```

**Где живут конфиги.** nginx (Ubuntu): `/etc/nginx/nginx.conf`, сайты — `/etc/nginx/sites-available/` (доступные) и `/etc/nginx/sites-enabled/` (включённые симлинками). Apache: `/etc/apache2/apache2.conf`, сайты — `/etc/apache2/sites-available/` и `sites-enabled/`, модули — `a2enmod`/`a2dismod`, сайты — `a2ensite`/`a2dissite`.

**SSL-сертификаты.** На стенде — самоподписанный (self-signed) через `openssl`. В продакшене — от удостоверяющего центра (Let's Encrypt, коммерческий ЦС, в РФ — УЦ Минцифры, КриптоПро УЦ). Самоподписанный браузер не доверяет, потому что его нет в хранилище корневых. Это нормально для теста и ненормально для пользователей.

## 3. Аналогия из жизни

Представьте ресепшн бизнес-центра. На входе — охранник (nginx). Он смотрит на бейдж посетителя (заголовок `Host`) и решает, в какой офис его направить: «portal» — в кабинет 101, «reports» — в кабинет 102. Если бейджа нет или он непонятный — отправляет в офис по умолчанию. Внутри офиса сидит секретарь (Apache), который уже знает, где лежат документы (файлы в `/var/www/...`). Охрана на входе проверяет паспорт (TLS-сертификат) — если паспорт выдан конторой, которую посетитель не знает, он отказывается заходить (ошибка сертификата). Журнал посещений на ресепшн — это `access.log`, а жалобы охраны «посетитель пришёл, а в офисе никого» — `error.log` с кодом 502.

Где аналогия ломается: охранник не кэширует ответы и не умеет отдавать статику сам, а nginx умеет и то, и другое — поэтому на реальных стендах он часто и «охрана», и «секретарь» одновременно.

## 4. Практика и команды

Все команды — на UBU01 под `adm.student` через `sudo`. Пароль стенда `Lab#2026-vektor`.

**1. Что слушает порты 80/443 и кто это.**

```bash
sudo ss -tlnp | grep -E ':(80|443|8080)\b'
```

`-t` TCP, `-l` слушающие, `-n` без резолва, `-p` показать процесс. Пример вывода:

```text
LISTEN 0  511  0.0.0.0:80   0.0.0.0:*  users:(("nginx",pid=1234,fd=6))
LISTEN 0  511  0.0.0.0:443  0.0.0.0:*  users:(("nginx",pid=1234,fd=7))
```

Смотрим: кто именно держит порт. Если `nginx` не запущен — пусто, и это первая гипотеза.

**2. Проверить конфиг nginx перед перезагрузкой.**

```bash
sudo nginx -t
```

Вывод: `nginx: configuration file /etc/nginx/nginx.conf test is successful` или строка с файлом и номером строки, где ошибка. **Всегда** перед `reload`. В продакшене `reload` без `-t` — способ уронить сайт на ровном месте.

**3. Перезагрузить/перезапустить nginx.**

```bash
sudo systemctl reload nginx    # мягкая перезагрузка, соединения не рвутся
sudo systemctl restart nginx   # жёсткий рестарт
sudo systemctl status nginx --no-pager
```

`reload` перечитывает конфиг без обрыва соединений — это то, что нужно в 95% случаев. `restart` — когда меняли модули или nginx завис.

**4. Включить сайт в nginx (симлинк).**

```bash
sudo ln -s /etc/nginx/sites-available/portal.conf /etc/nginx/sites-enabled/portal.conf
sudo nginx -t && sudo systemctl reload nginx
```

В Debian/Ubuntu сайты лежат в `sites-available`, а работают только те, что симлинкнуты в `sites-enabled`. Забыть симлинк — классика: конфиг есть, а сайт не отвечает.

**5. Проверить ответ локально с заголовками.**

```bash
curl -I http://127.0.0.1/
curl -kI https://portal.corp.vektor.lab/
```

`-I` — только заголовки (HEAD), `-k` — игнорировать проверку сертификата (для самоподписанного). Пример:

```text
HTTP/1.1 200 OK
Server: nginx/1.24.0 (Ubuntu)
Content-Type: text/html
```

Смотрим код (200/301/403/502) и `Server`. Если `Server: Apache` — значит, вы попали на бэкенд напрямую, а не через nginx.

**6. Проверить сертификат снаружи.**

```bash
openssl s_client -connect portal.corp.vektor.lab:443 -servername portal.corp.vektor.lab </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates
```

`-servername` передаёт SNI (Server Name Indication) — без него сервер может отдать не тот сертификат. Вывод примерно:

```text
subject=CN = portal.corp.vektor.lab
issuer=CN = portal.corp.vektor.lab
notBefore=...  notAfter=...
```

Если `issuer` = `subject` — сертификат самоподписанный, браузер будет ругаться. Это ожидаемо на стенде.

**7. Хвост логов nginx.**

```bash
sudo tail -n 20 /var/log/nginx/access.log
sudo tail -n 20 /var/log/nginx/error.log
```

В access-логе ищем код ответа (поле после пути). В error-логе — строки `connect() failed`, `upstream timed out`, `SSL_do_handshake() failed`. Это прямые подсказки.

**8. Apache: включить модули и сайт.**

```bash
sudo a2enmod proxy proxy_http ssl headers
sudo a2ensite reports.conf
sudo apache2ctl configtest
sudo systemctl reload apache2
```

`a2enmod` включает модуль (создаёт симлинк в `mods-enabled`), `a2ensite` — сайт. `configtest` — аналог `nginx -t`. Без `proxy_http` Apache не сможет работать как бэкенд за реверс-прокси.

**9. Логи Apache.**

```bash
sudo tail -n 20 /var/log/apache2/access.log
sudo tail -n 20 /var/log/apache2/error.log
```

Формат тот же, что у nginx. Если nginx проксирует на Apache — в логе Apache вы увидите IP `127.0.0.1` (запросы приходят от nginx), а не клиента. Это нормально; реальный IP передаётся заголовком `X-Forwarded-For`, если его настроить.

**10. Проверить, что бэкенд жив, до того как лезть в nginx.**

```bash
curl -I http://127.0.0.1:8080/
```

Если Apache на 8080 не отвечает — nginx будет отдавать 502, и проблема не в nginx. Это первое, что проверяет L2 при 502.

**11. Смотреть, что реально отдаётся клиенту (полный ответ).**

```bash
curl -v http://portal.corp.vektor.lab/ 2>&1 | head -n 30
```

`-v` показывает и запрос, и ответ, и заголовки. Удобно, когда `-I` даёт 200, а браузер — пустую страницу (значит, проблема в теле или в JS, а не в HTTP).

**12. Проверить конфиг на «какой server-блок сработает».**

```bash
sudo nginx -T | grep -n 'server_name'
```

`-T` выводит весь собранный конфиг (с учётом include). Быстро видно, какие `server_name` объявлены и в каком порядке — первый совпавший и есть хост по умолчанию.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

Стенд в состоянии перед L2 №56 (по хронологии L1 + L2 №1–55):

- **UBU01** (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student` с sudo). На нём уже стоит Zabbix-сервер (L1 №51), GLPI (L1 №70), Docker (L1 №82), Prometheus/Grafana в контейнерах (L1 №86). **Порт 80 уже занят** — это важно, ниже объясню, как с этим жить.
- **WIN11-CL01** (10.10.10.51, Windows 11, домен `corp.vektor.lab`, учётка `ivanov`). Браузер есть.
- **DC01** (10.10.10.10) — DNS-сервер для `corp.vektor.lab`. Записи `portal` и `reports` в зоне **пока нет** — создадим в шагах.
- **GW01** (10.10.10.3) — маршрутизатор, но DMZ-веб-сервер WEB01 (10.10.20.10) появится только в этом же уроке по хронологии — **в лабораторной его не используем**, всё делаем на UBU01.

Проверьте, что на UBU01 установлены `nginx`, `apache2`, `openssl`:

```bash
dpkg -l | grep -E '^(ii)\s+(nginx|apache2|openssl)\s'
```

Если nginx или apache2 нет — `sudo apt update && sudo apt install -y nginx apache2 openssl`. Пакеты в стандартных репозиториях Ubuntu 24.04, из РФ доступны.

### Снапшот

В VMware Workstation на хосте, при выключенных ВМ (или через `vmrun`):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-056
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-056
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-056
```

Вторая строка для WIN11-CL01 не сработает (ВМ зашифрована из-за vTPM) — используйте третью с `-vp`. Снапшот DC01 делать не обязательно, но если будете менять DNS — сделайте и там.

### Шаги

1. **На DC01 — добавить DNS-записи.** На DC01 (под `adm.student`, доменный админ) откройте `dnsmgmt.msc` → зона `corp.vektor.lab` → «Создать узел (A)»:
    - `portal` → 10.10.10.30
    - `reports` → 10.10.10.30

    Ожидаемо: обе записи видны в зоне. Проверка с WIN11-CL01: `nslookup portal.corp.vektor.lab` → `Address: 10.10.10.30`.

2. **На UBU01 — освободить порт 80 для nginx.** Zabbix и GLPI уже слушают 80 (через Apache или nginx — зависит от того, как ставили в L1 №51/№70). Проверьте:

    ```bash
    sudo ss -tlnp | grep ':80 '
    ```

    Если порт занят Apache от GLPI — переведите Apache на 8080 (он нам и нужен как бэкенд):

    ```bash
    sudo sed -i 's/^Listen 80$/Listen 8080/' /etc/apache2/ports.conf
    sudo grep -R 'VirtualHost \*:80' /etc/apache2/sites-enabled/ | head
    ```

    Для каждого найденного файла замените `*:80` на `*:8080` (например, `sudo sed -i 's/\*:80/*:8080/' /etc/apache2/sites-enabled/000-default.conf`). Затем:

    ```bash
    sudo apache2ctl configtest && sudo systemctl restart apache2
    sudo ss -tlnp | grep ':8080 '
    ```

    Ожидаемо: Apache слушает 8080, порт 80 свободен. **Внимание:** если Zabbix тоже на Apache — он переедет на 8080 вместе с ним, и веб-интерфейс Zabbix станет `http://10.10.10.30:8080/zabbix`. Это нормально для стенда; в продакшене так не делают — сервисы разводят по разным портам/хостам осознанно. `[ПРОВЕРИТЬ]` конкретный путь Zabbix в вашей установке.

3. **На UBU01 — создать каталоги сайтов и тестовые страницы.**

    ```bash
    sudo mkdir -p /var/www/portal /var/www/reports
    echo '<h1>Portal Vektor</h1>' | sudo tee /var/www/portal/index.html
    echo '<h1>Reports Vektor</h1>' | sudo tee /var/www/reports/index.html
    sudo chown -R www-data:www-data /var/www/portal /var/www/reports
    ```

    Ожидаемо: два файла, владелец `www-data` (пользователь, под которым работает nginx/Apache).

4. **На UBU01 — самоподписанный сертификат.**

    ```bash
    sudo mkdir -p /etc/ssl/vektor
    sudo openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
      -keyout /etc/ssl/vektor/portal.key \
      -out /etc/ssl/vektor/portal.crt \
      -subj "/CN=portal.corp.vektor.lab"
    sudo chmod 600 /etc/ssl/vektor/portal.key
    ```

    `-x509` — самоподписанный, `-nodes` — без пароля на ключ (иначе nginx не прочитает), `-days 365` — срок, `-subj` — сразу CN без интерактивных вопросов. Ожидаемо: два файла, ключ с правами 600.

5. **На UBU01 — конфиг nginx для portal (HTTPS + прокси на Apache).** Создайте `/etc/nginx/sites-available/portal.conf`:

    ```nginx
    server {
        listen 80;
        server_name portal.corp.vektor.lab;
        return 301 https://$host$request_uri;
    }

    server {
        listen 443 ssl;
        server_name portal.corp.vektor.lab;

        ssl_certificate     /etc/ssl/vektor/portal.crt;
        ssl_certificate_key /etc/ssl/vektor/portal.key;

        location / {
            proxy_pass http://127.0.0.1:8080/;
            proxy_set_header Host $host;
            proxy_set_header X-Forwarded-For $remote_addr;
        }
    }
    ```

    Включите и проверьте:

    ```bash
    sudo ln -s /etc/nginx/sites-available/portal.conf /etc/nginx/sites-enabled/portal.conf
    sudo nginx -t && sudo systemctl reload nginx
    ```

    Ожидаемо: `test is successful`, nginx перечитал конфиг. На 80 — редирект на 443, на 443 — прокси на Apache 8080.

6. **На UBU01 — второй виртуальный хост reports (только HTTP, статика).** Создайте `/etc/nginx/sites-available/reports.conf`:

    ```nginx
    server {
        listen 80;
        server_name reports.corp.vektor.lab;
        root /var/www/reports;
        index index.html;
        access_log /var/log/nginx/reports.access.log;
        error_log  /var/log/nginx/reports.error.log;
    }
    ```

    Включите, проверьте, перезагрузите (как в шаге 5). Ожидаемо: `http://reports.corp.vektor.lab/` отдаёт «Reports Vektor» напрямую из nginx, без Apache.

7. **На WIN11-CL01 — проверить из браузера.** Откройте `http://reports.corp.vektor.lab/` — должна открыться страница «Reports Vektor». Откройте `https://portal.corp.vektor.lab/` — браузер покажет предупреждение о сертификате (`NET::ERR_CERT_AUTHORITY_INVALID` в Chrome). Нажмите «Дополнительно» → «Перейти» — увидите «Portal Vektor». Это **ожидаемое** поведение для самоподписанного сертификата.

8. **На UBU01 — посмотреть логи после визитов.**

    ```bash
    sudo tail -n 5 /var/log/nginx/access.log
    sudo tail -n 5 /var/log/nginx/reports.access.log
    sudo tail -n 5 /var/log/nginx/error.log
    ```

    Ожидаемо: в `access.log` — запросы к portal (код 301 с 80, 200 с 443), в `reports.access.log` — запросы к reports. В `error.log` — пусто или строки про SSL-предупреждения от браузера (это нормально).

9. **На UBU01 — проверить, что Apache видит запросы от nginx.**

    ```bash
    sudo tail -n 5 /var/log/apache2/access.log
    ```

    Ожидаемо: записи с IP `127.0.0.1` (это nginx проксирует). Если хотите видеть реальный IP клиента — в конфиге nginx уже передаётся `X-Forwarded-For`, но Apache по умолчанию его не использует; это тема отдельной настройки `mod_remoteip` `[ПРОВЕРИТЬ]`.

10. **На UBU01 — зафиксировать в `stand-log.md`.** На хосте в `C:\Lab\vektor\stand-log.md` добавьте запись:

    ```markdown
    ## L2 №56 — Веб-серверы
    - UBU01: nginx на 80/443, Apache переведён на 8080 (бэкенд)
    - Виртуальные хосты: portal.corp.vektor.lab (HTTPS+proxy), reports.corp.vektor.lab (HTTP, статика)
    - Сертификат: /etc/ssl/vektor/portal.crt (self-signed, CN=portal.corp.vektor.lab)
    - DC01: DNS A-записи portal, reports → 10.10.10.30
    ```

### Проверка

- [ ] `sudo nginx -t` на UBU01 — `test is successful`.
- [ ] `sudo ss -tlnp | grep -E ':(80|443|8080)\b'` — nginx на 80/443, Apache на 8080.
- [ ] `curl -kI https://portal.corp.vektor.lab/` с UBU01 — код 200, `Server: nginx`.
- [ ] `curl -I http://reports.corp.vektor.lab/` с UBU01 — код 200, содержимое «Reports Vektor».
- [ ] `openssl s_client -connect portal.corp.vektor.lab:443 -servername portal.corp.vektor.lab </dev/null` — сертификат с CN=portal.corp.vektor.lab.
- [ ] С WIN11-CL01 `nslookup portal.corp.vektor.lab` и `nslookup reports.corp.vektor.lab` — оба на 10.10.10.30.
- [ ] В `/var/log/nginx/access.log` есть записи о запросах с WIN11-CL01.
- [ ] В `/var/log/apache2/access.log` есть записи с 127.0.0.1 (запросы от nginx).
- [ ] Запись в `stand-log.md` добавлена.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Портал `https://portal.corp.vektor.lab/` открывается, но вместо форм — "502 Bad Gateway". Вчера работало, я ничего не трогал».
> **Срочность:** Высокая.

**Как воспроизвести поломку.** На UBU01 остановите Apache (бэкенд), nginx оставьте работать:

```bash
sudo systemctl stop apache2
```

Теперь `https://portal.corp.vektor.lab/` отдаёт 502 Bad Gateway — nginx не может достучаться до `127.0.0.1:8080`.

**Диагностика по шагам.**

1. С WIN11-CL01: `curl -kI https://portal.corp.vektor.lab/` → `HTTP/1.1 502 Bad Gateway`, `Server: nginx`. Значит, nginx жив, проблема за ним.
2. На UBU01: `sudo ss -tlnp | grep ':8080 '` → пусто. Бэкенд не слушает.
3. `sudo systemctl status apache2 --no-pager` → `Active: inactive (dead)` или `failed`. Причина найдена.
4. `sudo tail -n 30 /var/log/nginx/error.log` → строки вида `connect() failed (111: Connection refused) while connecting to upstream`. Подтверждает: nginx не может подключиться к 8080.
5. `sudo journalctl -u apache2 -n 50 --no-pager` → смотрим, почему Apache упал (например, синтаксическая ошибка в конфиге после чьей-то правки, или OOM).

**Решение.** Если Apache просто остановлен — `sudo systemctl start apache2`. Если упал из-за конфига — `sudo apache2ctl configtest`, исправить ошибку, `sudo systemctl restart apache2`. Проверить: `curl -I http://127.0.0.1:8080/` → 200, затем `curl -kI https://portal.corp.vektor.lab/` → 200.

**Ответ пользователю:** «Портал снова работает. Причина была в остановленном бэкенд-сервисе на стороне сервера, nginx отдавал 502, потому что не мог до него достучаться. Сервис перезапущен, доступ восстановлен. Если повторится — сообщите, посмотрим журналы».

**Закрытие заявки.** Категория «Веб-сервисы», решение — «перезапуск apache2, причина — остановка службы», в базе знаний добавить runbook: «502 на портале → проверить `ss -tlnp | grep 8080` → `systemctl status apache2` → `journalctl -u apache2`».

### Что изменилось на стенде

- **UBU01:** nginx слушает 80/443, Apache переведён на 8080 (бэкенд). Добавлены виртуальные хосты `portal.corp.vektor.lab` (HTTPS + reverse proxy на Apache) и `reports.corp.vektor.lab` (HTTP, статика). Каталоги `/var/www/portal`, `/var/www/reports`. Сертификат `/etc/ssl/vektor/portal.crt` (self-signed). Логи `/var/log/nginx/reports.access.log`, `reports.error.log`.
- **DC01:** в зоне `corp.vektor.lab` добавлены A-записи `portal` и `reports` → 10.10.10.30.
- **WIN11-CL01:** изменений в системе нет, только браузерные визиты.
- **stand-log.md:** запись о L2 №56.

### Откат

В VMware Workstation: правый клик по UBU01 → Snapshot Manager → выбрать `before-l2-056` → Revert. То же для WIN11-CL01 (если делали снапшот). Через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-056
```

Если откатывать не хочется, а нужно только убрать веб-стенд: `sudo rm /etc/nginx/sites-enabled/portal.conf /etc/nginx/sites-enabled/reports.conf`, вернуть Apache на 80 (`Listen 80` в `ports.conf`, `*:80` в сайтах), `sudo systemctl reload nginx apache2`. DNS-записи на DC01 удалить вручную.

## 6. Ошибки новичков и безопасность

1. **`systemctl restart nginx` без `nginx -t`.** → Синтаксическая ошибка в конфиге, nginx не стартует, все сайты лежат. → Всегда `sudo nginx -t && sudo systemctl reload nginx`.
2. **Забыть симлинк в `sites-enabled`.** → Конфиг написан, `nginx -t` проходит, а сайт не отвечает. → Проверять `ls -l /etc/nginx/sites-enabled/` и `nginx -T | grep server_name`.
3. **Путать 502 и 504.** → 502 — бэкенд не отвечает (не слушает/упал), 504 — бэкенд отвечает, но медленно (таймаут). → Смотреть `error.log`: `Connection refused` vs `upstream timed out`.
4. **Класть приватный ключ с правами 644.** → Любой пользователь читает ключ, TLS-защита фиктивна. → `chmod 600` на `.key`, владелец root.
5. **Считать самоподписанный сертификат «рабочим».** → Пользователи видят предупреждение, часть приложений отказывается подключаться. → В продакшене — сертификат от ЦС; на стенде — предупреждать пользователей и/или импортировать корневой сертификат в доверенные (это уже тема PKI, L2 №15).
6. **Проксировать на `localhost` вместо `127.0.0.1`.** → Если в системе IPv6 включён, `localhost` может резолвиться в `::1`, а Apache слушает только IPv4 — 502. → В `proxy_pass` писать явный `127.0.0.1:8080`.
7. **Не передавать `Host` в бэкенд.** → Бэкенд видит `Host: 127.0.0.1:8080`, ломаются виртуальные хосты и редиректы. → `proxy_set_header Host $host;`.
8. **Оставлять `autoindex on` на проде.** → Листинг каталогов, утечка структуры. → Только осознанно и только на тесте.

**Безопасность.** В боевой среде нельзя: открывать наружу админку без аутентификации, использовать самоподписанные сертификаты для пользовательских сервисов, хранить ключи в Git, отключать TLS «потому что медленно», ставить `proxy_pass` на внешний хост без проверки. На стенде мы делаем самоподписанный сертификат и `curl -k` — это учебные упрощения; в реальной работе `-k` в скриптах мониторинга — способ не заметить истёкший сертификат.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем nginx отличается от Apache и когда что выбирать?»**

Ответ: Apache — процессно/поточно-ориентированный, гибкий, много модулей, `.htaccess`, удобен для приложений на PHP. nginx — событийно-ориентированный, асинхронный, отлично держит много одновременных соединений и статику, часто ставится реверс-прокси перед Apache или приложением. На практике: статика и балансировка — nginx, legacy PHP-приложение с `.htaccess` — Apache, часто вместе.

*Что хочет услышать интервьюер:* понимание архитектурной разницы (события vs процессы/потоки), а не заученный лозунг «nginx быстрее».

*Красный флаг:* «nginx лучше во всём» без аргументов или путаница в том, кто такие worker-процессы.

**Вопрос 2. «Пользователь видит 502. Ваши действия?»**

Ответ: 502 — nginx не получил валидный ответ от upstream. Смотрю `error.log` nginx (`Connection refused` / `timed out`), проверяю `ss -tlnp` на порту бэкенда, `systemctl status` бэкенда, `curl` бэкенд напрямую с сервера. Если бэкенд лежит — поднимаю, если слушает не тот порт — правлю `proxy_pass`, если таймаут — смотрю нагрузку и таймауты.

*Что хочет услышать интервьюер:* чёткий порядок «nginx → upstream → бэкенд», а не «перезагрузил nginx, помогло».

*Красный флаг:* «перезапустил nginx» как единственное действие.

**Вопрос 3. «Как на одном IP разместить несколько сайтов?»**

Ответ: виртуальные хосты по заголовку `Host`. В nginx — блоки `server` с разными `server_name`, в Apache — `<VirtualHost>` с `ServerName`. Для HTTPS нужен SNI, иначе сервер не поймёт, какой сертификат отдать. Хост по умолчанию — первый в конфиге или помеченный `default_server`.

*Что хочет услышать интервьюер:* понимание `Host` и SNI, а не только «создать два конфига».

*Красный флаг:* не знать, что для HTTPS на одном IP нужен SNI.

**Вопрос 4. «Что такое reverse proxy и зачем он нужен?»**

Ответ: сервер принимает запрос клиента и сам обращается к бэкенду, возвращая ответ. Даёт: TLS-терминацию в одном месте, кэш, сжатие, балансировку, скрытие бэкенда, единое логирование, ограничение методов/размеров. Пример — nginx перед Apache или перед приложением на 8080.

*Что хочет услышать интервьюер:* что вы понимаете «зачем», а не только «какая директива».

*Красный флаг:* путать reverse proxy с forward proxy (прокси для клиентов наружу).

**Вопрос 5. «Как проверить, что сертификат на сайте валиден и не истекает?»**

Ответ: `openssl s_client -connect host:443 -servername host` — смотрю issuer, subject, даты. Снаружи — `curl -vI https://host` без `-k`, чтобы увидеть ошибку проверки. В мониторинге — проверка срока действия (Zabbix-триггер на `notAfter`). На стенде у меня был самоподписанный сертификат, и я специально проверял, что браузер ругается — это ожидаемо.

*Что хочет услышать интервьюер:* что вы умеете проверять цепочку и срок, а не только «браузер показал замочек».

*Красный флаг:* «сертификат всегда валиден, если сайт открывается» — неверно, браузер может игнорировать ошибку после клика.

## 8. Источники (официальная документация)

- **nginx.org** — раздел «Documentation» → «Beginner's Guide», «Admin Guide»; поиск: `nginx reverse proxy ssl server_name`.
- **nginx.org** — «Module ngx_http_proxy_module» (директивы `proxy_pass`, `proxy_set_header`); поиск: `nginx proxy_pass upstream`.
- **httpd.apache.org** — «Apache HTTP Server Documentation» → «Virtual Hosts», «SSL/TLS Strong Encryption»; поиск: `apache virtualhost ssl howto`.
- **ubuntu.com/server/docs** — «How to install and configure nginx», «Apache»; поиск: `ubuntu server nginx apache documentation`.
- **openssl.org/docs** — `openssl req`, `openssl s_client`; поиск: `openssl req x509 self-signed certificate`.
- **man7.org** — `man 5 nginx` (если пакет ставит man-страницу) `[ПРОВЕРИТЬ]`, `man 8 apache2ctl`; поиск: `man nginx configuration`.
- **Mozilla SSL Configuration Generator** (ssl-config.mozilla.org) — генератор конфигов TLS для nginx/Apache; поиск: `mozilla ssl config generator nginx`.
