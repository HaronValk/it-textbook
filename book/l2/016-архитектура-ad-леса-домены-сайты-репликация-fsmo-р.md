# Архитектура AD: леса, домены, сайты, репликация, FSMO-роли, глобальный каталог

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, понедельник, 9:12. Пользователь: ivanov (бухгалтерия). ВМ: WIN11-CL01. Что написал: «Не могу войти в домен, пишет "Доверительные отношения между этой рабочей станцией и основным доменом не установлены". Вчера всё работало. Срочно, закрываю отчётность». Срочность: высокая.

На L1 ты бы сделал `gpupdate /force`, перезагрузил клиента, посмотрел журнал. Иногда помогает. Но когда в компании появляется второй контроллер домена, второй сайт, дочерний домен или просто второй офис — «перезагрузить» перестаёт работать. Нужно понимать, как AD устроен внутри: где хранятся данные, кто и куда их реплицирует, какие роли критичны и что произойдёт, если один сервер упадёт.

После этой главы ты будешь: объяснять разницу между лесом, деревом и доменом; понимать, что такое сайт и зачем он нужен; знать, как работает репликация и почему она иногда «отстаёт»; перечислять пять FSMO-ролей и говорить, что будет, если каждая из них недоступна; объяснять, зачем нужен глобальный каталог и как он связан с входом пользователя. Это база, на которой держатся все остальные уроки модуля — от второго DC до восстановления после аварии.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

**Лес (forest)** — верхний уровень. Это граница безопасности: всё, что внутри леса, доверяет друг другу по умолчанию. У леса один корневой домен, одна схема (schema — описание всех классов объектов: пользователь, компьютер, группа) и один каталог конфигурации (configuration — описание сайтов, служб, разделов). Лес — это «государство».

**Дерево (tree)** — группа доменов с общей корневой зоной DNS и непрерывным пространством имён (`corp.vektor.lab` → `buh.corp.vektor.lab`). Дерево — это «регион внутри государства».

**Домен (domain)** — административная граница. Внутри домена свои пользователи, компьютеры, группы, свои политики и свои контроллеры. Домен — это «город». В нашем стенде один домен: `corp.vektor.lab` (NetBIOS `VEKTOR`). Один домен — это норма для компании на 50 человек; второй домен заводят, когда нужны разные политики паролей (до появления FGPP) или разные администраторы с полной изоляцией.

**Сайт (site)** — это НЕ про DNS и НЕ про домен. Сайт — это про сетевую топологию: совокупность подсетей с хорошей связью. Сайт нужен, чтобы клиент шёл к «своему» контроллеру домена, а не через медленный канал в другой город. Сайты и подсети в нашем стенде появятся в L2 №18 — пока их нет, но понимать концепцию надо уже сейчас.

**Контроллер домена (DC)** хранит базу `NTDS.dit` (файл базы AD, обычно `C:\Windows\NTDS\NTDS.dit`) и обслуживает протокол LDAP (порт 389, LDAPS 636), Kerberos (88), DNS (53), SMB (445), RPC (135 и динамические порты). Все DC в одном домене равноправны по данным — но не по ролям.

**Репликация.** Изменение, сделанное на одном DC, рано или поздно попадает на все остальные. Реплика в AD — мультимастерная: писать можно в любой DC. Чтобы не было конфликтов, у каждого атрибута есть номер версии (USN — Update Sequence Number) и время. Репликация внутри сайта — почти сразу (уведомление через ~15 секунд, интервал по умолчанию). Между сайтами — по расписанию (по умолчанию раз в 180 минут). Транспорт — RPC over IP (для внутрисайтовой и межсайтовой) или SMTP (только для межсайтовой, и только для некоторых разделов; на практике не используется).

**Разделы (naming contexts).** В AD не одна база, а несколько логических разделов:
- Domain NC — данные домена (пользователи, компьютеры, группы).
- Configuration NC — сайты, подсети, службы, связи репликации. Реплицируется на все DC леса.
- Schema NC — описание классов. Реплицируется на все DC леса.
- DomainDnsZones и ForestDnsZones — DNS-зоны, интегрированные в AD (появятся в L1 №42; сейчас у нас стандартная первичная зона, но концептуально надо знать).
- Global Catalog (GC) — частичная копия всех объектов леса.

