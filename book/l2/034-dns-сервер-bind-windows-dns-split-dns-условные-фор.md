# DNS-сервер: BIND/Windows DNS, split-DNS, условные форвардеры, кэширование и диагностика

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`: «Пользователь: Петрова (HR), ВМ WIN10-CL02. Что написала: "Открываю внутренний портал `portal.corp.vektor.lab` — не открывается, пишет "не удаётся найти сайт". А `yandex.ru` открывается. Утром всё работало. Срочность: высокая, у меня отчёт до обеда"».

Вот это «одно открывается, другое нет» — классический симптом DNS-проблемы. DNS (Domain Name System, система доменных имён) — та самая служба, которая превращает `portal.corp.vektor.lab` в IP-адрес. Когда она ломается, у пользователя «не работает интернет», хотя физически сеть жива: пинг по IP идёт, а по имени — нет.

На стенде «Вектора» DNS-сервер живёт на DC01 (10.10.10.10), зона `corp.vektor.lab` создана ещё в L1 №34, а в L1 №42 стала AD-интегрированной. В L2 №19 ты уже разбирал DNS «для AD» — зачем контроллеру домена нужен DNS и как устроены SRV-записи. Сейчас другая задача: научиться **администрировать и диагностировать** DNS как сервис. После главы ты будешь уметь: читать зону, настраивать форвардеры и условные форвардеры, понимать кэширование и TTL, делать split-DNS (разные ответы для внутренних и внешних клиентов), а также разбирать заявки вида «не открывается сайт» за 5 минут, а не за час.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

DNS — распределённая иерархическая база. Клиент (резолвер) спрашивает сервер, сервер либо знает ответ (у него есть зона или кэш), либо идёт спрашивать дальше.

**Ключевые роли сервера:**
- **Authoritative (авторитативный)** — «хозяин» зоны. Для `corp.vektor.lab` это DC01: он знает все записи зоны и отвечает за них.
- **Recursive / caching resolver** — не хозяин, но умеет ходить по цепочке (root → .ru → yandex.ru) и кэшировать ответы. На стенде эту роль для внешних имён выполняет **форвардер** — DC01 пересылает запросы на 77.88.8.8 (Яндекс.DNS), а не рекурсирует сам.
- **Forwarder (форвардер)** — «передай дальше». Настраивается на вкладке Forwarders в Windows DNS или директивой `forwarders` в BIND.
- **Conditional forwarder (условный форвардер)** — «для зоны X спрашивай сервер Y, для остального — по общим форвардерам». Нужен, когда есть партнёрская зона или филиал со своим DNS.

**Порты и протоколы:** UDP/53 для обычных запросов, TCP/53 для больших ответов (DNSSEC, зоны > 512 байт) и для AXFR (передача зоны). DNS поверх TLS (DoT) — TCP/853, поверх HTTPS (DoH) — TCP/443; на стенде не настраиваем, но знать надо.

**Типы записей, которые ты будешь видеть:** A (имя → IPv4), AAAA (→ IPv6), CNAME (алиас), MX (почта), PTR (обратная, IP → имя), SRV (службы, критично для AD), TXT (произвольный текст, SPF/DKIM), SOA (начало зоны, содержит serial и TTL), NS (серверы зоны).

**Кэширование и TTL.** Каждый ответ несёт TTL (time to live, время жизни в секундах). Резолвер хранит ответ TTL секунд, потом забывает. Уменьшил TTL — изменения разойдутся быстрее, но нагрузка на серверы вырастет. На стенде TTL по умолчанию у Windows DNS — 1 час для A-записей [ПРОВЕРИТЬ в твоей версии], у SOA — 1 час.

**Split-DNS (split-horizon, раздельный горизонт).** Одно и то же имя отдаёт разные ответы в зависимости от того, кто спрашивает. Внутри — `portal.corp.vektor.lab` → 10.10.10.20 (внутренний FS01), снаружи — публичный IP. На стенде это делается двумя способами: (а) две зоны на разных серверах, (б) одна зона на DC01, но внешние клиенты её не видят (нет публикации наружу). Второй вариант — то, что у нас уже есть по факту.

**Схема запроса на стенде:**

```text
WIN10-CL02 (10.10.10.52, DNS=10.10.10.10)
   |
   | 1. query A portal.corp.vektor.lab
   v