**FSMO-роли (Flexible Single Master Operations).** Пять ролей, которые нельзя делать мультимастерно:
1. **Schema Master** — один на лес. Отвечает за изменения схемы.
2. **Domain Naming Master** — один на лес. Добавляет/удаляет домены и разделы приложений.
3. **PDC Emulator** — один на домен. Главный по времени, главный по смене паролей (сюда идут запросы на проверку «старых» паролей), главный по GPO (редактирование групповых политик идёт через него), главный по блокировкам учёток.
4. **RID Master** — один на домен. Выдаёт DC блоки идентификаторов (RID pool), из которых DC создаёт SID новым объектам.
5. **Infrastructure Master** — один на домен. Обновляет ссылки между доменами (если в лесу больше одного домена).

**Глобальный каталог (GC).** Это DC, на котором включён одноимённый флаг. GC хранит полную копию своего домена и частичную копию всех остальных доменов леса (только атрибуты, нужные для поиска: имя, логин, членство в группах). Зачем: когда пользователь логинится, DC должен проверить его членство в универсальных группах (universal groups) — а они могут быть из другого домена. Без GC вход в такой ситуации может не пройти. Порт GC — 3268 (LDAP) и 3269 (LDAPS). По умолчанию первый DC в лесу — GC; остальные DC тоже становятся GC, если не отключить флаг.

Схема:

```text
                 Лес corp.vektor.lab
                 ├── Schema NC (одна на лес)
                 ├── Configuration NC (одна на лес)
                 └── Домен corp.vektor.lab (Domain NC)
                       ├── DC01 (10.10.10.10) — сейчас единственный DC
                       │     ├── FSMO: все 5 ролей
                       │     ├── GC: включён
                       │     └── DNS: зона corp.vektor.lab (AD-интегрированная с L1 №42)
                       └── (DC02 появится в L2 №17)

Сайт (site) = набор подсетей с быстрой связью
  Default-First-Site-Name
    └── подсеть 10.10.10.0/24 (пока не задана явно)
```

## 3. Аналогия из жизни

Представь крупную библиотеку. **Лес** — это вся библиотечная система города: один устав, один каталог, один стандарт карточек. **Домен** — отдельный филиал: у него свои книги, свои читатели, свой заведующий. **Сайт** — это здание филиала: если читатель в этом здании, он идёт в местный зал, а не через весь город в центральный. **Репликация** — курьеры, которые возят копии каталога между филиалами: внутри одного здания — каждые 15 минут, между городами — раз в три часа. **FSMO-роли** — пять главных должностей: главный по уставу (Schema Master), главный по открытию новых филиалов (Domain Naming Master), главный по выдаче читательских билетов (RID Master), главный по расписанию и объявлениям (PDC Emulator), главный по связям с другими библиотеками (Infrastructure Master). **Глобальный каталог** — сводный указатель: в нём есть краткая карточка на каждую книгу всех филиалов, чтобы можно было быстро найти, где она лежит, не обзванивая филиалы.

Где аналогия ломается: в библиотеке главный по уставу может физически сидеть в любом здании и его можно перенести, а в AD FSMO-роли привязаны к конкретному DC и их перенос — отдельная операция, которую нельзя делать «на бегу».

## 4. Практика и команды

Все команды — на DC01 (10.10.10.10), Windows Server 2022, домен `corp.vektor.lab` уже существует (L1 №42), учётка `adm.student` — доменный администратор. Запускай PowerShell от имени администратора.

**1. Кто в лесу и какие домены.**

```powershell
Get-ADForest
Get-ADDomain
```

`Get-ADForest` показывает имя леса, корневой домен, список доменов, сайты, FSMO-роли уровня леса. `Get-ADDomain` — про текущий домен: NetBIOS-имя, DN, PDC/RID/Infrastructure, разделы DNS. Смотри: `ForestMode`, `DomainMode`, `GlobalCatalogs`, `SchemaMaster`, `DomainNamingMaster`, `PDCEmulator`, `RIDMaster`, `InfrastructureMaster`. Вывод примерный:

```text
Name                  : corp.vektor.lab
RootDomain            : corp.vektor.lab
GlobalCatalogs        : {DC01.corp.vektor.lab}
SchemaMaster          : DC01.corp.vektor.lab
DomainNamingMaster    : DC01.corp.vektor.lab
```

**2. Все пять FSMO-ролей одной командой.**

```powershell
netdom query fsmo
```

`netdom` — утилита из RSAT (Remote Server Administration Tools), входит в набор средств администрирования. Вывод — пять строк: Schema master, Domain naming master, PDC, RID pool manager, Infrastructure master. На нашем стенде все пять — `DC01.corp.vektor.lab`.

**3. Проверить, включён ли GC на DC.**

```powershell
Get-ADDomainController -Identity DC01 | Select-Object Name, IsGlobalCatalog, Site, OperatingSystem
```

`IsGlobalCatalog : True` — значит, DC обслуживает порт 3268. Если `False` — клиенты из других доменов могут не найти универсальные группы.

**4. Список сайтов и подсетей (пока пусто).**

```powershell
Get-ADReplicationSite -Filter *
Get-ADReplicationSubnet -Filter *
```

На стенде до L2 №18 сайтов, кроме `Default-First-Site-Name`, нет, подсети не заданы. Команды полезны, чтобы понять: сайт — это объект в Configuration NC, а не что-то в DNS.

**5. Связи репликации.**

```powershell
Get-ADReplicationConnection -Filter *
Get-ADReplicationPartnerMetadata -Target DC01.corp.vektor.lab
```

Первая показывает настроенные связи (пока их нет — один DC). Вторая — с кем и когда DC01 реплицировался. На одном DC увидишь только его самого; полноценно заработает после L2 №17.

**6. Проверить состояние репликации (кратко).**

```powershell
repadmin /replsummary
```

`repadmin` — утилита диагностики репликации. На одном DC вывод будет пустым или с одной строкой — это нормально. Полный смысл появится после второго DC. Подробнее в уроке 17.

**7. Проверить DNS-зону, интегрированную в AD.**

```powershell
Get-DnsServerZone -Name corp.vektor.lab | Select-Object ZoneName, ZoneType, IsDsIntegrated, ReplicationScope
```

`IsDsIntegrated : True` — зона хранится в AD и реплицируется вместе с Domain NC. `ReplicationScope` — на какие DC реплицируется (Domain, Forest, Legacy). На стенде после L1 №42 — Domain.

**8. Посмотреть, какие учётки и компьютеры есть в домене.**

```powershell
Get-ADUser -Filter * | Select-Object SamAccountName, DistinguishedName
Get-ADComputer -Filter * | Select-Object Name, DistinguishedName
```

`DistinguishedName` (DN) — полный путь объекта в дереве, например `CN=Ivan Ivanov,OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab`. DN — это адрес объекта в LDAP; по нему работают все запросы.

**9. Проверить, что DC отвечает по LDAP и GC.**

```powershell
Test-NetConnection -ComputerName DC01 -Port 389
Test-NetConnection -ComputerName DC01 -Port 3268
Test-NetConnection -ComputerName DC01 -Port 88
```

`TcpTestSucceeded : True` на всех трёх — LDAP, GC и Kerberos живы. Если 3268 не отвечает, а 389 отвечает — на DC выключен GC (флаг снят), и это отдельная проблема.

**10. Посмотреть, к какому DC ходит клиент.**

На WIN11-CL01 (или WIN10-CL02):

```cmd
echo %LOGONSERVER%
nltest /dsgetdc:corp.vektor.lab
```

`%LOGONSERVER%` — DC, который аутентифицировал текущую сессию. `nltest /dsgetdc:` показывает, какой DC выбран для домена, его адрес, флаги (GC, KDC, PDC, TimeServer). На стенде с одним DC всегда `\\DC01`.

**11. Посмотреть FSMO через ADSI Edit (GUI, если нужно руками).**