DC01 (10.10.10.10, DNS-сервер, зона corp.vektor.lab)
   |
   +-- 2a. Есть в зоне? -> ответ authoritative
   |
   +-- 2b. Нет в зоне, но есть в кэше? -> ответ из кэша (TTL--)
   |
   +-- 2c. Нет нигде -> forwarder 77.88.8.8
                              |
                              v
                        Яндекс.DNS -> корневые -> .ru -> yandex.ru
                              |
                              v
                        ответ возвращается, DC01 кэширует
```

**BIND vs Windows DNS.** BIND — самый распространённый DNS-сервер в мире, работает на Linux (на стенде — на UBU01, если захочешь потренироваться). Конфиг — текстовый (`/etc/bind/named.conf`), зоны — файлы в `/var/cache/bind/`. Windows DNS — графический, интегрирован с AD, зоны хранятся в AD (AD-integrated) и реплицируются между DC01 и DC02. Логика одна, синтаксис разный. На собеседовании L2 часто просят сравнить.

## 3. Аналогия из жизни

Представь справочную города. Ты звонишь и спрашиваешь: «Дай телефон бухгалтерии "Вектора"». Оператор (DNS-сервер) сначала смотрит в свою картотеку (зона) — если бухгалтерия в его городе, отвечает сразу. Если нет — смотрит в блокнотик недавних запросов (кэш): «вчера я этот номер уже давал, вот он». Если и там нет — звонит в областную справочную (форвардер), а та — в федеральную. Условный форвардер — это когда у оператора есть отдельная договорённость: «по всем питерским номерам звони вот в ту питерскую справочную, а не в общую». Split-DNS — когда у оператора две картотеки: одна для «своих» (внутренние номера), другая для «чужих» (публичные). Аналогия ломается на DNSSEC и на кэше отрицательных ответов: справочная ещё и запоминает, что «такого номера нет», и какое-то время не переспрашивает.

## 4. Практика и команды

Все команды — на существующих ВМ. Windows-команды выполняй на WIN11-CL01 или WIN10-CL02 (клиенты), серверные — на DC01. Linux — на UBU01.

**1. Посмотреть, какой DNS настроен у клиента.**

```powershell
Get-DnsClientServerAddress -AddressFamily IPv4 | Format-Table InterfaceAlias, ServerAddresses
```

Ключ `-AddressFamily IPv4` фильтрует по IPv4. В выводе ищи `ServerAddresses = {10.10.10.10}`. Если там пусто или чужой адрес — вот и причина «не открывается сайт».

**2. Проверить резолв имени.**

```powershell
Resolve-DnsName portal.corp.vektor.lab
Resolve-DnsName yandex.ru -Server 10.10.10.10
```

`-Server` — спросить конкретный сервер, минуя локальный кэш. Смотри `Name`, `Type`, `IPAddress`, `TTL`. Если `portal` не резолвится, а `yandex.ru` — да, проблема в зоне `corp.vektor.lab` на DC01, а не в сети.

**3. Классический `nslookup` (есть везде, включая Linux).**

```cmd
nslookup portal.corp.vektor.lab
nslookup portal.corp.vektor.lab 10.10.10.10
nslookup -type=SOA corp.vektor.lab
nslookup -type=SRV _ldap._tcp.corp.vektor.lab
```

`nslookup имя сервер` — спросить конкретный сервер. `-type=` — тип записи. SRV-запись `_ldap._tcp` должна указывать на DC01 — это признак, что DNS для AD в порядке.

**4. Очистить кэш резолвера на клиенте.**

```powershell
Clear-DnsClientCache
ipconfig /flushdns
```

Обе команды делают одно и то же. Первое, что делаешь при «утром работало, сейчас нет» — сбрасываешь кэш и проверяешь снова.

**5. Посмотреть кэш резолвера.**

```powershell
Get-DnsClientCache | Where-Object Entry -like '*vektor*'
```

Показывает, что клиент уже закэшировал. Если там старый IP, а на сервере новый — вот и «сайт не открывается»: клиент ходит на старый адрес.

**6. На DC01 — посмотреть зону и записи.**

```powershell
Get-DnsServerZone
Get-DnsServerResourceRecord -ZoneName corp.vektor.lab
Get-DnsServerResourceRecord -ZoneName corp.vektor.lab -Name portal -RRType A
```

`Get-DnsServerZone` покажет `corp.vektor.lab` со статусом `Primary` и `IsDsIntegrated = True` (после L1 №42). `Get-DnsServerResourceRecord` — все записи; с `-Name` и `-RRType` — конкретную.

**7. Форвардеры на DC01.**

```powershell
Get-DnsServerForwarder
```

В выводе `IPAddress = {77.88.8.8}`. Если пусто — внешние имена не резолвятся, хотя внутренние работают. Классический симптом «интернет есть, сайты не открываются».

**8. Условный форвардер (пример, на стенде пока не нужен — тренировка).**

```powershell
Add-DnsServerConditionalForwarderZone -Name partner.example -MasterServers 10.10.10.99
```

`-Name` — зона, `-MasterServers` — куда пересылать. На стенде `partner.example` не существует, поэтому запросы будут падать — это нормально для тренировки синтаксиса. Удалить: `Remove-DnsServerConditionalForwarderZone -Name partner.example`.

**9. Очистить кэш сервера DNS на DC01.**

```powershell
Clear-DnsServerCache
Get-DnsServerCache | Select-Object -First 5
```

`Clear-DnsServerCache` — сбросить кэш сервера (не клиента!). Нужно, когда на сервере закэшировался неверный ответ от форвардера.

**10. Проверить зону через `dcdiag` и `repadmin` (напоминание из L2 №17).**

```cmd
dcdiag /test:dns /v
repadmin /showrepl
```

`dcdiag /test:dns` проверяет, что DNS-записи AD корректны. Если после L1 №42 зона AD-интегрированная, а репликация сломана — записи на DC02 могут отличаться от DC01.

**11. На UBU01 — `dig` (если установлен) или `nslookup`.**

```bash
sudo apt install -y dnsutils
dig portal.corp.vektor.lab @10.10.10.10
dig +short yandex.ru @10.10.10.10
dig +trace yandex.ru
```

`@сервер` — спросить конкретный сервер. `+short` — только ответ. `+trace` — показать всю цепочку от корня (полезно для понимания рекурсии). `dnsutils` в Ubuntu Server 24.04 по умолчанию не установлен — ставим через `apt`.

**12. `tracert`/`traceroute` до имени — проверить, что резолв идёт.**

```cmd
tracert portal.corp.vektor.lab
```

Если первая строка — IP, значит имя резолвится. Если «Не удаётся разрешить…» — проблема в DNS, а не в маршрутизации.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- DC01 (10.10.10.10): Windows Server 2022, роль DNS установлена, зона `corp.vektor.lab` AD-интегрированная (после L1 №42), форвардер 77.88.8.8 (L1 №34).
- DC02 (10.10.10.11): второй контроллер домена (L2 №17), репликация работает.
- WIN11-CL01 (10.10.10.51) и WIN10-CL02 (10.10.10.52): в домене, DNS-клиент = 10.10.10.10.
- UBU01 (10.10.10.30): Ubuntu Server 24.04, SSH, `adm.student`.
- Домен `corp.vektor.lab` существует, учётки ivanov/petrova/sidorov/adm.student — доменные.

### Снапшот

На хосте в VMware Workstation: снапшот `before-l2-034` на DC01, DC02, WIN11-CL01, WIN10-CL02, UBU01.

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-034
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC02\DC02.vmx" before-l2-034
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-034
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-034
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-034
```