`dsa.msc` → правый клик на домене → «Operations Masters» — там три роли домена (RID, PDC, Infrastructure). Для ролей леса — правый клик на «Active Directory Domains and Trusts» → «Operations Master» (Domain Naming) и `schmmgmt.msc` → «Operations Master» (Schema). GUI-путь полезен, когда PowerShell недоступен.

**12. Проверить, что клиент видит GC.**

На WIN11-CL01:

```powershell
Get-ADDomainController -Discover -Service GlobalCatalog
```

Показывает DC, который клиент выбрал для GC-запросов. На стенде — `DC01.corp.vektor.lab`.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- DC01 (10.10.10.10): Windows Server 2022, домен `corp.vektor.lab` создан (L1 №42), OU и пользователи есть (L1 №43), DNS-зона AD-интегрированная, FSMO все на DC01, GC включён.
- WIN11-CL01 (10.10.10.51): Windows 11, введён в домен (L1 №44), вход доменной учёткой ivanov работает.
- WIN10-CL02 (10.10.10.52): Windows 10 LTSC, введён в домен (L1 №44).
- FS01 (10.10.10.20): Windows Server 2022, в домене (L1 №46), общие папки работают.
- На DC01 установлен модуль `ActiveDirectory` для PowerShell (ставится вместе с ролью AD DS).
- Учётка `adm.student` — доменный администратор.

### Снапшот

В VMware Workstation на хосте, при выключенных ВМ (или через `vmrun` с запущенными):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-016
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-016
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-016
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-016
```

Для WIN11-CL01 (зашифрована из-за vTPM) добавь пароль шифрования:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-016
```

[ПРОВЕРИТЬ синтаксис `-vp` в твоей версии VMware Workstation]

### Шаги

1. **На DC01** открой PowerShell от администратора. Проверь лес и домен:

    ```powershell
    Get-ADForest | Format-List Name, RootDomain, GlobalCatalogs, SchemaMaster, DomainNamingMaster
    Get-ADDomain | Format-List Name, NetBIOSName, DistinguishedName, PDCEmulator, RIDMaster, InfrastructureMaster
    ```

    Ожидаемо: `Name : corp.vektor.lab`, `NetBIOSName : VEKTOR`, все FSMO — `DC01.corp.vektor.lab`, `GlobalCatalogs : {DC01.corp.vektor.lab}`.

2. **На DC01** проверь все пять ролей одной командой:

    ```powershell
    netdom query fsmo
    ```

    Ожидаемо: пять строк, все указывают на `DC01.corp.vektor.lab`.

3. **На DC01** проверь, что DC01 — глобальный каталог:

    ```powershell
    Get-ADDomainController -Identity DC01 | Select-Object Name, IsGlobalCatalog, Site, Enabled
    ```

    Ожидаемо: `IsGlobalCatalog : True`, `Site : Default-First-Site-Name`, `Enabled : True`.

4. **На DC01** посмотри сайты и подсети:

    ```powershell
    Get-ADReplicationSite -Filter * | Select-Object Name, Description
    Get-ADReplicationSubnet -Filter *
    ```

    Ожидаемо: один сайт `Default-First-Site-Name`, подсетей нет (появятся в L2 №18).

5. **На DC01** проверь связи репликации и метаданные партнёров:

    ```powershell
    Get-ADReplicationConnection -Filter *
    Get-ADReplicationPartnerMetadata -Target DC01.corp.vektor.lab | Select-Object Partner, LastReplicationSuccess, LastReplicationResult
    ```

    Ожидаемо: связей нет (один DC), партнёр — сам DC01, `LastReplicationResult : 0`.

6. **На DC01** проверь DNS-зону:

    ```powershell
    Get-DnsServerZone -Name corp.vektor.lab | Select-Object ZoneName, ZoneType, IsDsIntegrated, ReplicationScope
    ```

    Ожидаемо: `ZoneType : Primary`, `IsDsIntegrated : True`, `ReplicationScope : Domain`.

7. **На DC01** проверь порты LDAP, GC, Kerberos:

    ```powershell
    Test-NetConnection -ComputerName DC01 -Port 389
    Test-NetConnection -ComputerName DC01 -Port 3268
    Test-NetConnection -ComputerName DC01 -Port 88
    ```

    Ожидаемо: `TcpTestSucceeded : True` на всех трёх.