[ПРОВЕРИТЬ синтаксис `vmrun snapshot` в твоей версии VMware Workstation — в некоторых версиях требуется `-T ws` перед командой, в некоторых — после.]

### Шаги

1. **На DC01** открой PowerShell от админа. Посмотри зону и её тип:

    ```powershell
    Get-DnsServerZone | Format-Table ZoneName, ZoneType, IsDsIntegrated, IsReverseLookupZone
    ```

    Ожидаемо: `corp.vektor.lab` — `Primary`, `IsDsIntegrated = True`. Если `IsDsIntegrated = False` — зона не AD-интегрированная, значит L1 №42 не доделан.

2. **На DC01** посмотри записи зоны:

    ```powershell
    Get-DnsServerResourceRecord -ZoneName corp.vektor.lab | Format-Table HostName, RecordType, Timestamp
    ```

    Ожидаемо: `@` (SOA, NS), `dc01`, `dc02`, `win11-cl01`, `win10-cl02`, `fs01`, SRV-записи `_ldap._tcp`, `_kerberos._tcp` и т.д. Записи клиентов могут быть динамическими (Timestamp не пустой).

3. **На DC01** проверь форвардеры:

    ```powershell
    Get-DnsServerForwarder
    ```

    Ожидаемо: `IPAddress = {77.88.8.8}`, `UseRootHint = False` [ПРОВЕРИТЬ — в некоторых конфигурациях `UseRootHint = True`].