8. **На WIN11-CL01** под учёткой ivanov проверь, к какому DC ходит клиент:

    ```cmd
    echo %LOGONSERVER%
    nltest /dsgetdc:corp.vektor.lab
    ```

    Ожидаемо: `\\DC01`, `DC: \\DC01.corp.vektor.lab`, флаги `GC`, `KDC`, `PDC`, `TimeServer` в выводе `nltest`.

9. **На WIN11-CL01** проверь, что клиент находит GC:

    ```powershell
    Get-ADDomainController -Discover -Service GlobalCatalog
    ```

    Ожидаемо: `Name : DC01`, `HostName : DC01.corp.vektor.lab`, `IPv4Address : 10.10.10.10`.

10. **На DC01** посмотри DN пользователя и компьютера — это адреса объектов в LDAP:

    ```powershell
    Get-ADUser -Identity ivanov | Select-Object SamAccountName, DistinguishedName
    Get-ADComputer -Identity WIN11-CL01 | Select-Object Name, DistinguishedName
    ```

    Ожидаемо: DN вида `CN=Ivan Ivanov,OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab` и `CN=WIN11-CL01,OU=Компьютеры,DC=corp,DC=vektor,DC=lab` [ПРОВЕРИТЬ точное имя OU компьютера в твоём стенде].

11. **На DC01** зафиксируй в `C:\Lab\vektor\stand-log.md`:

    ```text
    ## L2 №16 — Архитектура AD
    - Лес: corp.vektor.lab, домен один, NetBIOS VEKTOR
    - FSMO: все 5 на DC01
    - GC: DC01 (порт 3268 открыт)
    - Сайты: Default-First-Site-Name, подсети не заданы
    - DNS-зона corp.vektor.lab: AD-интегрированная, ReplicationScope=Domain
    - Репликация: один DC, связей нет
    ```

### Проверка

- [ ] `Get-ADForest` показывает `corp.vektor.lab`, один домен, GC = DC01.
- [ ] `netdom query fsmo` — все пять ролей на DC01.
- [ ] `IsGlobalCatalog : True` для DC01.
- [ ] `Get-ADReplicationSite` — один сайт `Default-First-Site-Name`, подсетей нет.
- [ ] `Get-DnsServerZone` — `IsDsIntegrated : True`, `ReplicationScope : Domain`.
- [ ] Порты 389, 3268, 88 на DC01 отвечают.
- [ ] На WIN11-CL01 `%LOGONSERVER%` = `\\DC01`, `nltest` показывает флаги GC/KDC/PDC.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка.** Пользователь: ivanov. ВМ: WIN11-CL01. Что написал: «Не могу войти в домен, пишет "Доверительные отношения между этой рабочей станцией и основным доменом не установлены". Вчера всё работало. Срочно, закрываю отчётность». Срочность: высокая.

**Как воспроизвести поломку.** На DC01 от администратора сбрось пароль компьютера WIN11-CL01 в AD (это имитирует рассинхронизацию пароля машины, которая в реальности случается после восстановления из старого снапшота или после долгого отсутствия клиента в сети):

```powershell
Reset-ComputerMachinePassword -Server DC01 -Credential (Get-Credential)
```

Запусти на DC01, введи `VEKTOR\adm.student` и пароль `Lab#2026-vektor`. Команда сбросит пароль компьютера на DC, но клиент об этом не узнает — его локальный кэш останется старым. После перезагрузки WIN11-CL01 попытка входа доменной учёткой даст ошибку доверия.

Альтернативный способ (если `Reset-ComputerMachinePassword` ведёт себя иначе в твоей версии) — на DC01 в `dsa.msc` найти компьютер WIN11-CL01, правый клик → «Reset Account», затем перезагрузить клиента [ПРОВЕРИТЬ поведение в твоей сборке].

**Диагностика.**