4. **На WIN10-CL02** проверь DNS-клиент и резолв:

    ```powershell
    Get-DnsClientServerAddress -AddressFamily IPv4
    Resolve-DnsName portal.corp.vektor.lab
    Resolve-DnsName yandex.ru
    ```

    Ожидаемо: DNS = 10.10.10.10; `portal` резолвится (если запись есть — если нет, создадим на шаге 5); `yandex.ru` резолвится через форвардер.

5. **На DC01** создай тестовую A-запись `portal` → 10.10.10.20 (FS01):

    ```powershell
    Add-DnsServerResourceRecordA -ZoneName corp.vektor.lab -Name portal -IPv4Address 10.10.10.20 -TimeToLive 00:05:00
    ```

    `-TimeToLive 00:05:00` — 5 минут, чтобы изменения разошлись быстро. Ожидаемо: команда без вывода = успех.

6. **На WIN10-CL02** проверь резолв новой записи:

    ```powershell
    Clear-DnsClientCache
    Resolve-DnsName portal.corp.vektor.lab
    ```

    Ожидаемо: `IPAddress = 10.10.10.20`, `TTL` около 300 секунд.

7. **На DC01** измени запись на другой IP (имитация переезда сервиса):

    ```powershell
    Set-DnsServerResourceRecordA -ZoneName corp.vektor.lab -Name portal -IPv4Address 10.10.10.25 -TimeToLive 00:05:00
    ```

    Ожидаемо: без вывода. Теперь `portal` → 10.10.10.25 (SRV1C01 — но на стенде SRV1C01 ещё не создан, поэтому используем как «тестовый IP»; в реальной работе так делать нельзя — запись должна указывать на существующий хост).

8. **На WIN10-CL02** проверь, что клиент видит старый IP из кэша:

    ```powershell
    Resolve-DnsName portal.corp.vektor.lab
    Get-DnsClientCache | Where-Object Entry -like '*portal*'
    ```

    Ожидаемо: пока TTL не истёк — старый IP 10.10.10.20 из кэша. Это и есть «утром работало, сейчас нет»: клиент ходит на старый адрес.

9. **На WIN10-CL02** сбрось кэш и проверь снова:

    ```powershell
    Clear-DnsClientCache
    Resolve-DnsName portal.corp.vektor.lab
    ```

    Ожидаемо: новый IP 10.10.10.25.

10. **На DC01** очисти кэш сервера и проверь внешний резолв:

    ```powershell
    Clear-DnsServerCache
    Resolve-DnsName yandex.ru -Server 10.10.10.10
    ```

    Ожидаемо: резолвится через форвардер 77.88.8.8.

11. **На UBU01** установи `dnsutils` и проверь зону через `dig`:

    ```bash
    sudo apt update
    sudo apt install -y dnsutils
    dig portal.corp.vektor.lab @10.10.10.10
    dig +short yandex.ru @10.10.10.10
    ```

    Ожидаемо: `portal` → 10.10.10.25, `yandex.ru` → IP Яндекса.

12. **На DC01** настрой условный форвардер (тренировка синтаксиса, зона не существует):

    ```powershell
    Add-DnsServerConditionalForwarderZone -Name partner.example -MasterServers 10.10.10.99
    Get-DnsServerZone | Where-Object ZoneName -eq 'partner.example'
    ```

    Ожидаемо: зона `partner.example` типа `Forwarder`. Запросы к ней будут падать — это нормально.

13. **На DC01** удали условный форвардер:

    ```powershell
    Remove-DnsServerConditionalForwarderZone -Name partner.example -Force
    ```

    `-Force` — без подтверждения. Ожидаемо: без вывода.

14. **На DC01** проверь DNS через `dcdiag`:

    ```cmd
    dcdiag /test:dns /v
    ```

    Ожидаемо: все тесты `PASS` или `WARN` (WARN по внешним зонам — норма). Если `FAIL` — смотри, какие записи не резолвятся.

15. **На WIN11-CL01** проверь SRV-записи AD:

    ```powershell
    Resolve-DnsName _ldap._tcp.corp.vektor.lab -Type SRV
    Resolve-DnsName _kerberos._tcp.corp.vektor.lab -Type SRV
    ```

    Ожидаемо: обе указывают на `dc01.corp.vektor.lab` (и `dc02` после репликации).

16. **Запиши в `C:\Lab\vektor\stand-log.md`**: что изменилось (см. раздел «Что изменилось на стенде»).

### Проверка

- [ ] `Get-DnsServerZone` на DC01 показывает `corp.vektor.lab` с `IsDsIntegrated = True`.
- [ ] `Get-DnsServerForwarder` на DC01 показывает 77.88.8.8.
- [ ] `Resolve-DnsName portal.corp.vektor.lab` на WIN10-CL02 возвращает 10.10.10.25.
- [ ] `Get-DnsClientCache` на WIN10-CL02 показывает запись `portal` с TTL < 300.
- [ ] `dig portal.corp.vektor.lab @10.10.10.10` на UBU01 возвращает 10.10.10.25.
- [ ] `dig +short yandex.ru @10.10.10.10` на UBU01 возвращает IP.
- [ ] `dcdiag /test:dns` на DC01 без `FAIL`.
- [ ] `Resolve-DnsName _ldap._tcp.corp.vektor.lab -Type SRV` возвращает DC01.

### Сломай и почини

**Заявка.** Пользователь: Петрова (HR). ВМ: WIN10-CL02. Что написала: «Открываю внутренний портал `portal.corp.vektor.lab` — не открывается, пишет "не удаётся найти сайт". А `yandex.ru` открывается. Утром всё работало. Срочность: высокая, у меня отчёт до обеда».

**Как воспроизвести поломку.** На DC01 удали A-запись `portal`:

```powershell
Remove-DnsServerResourceRecord -ZoneName corp.vektor.lab -Name portal -RRType A -Force
```

Теперь `portal.corp.vektor.lab` не резолвится ни у кого. Внешние имена (`yandex.ru`) работают через форвардер — это совпадает с текстом заявки.

**Диагностика (по шагам).**

1. На WIN10-CL02: `Resolve-DnsName portal.corp.vektor.lab` — ошибка «DNS name does not exist» (NXDOMAIN). Значит, проблема не в сети, а в DNS.
2. На WIN10-CL02: `Resolve-DnsName yandex.ru` — работает. Значит, DNS-клиент настроен верно, форвардер жив.
3. На WIN10-CL02: `Resolve-DnsName portal.corp.vektor.lab -Server 10.10.10.10` — тоже NXDOMAIN. Значит, проблема на сервере, а не в кэше клиента.
4. На DC01: `Get-DnsServerResourceRecord -ZoneName corp.vektor.lab -Name portal` — пусто. Запись удалена.
5. На DC01: `Get-DnsServerZone` — зона `corp.vektor.lab` на месте, `IsDsIntegrated = True`. Значит, зона не сломана, только запись.
6. На DC01: `Get-WinEvent -LogName 'DNS Server' -MaxEvents 20` — ищи события удаления записи (Event ID 513 [ПРОВЕРИТЬ в твоей версии]). Если запись удалена вручную — будет событие.

**Решение.** Восстанови запись:

```powershell
Add-DnsServerResourceRecordA -ZoneName corp.vektor.lab -Name portal -IPv4Address 10.10.10.25 -TimeToLive 00:05:00
```

На WIN10-CL02: `Clear-DnsClientCache; Resolve-DnsName portal.corp.vektor.lab` — резолвится.

**Ответ пользователю.** «Мария, проблема была в DNS-записи внутреннего портала — она пропала с сервера. Восстановил, кэш на вашем компьютере сбросил. Проверьте, пожалуйста, портал открывается. Если снова пропадёт — сразу пишите, разберёмся, почему запись удаляется».

**Закрытие заявки.** Категория: «Сеть / DNS». Решение: «Восстановлена A-запись portal.corp.vektor.lab на DC01». Время: 15 минут. В `stand-log.md` — запись о восстановлении.

### Что изменилось на стенде

- DC01: создана A-запись `portal.corp.vektor.lab` → 10.10.10.25, TTL 5 минут.
- DC01: создан и удалён условный форвардер `partner.example` (тренировка).
- DC01: кэш DNS-сервера очищен.
- WIN10-CL02: кэш DNS-клиента очищен.
- UBU01: установлен пакет `dnsutils`.
- `C:\Lab\vektor\stand-log.md`: запись о лабораторной.