1. На WIN11-CL01 под локальным админом `adm.student` (локальным, не доменным) проверь связь с DC:

    ```cmd
    ping DC01
    nltest /sc_query:corp.vektor.lab
    ```

    Ожидаемо: ping идёт, `nltest /sc_query` вернёт ошибку вида `Status = 5` или `Status = 1722` (RPC-сервер недоступен) — это признак рассинхронизации пароля компьютера, а не сети.

2. Проверь журнал System на клиенте:

    ```powershell
    Get-WinEvent -LogName System -MaxEvents 50 | Where-Object { $_.ProviderName -match 'Netlogon|LsaSrv' } | Select-Object TimeCreated, Id, Message
    ```

    Ожидаемо: события от Netlogon с кодом 3210 или LsaSrv 40960 — «The security database on the server does not have a computer account for this workstation trust relationship» [ПРОВЕРИТЬ точные ID в твоей сборке].

3. На DC01 проверь, что компьютер существует и когда менялся пароль:

    ```powershell
    Get-ADComputer -Identity WIN11-CL01 -Properties PasswordLastSet, LastLogonDate | Select-Object Name, PasswordLastSet, LastLogonDate
    ```

    `PasswordLastSet` — только что (после сброса), `LastLogonDate` — старый. Это подтверждает: DC ждёт новый пароль, клиент приходит со старым.

**Решение.** На WIN11-CL01 под локальным админом выполни переподключение к домену с обновлением пароля компьютера:

```powershell
Reset-ComputerMachinePassword -Server DC01 -Credential (Get-Credential)
```

Введи `VEKTOR\adm.student` и `Lab#2026-vektor`. Затем перезагрузка. После неё вход доменной учёткой ivanov работает.

Если команда недоступна (например, клиент не видит DC по имени), используй `dsregcmd /status` для проверки состояния присоединения и `Test-ComputerSecureChannel -Repair -Credential (Get-Credential)` — обе команды есть в Windows 10/11 [ПРОВЕРИТЬ доступность `Test-ComputerSecureChannel -Repair` в твоей сборке].

**Ответ пользователю.** «Иван, проблема была в рассинхронизации пароля компьютера с контроллером домена — типичная ситуация после восстановления из резервной копии или долгого отключения. Пароль компьютера обновлён, вход работает. Проверь, пожалуйста, доступ к `\\FS01\Buh` и отпишись».

**Закрытие заявки.** Категория: «AD / доверие компьютера». Решение: сброс пароля компьютера через `Reset-ComputerMachinePassword`. Профилактика: не восстанавливать клиентов из старых снапшотов без последующего сброса пароля компьютера; при массовых проблемах — проверить, не откатывали ли DC.

### Что изменилось на стенде

- DC01: без изменений в ролях и данных (кроме временного сброса пароля компьютера WIN11-CL01 в ходе «сломай и почини», который откатывается снапшотом).
- WIN11-CL01: пароль компьютера переустановлен (в ходе лабораторной), после отката — исходное состояние.
- Новых ВМ, ролей, учёток, адресов, папок не появилось.
- В `stand-log.md` добавлена запись об архитектуре AD (см. шаг 11).

### Откат