### Откат

В VMware Workstation: правый клик по ВМ → Snapshot Manager → выбери `before-l2-034` → Revert. Или через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-034
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC02\DC02.vmx" before-l2-034
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-034
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-034
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-034
```

## 6. Ошибки новичков и безопасность

1. **Ошибка:** менять A-запись и сразу говорить пользователю «готово», не сбросив кэш на клиенте. **К чему приводит:** пользователь видит старый IP, звонит снова, ты теряешь доверие. **Как правильно:** после изменения записи — `Clear-DnsClientCache` на клиенте и `Clear-DnsServerCache` на сервере, потом проверка.

2. **Ошибка:** ставить TTL 1 час на запись, которую будешь менять при миграции. **К чему приводит:** клиенты час ходят на старый IP, «сайт не открывается». **Как правильно:** перед миграцией снизить TTL до 5 минут, подождать старый TTL, мигрировать, потом вернуть.

3. **Ошибка:** удалять зону `corp.vektor.lab` «чтобы пересоздать». **К чему приводит:** AD ломается, SRV-записи пропадают, домен не аутентифицирует. **Как правильно:** зону AD не трогать без понимания; для экспериментов — отдельная тестовая зона.

4. **Ошибка:** настраивать форвардер на публичный DNS (8.8.8.8) без понимания, что это внешний сервис. **К чему приводит:** в РФ 8.8.8.8 может быть недоступен или медленный; утечка внутренних имён. **Как правильно:** использовать 77.88.8.8 (Яндекс.DNS) или корпоративный вышестоящий DNS; внутренние зоны не форвардить наружу.

5. **Ошибка:** путать кэш клиента и кэш сервера. **К чему приводит:** чистишь не там, проблема не уходит. **Как правильно:** `Clear-DnsClientCache` — на клиенте, `Clear-DnsServerCache` — на DC01.

6. **Ошибка:** делать split-DNS «на глаз», без теста с обеих сторон. **К чему приводит:** внутренние клиенты видят публичный IP, внешние — внутренний (и не могут достучаться). **Как правильно:** тестировать `Resolve-DnsName` с клиента внутри и с внешнего (например, через `nslookup` с публичного резолвера).

7. **Ошибка:** игнорировать `dcdiag /test:dns` после изменений в AD. **К чему приводит:** SRV-записи расходятся, аутентификация падает. **Как правильно:** после любых изменений в DNS для AD — `dcdiag /test:dns` и `repadmin /showrepl`.

### Безопасность

- **Не открывай DNS-сервер в интернет.** На стенде DC01 слушает только 10.10.10.0/24. В боевой среде открытый рекурсивный DNS — это DNS-amplification атака. Рекурсию разрешай только внутренним клиентам.
- **Не логируй DNS-запросы «на всякий случай» без политики.** Логи DNS содержат имена сайтов, которые посещают сотрудники — это персональные данные и коммерческая тайна.
- **Не используй публичные DNS для внутренних имён.** Внутренние зоны (`corp.vektor.lab`) не должны уходить на 77.88.8.8 — иначе утечка структуры сети.
- **DNSSEC** на стенде не настраиваем, но в боевой среде для публичных зон — обязателен. Подробнее — в будущих уроках по безопасности.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем отличается авторитативный DNS-сервер от рекурсивного?**

Как спросят: «Объясни разницу между authoritative и recursive resolver, зачем нужен каждый».

Ответ: «Авторитативный — хозяин зоны, отвечает за записи в ней и всегда даёт актуальный ответ. Рекурсивный — не хозяин, но умеет ходить по цепочке от корня и кэшировать. На стенде DC01 — авторитативный для `corp.vektor.lab` и одновременно рекурсивный для внешних имён через форвардер 77.88.8.8. В боевой среде их часто разделяют: внутренний авторитативный для зоны, отдельный рекурсивный для клиентов».

Что хочет услышать интервьюер: понимание, что это разные роли, и что один сервер может совмещать обе.

Красный флаг: «Это одно и то же».

**Вопрос 2. Что такое split-DNS и зачем он нужен?**

Как спросят: «Как сделать, чтобы внутренние пользователи видели внутренний IP сервиса, а внешние — публичный?»

Ответ: «Split-DNS — раздельные ответы для разных клиентов. Два способа: две зоны на разных серверах (внутренняя и внешняя) или одна зона, но внешние клиенты её не видят. На стенде `corp.vektor.lab` — внутренняя зона на DC01, наружу не публикуется. Если бы был публичный портал, сделали бы отдельную внешнюю зону с публичным IP. Тестировать надо с обеих сторон: `Resolve-DnsName` изнутри и `nslookup` с публичного резолвера».

Что хочет услышать: понимание, что split-DNS — про контроль, кто какой ответ получает.

Красный флаг: «Просто две зоны с одинаковым именем на одном сервере» (так нельзя — конфликт).

**Вопрос 3. Зачем нужны форвардеры и условные форвардеры?**

Как спросят: «У нас есть партнёрская зона `partner.example`, как настроить, чтобы запросы к ней уходили на их DNS?»

Ответ: «Условный форвардер: `Add-DnsServerConditionalForwarderZone -Name partner.example -MasterServers <IP партнёра>`. Обычный форвардер — для всего остального, у нас 77.88.8.8. Условный имеет приоритет для своей зоны. Нужен, когда есть партнёр, филиал или отдельная инфраструктура со своим DNS».

Что хочет услышать: знание команды и понимание приоритета.

Красный флаг: «Форвардер и условный форвардер — одно и то же».

**Вопрос 4. Как диагностировать «сайт не открывается, а ping по IP идёт»?**

Как спросят: «Пользователь говорит: интернет есть, а сайт не открывается. Твои действия?»

Ответ: «Сначала `Resolve-DnsName <имя>` на клиенте. Если NXDOMAIN — проблема в DNS. Дальше `Resolve-DnsName <имя> -Server <DNS-сервер>` — если и там NXDOMAIN, проблема на сервере; если резолвится, проблема в кэше клиента — `Clear-DnsClientCache`. Потом проверяю `Get-DnsClientServerAddress` — правильный ли DNS у клиента. Если внутреннее имя — смотрю зону на DC01 через `Get-DnsServerResourceRecord`. Если внешнее — `Get-DnsServerForwarder` на DC01. Всё это за 5 минут».

Что хочет услышать: чёткий алгоритм, а не «перезагрузи компьютер».

Красный флаг: «Сразу переустанавливать Windows».

**Вопрос 5. Что такое TTL и как он влияет на миграцию?**

Как спросят: «Планируем переезд сервиса на новый IP. Что сделать с DNS заранее?»

Ответ: «TTL — время жизни записи в кэше. Перед миграцией снижаю TTL до 5 минут, жду, пока старый TTL истечёт (чтобы все клиенты получили короткий), мигрирую, меняю A-запись, жду ещё 5 минут, возвращаю TTL. Иначе клиенты с часовым TTL будут час ходить на старый IP. На стенде это делается через `-TimeToLive 00:05:00` в `Add-DnsServerResourceRecordA`».

Что хочет услышать: понимание, что TTL — инструмент планирования, а не «просто цифра».

Красный флаг: «TTL не важен, DNS же быстро обновляется».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com): раздел «DNS Server» → «DNS Server cmdlets in Windows PowerShell»; поиск: `Get-DnsServerResourceRecord`, `Add-DnsServerConditionalForwarderZone`, `Clear-DnsServerCache`.
- **Microsoft Learn**: «DNS Client cmdlets»; поиск: `Resolve-DnsName`, `Clear-DnsClientCache`, `Get-DnsClientServerAddress`.
- **Microsoft Learn**: «dcdiag» и «repadmin»; поиск: `dcdiag /test:dns`, `repadmin /showrepl`.
- **ISC BIND** (isc.org): «BIND 9 Administrator Reference Manual»; поиск: `BIND 9 ARM forwarders`, `BIND 9 zone file format`.
- **IANA** (iana.org): «Domain Name System (DNS) Parameters»; поиск: `IANA DNS parameters record types`.
- **RFC Editor** (rfc-editor.org): RFC 1034, RFC 1035 (основы DNS), RFC 2308 (negative caching); поиск: `RFC 1034 domain names implementation`.
- **Яндекс.DNS** (dns.yandex.ru): описание публичного резолвера 77.88.8.8 [ПРОВЕРИТЬ актуальность адреса в 2026 году].
- **Ubuntu Documentation** (documentation.ubuntu.com): «Domain Name Service (DNS)»; поиск: `Ubuntu Server DNS configuration netplan` [ПРОВЕРИТЬ раздел для 24.04].