Выключи ВМ или оставь запущенными — не важно, снапшот снимается в любом состоянии (для консистентности лучше выключить). В VMware Workstation: правый клик на ВМ → Snapshot Manager → выбери `before-l2-016` → «Go to». Или через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-016
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-016
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-016
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-016
```

Для WIN11-CL01 — с `-vp "Lab#2026-vektor"`. После отката проверь, что вход ivanov на WIN11-CL01 работает.

## 6. Ошибки новичков и безопасность

1. **Путать домен и сайт.** Ошибка: «сайт — это домен в другом городе». Приводит к неверной настройке репликации и к тому, что клиенты ходят через медленный канал. Правильно: сайт — это топология сети (подсети), домен — административная граница. Один домен может занимать много сайтов, и наоборот.

2. **Считать, что все DC равны.** Ошибка: «упадёт любой — ничего не будет». Приводит к простою при падении DC с PDC Emulator (проблемы со сменой паролей и GPO) или RID Master (нельзя создать новых пользователей, когда кончится RID pool). Правильно: знать, где FSMO, и уметь их переносить.

3. **Переносить FSMO «на всякий случай».** Ошибка: перенос ролей без причины. Приводит к кратковременным сбоям аутентификации и GPO. Правильно: переносить только при плановом выводе DC или аварии, с предварительной проверкой репликации.

4. **Отключать GC на DC «для экономии».** Ошибка: снять флаг GC на единственном DC. Приводит к тому, что вход пользователей из других доменов и запросы универсальных групп ломаются. Правильно: на единственном DC GC должен быть включён всегда.

5. **Игнорировать репликацию.** Ошибка: «данные сами разойдутся». Приводит к тому, что пользователь, созданный на DC01, «не существует» на DC02, и вход падает. Правильно: после изменений проверять `repadmin /replsummary` и `Get-ADReplicationPartnerMetadata`.

6. **Восстанавливать DC из старого снапшота.** Ошибка: откатить DC01 на снапшот недельной давности. Приводит к «зомби-контроллеру» и конфликтам репликации. Правильно: для DC — только корректное восстановление (об этом будет L2 №26), а не снапшот.

7. **Менять схему без понимания.** Ошибка: расширить схему ради «интересного» приложения. Приводит к необратимым изменениям на весь лес. Правильно: изменения схемы — только по инструкции вендора, с тестом на отдельном лесу.

8. **Хранить FSMO-роли «где попало».** Ошибка: PDC Emulator на слабом DC в филиале. Приводит к медленной смене паролей и GPO. Правильно: PDC — на мощном DC в центральном сайте.

**Безопасность.** В боевой среде нельзя: запускать `Reset-ComputerMachinePassword` без подтверждения пользователя (это разрыв сессии), переносить FSMO без согласования с change management, отключать GC на единственном DC, менять схему без бэкапа. Все действия с FSMO и схемой — только через процедуру изменений, с записью в журнал и уведомлением L3. На стенде мы делаем это свободно, потому что стенд изолирован; в компании «Вектор» такие действия шли бы через заявку и согласование.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем лес отличается от домена и от сайта?**

Как задают: «Объясни на пальцах, что такое forest, domain и site в AD».

Ответ: Лес — верхний уровень, граница безопасности и общая схема; всё внутри леса доверяет друг другу. Домен — административная граница внутри леса: свои пользователи, компьютеры, политики, свои DC. Сайт — это про сетевую топологию: набор подсетей с быстрой связью, чтобы клиент шёл к ближайшему DC. В нашем стенде один лес, один домен `corp.vektor.lab`, один сайт `Default-First-Site-Name`; сайты и подсети настраиваются отдельно.

Что хочет услышать интервьюер: чёткое разделение трёх понятий и понимание, что сайт — не про DNS и не про домен.

Красный флаг: «сайт — это домен в другом городе» или «лес — это когда много доменов».

**Вопрос 2. Какие FSMO-роли вы знаете и что будет, если упадёт каждая?**

Как задают: «Перечисли пять FSMO и расскажи, что сломается, если роль недоступна».

Ответ: Schema Master и Domain Naming Master — по одной на лес; PDC Emulator, RID Master, Infrastructure Master — по одной на домен. Если упадёт Schema Master — нельзя менять схему (обычная работа идёт). Domain Naming Master — нельзя добавить/удалить домен. PDC Emulator — проблемы со сменой паролей, GPO, блокировками учёток; клиенты могут не находить PDC для проверки «старых» паролей. RID Master — DC не получит новый RID pool и не сможет создавать объекты, когда кончится текущий. Infrastructure Master — в много-доменном лесу перестанут обновляться ссылки между доменами. На стенде все пять на DC01, поэтому его падение — критично.

Что хочет услышать интервьюер: знание, что роли делятся на лесные и доменные, и понимание последствий.

Красный флаг: «FSMO — это просто украшение» или путаница, какие роли на лес, а какие на домен.

**Вопрос 3. Зачем нужен глобальный каталог?**

Как задают: «Что такое GC и почему без него иногда не работает вход?»

Ответ: GC — это DC с включённым флагом Global Catalog. Он хранит полную копию своего домена и частичную копию всех остальных доменов леса (атрибуты для поиска: имя, логин, членство в группах). Нужен, чтобы при входе пользователя проверить его членство в универсальных группах, которые могут быть из другого домена. Порт GC — 3268 (LDAP) и 3269 (LDAPS). По умолчанию первый DC в лесу — GC; на стенде DC01 — GC, и это правильно, потому что он единственный.

Что хочет услышать интервьюер: понимание, что GC — не «ещё один DC», а роль с частичной копией данных, и что порт 3268 — отдельный.

Красный флаг: «GC — это просто главный DC» или «GC хранит всё полностью».

**Вопрос 4. Как работает репликация AD и почему она иногда «отстаёт»?**

Как задают: «Почему пользователь, созданный на одном DC, не находится на другом?»

Ответ: Репликация мультимастерная: писать можно в любой DC. Внутри сайта изменения расходятся почти сразу (уведомление ~15 секунд), между сайтами — по расписанию (по умолчанию раз в 180 минут). Если пользователь создан на DC01, а клиент ходит на DC02, и репликация ещё не прошла — пользователя «нет». Диагностика: `repadmin /replsummary`, `Get-ADReplicationPartnerMetadata`. Решение: дождаться репликации или принудительно запустить `repadmin /syncall` (осторожно в боевой среде).

Что хочет услышать интервьюер: понимание разницы внутрисайтовой и межсайтовой репликации и того, что «отставание» — нормальное явление, а не баг.

Красный флаг: «репликация мгновенная всегда» или «репликация — это когда один DC главный».

**Вопрос 5. Что делать, если клиент пишет «доверительные отношения не установлены»?**

Как задают: «Пользователь не может войти в домен, ошибка trust relationship. Твои действия?»

Ответ: Сначала проверить сеть и DC (`ping DC01`, `nltest /sc_query:corp.vektor.lab`). Если сеть в порядке, а `nltest` даёт ошибку — это рассинхронизация пароля компьютера. Проверить на DC `Get-ADComputer -Properties PasswordLastSet`, затем на клиенте `Reset-ComputerMachinePassword -Server DC01 -Credential (Get-Credential)` или `Test-ComputerSecureChannel -Repair`, перезагрузка. Если не помогает — вывести из домена и ввести заново (крайний случай). В боевой среде — сначала уточнить, не восстанавливали ли клиента из снапшота или не откатывали ли DC.

Что хочет услышать интервьюер: алгоритм от сети к AD, знание команды сброса пароля компьютера и понимание причины.

Красный флаг: «сразу вывести из домена и ввести обратно» без диагностики.

## 8. Источники (официальная документация)

- Microsoft Learn, домен `learn.microsoft.com`. Раздел «Active Directory Domain Services» → «Active Directory Forest and Domain Design» [ПРОВЕРИТЬ актуальный путь]. Поиск: `Active Directory forest domain site architecture`.
- Microsoft Learn, домен `learn.microsoft.com`. Статья «FSMO roles» / «Flexible Single Master Operations». Поиск: `FSMO roles Active Directory`.
- Microsoft Learn, домен `learn.microsoft.com`. Статья «Global catalog» / «Global Catalog and LDAP». Поиск: `global catalog port 3268 Active Directory`.
- Microsoft Learn, домен `learn.microsoft.com`. Статья «Active Directory replication concepts» / «How replication works». Поиск: `Active Directory replication USN intra-site inter-site`.
- Microsoft Learn, домен `learn.microsoft.com`. Командлеты `Get-ADForest`, `Get-ADDomain`, `Get-ADDomainController`, `Get-ADReplicationPartnerMetadata`. Поиск: `Get-ADForest PowerShell ActiveDirectory`.
- Microsoft Learn, домен `learn.microsoft.com`. Утилиты `repadmin`, `netdom`, `nltest`. Поиск: `repadmin replsummary netdom query fsmo nltest dsgetdc`.
- Microsoft Learn, домен `learn.microsoft.com`. Статья «Reset-ComputerMachinePassword» и «Test-ComputerSecureChannel». Поиск: `Reset-ComputerMachinePassword Test-ComputerSecureChannel`.
