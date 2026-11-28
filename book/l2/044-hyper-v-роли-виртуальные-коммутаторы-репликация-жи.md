# Hyper-V: роли, виртуальные коммутаторы, репликация, живая миграция

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:12, приоритет «Высокий»:

> **Пользователь:** Иванов, бухгалтерия
> **ВМ:** WIN11-CL01
> **Что написал:** «После обеда не открывается 1С, пишет "не удаётся подключиться к серверу". У Петровой на WIN10-CL02 то же самое. Вчера всё работало. Срочно, закрываем квартал».
> **Срочность:** Высокая

Ты идёшь на SRV1C01 (10.10.10.25) — и обнаруживаешь, что сервер живой, но отвечает медленно, а в диспетчере задач видно, что виртуальная машина «съела» всю память хоста. Или хуже: хост физически упал, и надо поднять 1С на резервном узле за 15 минут, а не за три часа переустановки. Вот здесь и начинается Hyper-V: понимание, как устроены роли, как трафик ВМ выходит в сеть через виртуальные коммутаторы, как настроить репликацию, чтобы был «горячий» дубль, и как перенести работающую ВМ на другой хост без простоя.

Hyper-V — это гипервизор Microsoft, встроенный в Windows Server. В «Векторе» он не развёрнут как отдельная платформа (у нас VMware Workstation на хосте и ESXi в L2 №42), но в реальной работе L2-инженера Hyper-V встречается постоянно: у заказчиков, в облаках, в гибридных сценариях. Уметь читать его состояние, настраивать сеть и репликацию — базовый навык. После этой главы ты сможешь: включить роль Hyper-V, объяснить разницу между тремя типами виртуальных коммутаторов, настроить репликацию между двумя хостами и понимать, что нужно для живой миграции.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Hyper-V — гипервизор **типа 1** (bare-metal): он работает прямо на железе, а Windows Server с ролью Hyper-V — это «родительский раздел» (parent partition), который управляет гипервизором и гостевыми ВМ. В отличие от VMware Workstation (тип 2, работает поверх ОС), Hyper-V ставит тонкий слой между железом и системой.

Ключевые компоненты:

- **Hyper-V Hypervisor** — сам гипервизор, загружается первым.
- **Parent partition (root)** — твой Windows Server, где живут службы управления (`vmms` — Virtual Machine Management Service).
- **Child partitions** — гостевые ВМ. Каждая ВМ — это набор файлов: конфигурация (`.vmcx`/`.xml`), виртуальные диски (`.vhdx`), состояние (`.vmrs`), снапшоты (`.avhdx`).
- **VMBus** — высокоскоростная шина между parent и child partition для обмена данными (интеграционные службы).
- **Virtual Switch** — программный коммутатор, через который ВМ получает сеть.

Три типа виртуальных коммутаторов:

| Тип | Что делает | Когда использовать |
|-----|-----------|-------------------|
| **External** | Привязывается к физическому адаптеру хоста, ВМ выходят в реальную сеть | Продакшн, когда ВМ нужен доступ в LAN |
| **Internal** | Только между хостом и ВМ, без выхода наружу | Изолированные тесты, стенды |
| **Private** | Только между ВМ, хост не участвует | Полная изоляция, лаборатории |

Схема сети Hyper-V:

```text
   Физическая сеть 10.10.10.0/24
            |
   [ Физический NIC хоста ]
            |
   [ vEthernet (External) ]  <- виртуальный коммутатор
       /          \
   [ ВМ1 ]      [ ВМ2 ]      <- vNIC внутри гостя
```

**Репликация Hyper-V** — асинхронная репликация ВМ на другой хост по протоколу **HTTPS (443)** или **HTTP (80)** через службу Hyper-V Replica. Работает по схеме «первичный сервер → реплика-сервер». Реплика отстаёт от первичной на интервал репликации (обычно 5–15 минут). При аварии — переключение вручную или автоматически (failover).

**Живая миграция (Live Migration)** — перенос работающей ВМ между хостами без простоя. Требует: общее хранилище (SMB 3.0, CSV, iSCSI) или Shared Nothing Live Migration, одинаковые процессоры (или включённый Processor Compatibility), доверие между хостами (Kerberos или CredSSP), сеть для миграции. Трафик идёт по **TCP 6600** (LM) и **TCP 6600** для live migration [ПРОВЕРИТЬ порт в твоей версии].

## 3. Аналогия из жизни

Представь офисный бизнес-центр. Hyper-V — это управляющая компания здания: она не сдаёт офисы сама, но следит, чтобы в каждом офисе была вода, свет и интернет. Виртуальный коммутатор — это общий коридор: External — коридор с выходом на улицу, Internal — коридор только внутри здания, Private — коридор между двумя офисами, куда управляющая компания не заходит. Репликация — это второй такой же бизнес-центр в другом районе, куда постоянно возят копии документов: если первый сгорит, работа продолжится во втором, но последние 10 минут переписки потеряются. Живая миграция — это переезд сотрудника в другой офис прямо во время работы: он не кладёт трубку, просто встаёт и идёт, а разговор продолжается.

Аналогия ломается на производительности: в реальном здании переезд занимает время, а живая миграция может «заморозить» ВМ на доли секунды, и это заметно для приложений с жёсткими таймаутами.

## 4. Практика и команды

Все команды — PowerShell, запускать от администратора. На стенде Hyper-V ставим на **SRV1C01** (10.10.10.25) — это второй сервер, он уже есть по хронологии (L2 №7). Второй хост для репликации — **DC01** (10.10.10.10), но ставить Hyper-V на контроллер домена — плохая практика; в лаборатории мы это делаем только как учебный сценарий и помечаем.

**1. Проверить, включена ли роль Hyper-V**

```powershell
Get-WindowsFeature -Name Hyper-V
```

Смотрим столбец `Install State`: `Installed` или `Available`. Если `Available` — роль не стоит.

**2. Установить роль Hyper-V (без перезагрузки в конце)**

```powershell
Install-WindowsFeature -Name Hyper-V -IncludeManagementTools -Restart
```

`-IncludeManagementTools` ставит консоль `virtmgmt.msc` и модуль PowerShell. `-Restart` перезагрузит сервер — на стенде это нормально, в продакшне согласуй окно.

**3. Посмотреть виртуальные коммутаторы**

```powershell
Get-VMSwitch | Format-Table Name, SwitchType, NetAdapterInterfaceDescription
```

Примерный вывод:

```text
Name        SwitchType NetAdapterInterfaceDescription
----        ---------- ------------------------------
External    External   Intel(R) 82574L Gigabit Network Connection
Default     Internal
```

`SwitchType` — `External`, `Internal`, `Private`. Если у External пусто в `NetAdapterInterfaceDescription` — коммутатор «отвязан» от физического адаптера, ВМ не выйдут в сеть.

**4. Создать External-коммутатор**

```powershell
New-VMSwitch -Name "Vektor-External" -NetAdapterName "Ethernet" -AllowManagementOS $true
```

`-NetAdapterName` — имя физического адаптера (посмотри `Get-NetAdapter`). `-AllowManagementOS $true` — хост сохранит сеть через этот коммутатор (иначе после создания коммутатора хост потеряет связь). В продакшне на боевом сервере это делают в окно обслуживания.

**5. Список ВМ и их состояние**

```powershell
Get-VM | Format-Table Name, State, CPUUsage, MemoryAssigned, Uptime
```

`State` — `Running`, `Off`, `Saved`, `Paused`. `MemoryAssigned` — сколько памяти реально выделено (для динамической памяти может быть меньше максимума).

**6. Включить репликацию на приёмнике (DC01)**

```powershell
Set-VMReplicationServer -ReplicationEnabled $true -AllowedAuthenticationType Kerberos -ReplicationKerberosAuthenticationPort 443 -DefaultStorageLocation "C:\Replica"
```

`-AllowedAuthenticationType Kerberos` — репликация по HTTPS с Kerberos. `-DefaultStorageLocation` — куда складывать реплики.

**7. Включить репликацию конкретной ВМ на источнике (SRV1C01)**

```powershell
Enable-VMReplication -VMName "TestVM" -ReplicaServerName "DC01.corp.vektor.lab" -ReplicaServerPort 443 -AuthenticationType Kerberos -ReplicationFrequencySec 300
```

`-ReplicationFrequencySec 300` — каждые 5 минут. Минимум — 30 секунд, максимум — 3 часа [ПРОВЕРИТЬ в твоей версии].

**8. Проверить состояние репликации**

```powershell
Get-VMReplication | Format-Table VMName, State, Health, LastReplicationTime
```

`State` — `Replicating`, `Error`, `Resynchronizing`. `Health` — `Normal`, `Warning`, `Critical`. Если `Error` — смотри `Get-VMReplication -VMName TestVM | Select *` и журнал `Hyper-V-Replica` в Event Viewer.

**9. Запустить живую миграцию**

```powershell
Move-VM -Name "TestVM" -DestinationHost "DC01.corp.vektor.lab" -IncludeStorage -DestinationStoragePath "C:\VMs"
```

`-IncludeStorage` — переносить и диски (Shared Nothing Live Migration). Без него нужен общий кластер. `-DestinationStoragePath` — куда на приёмнике.

**10. Failover реплики (переключение на реплику)**

```powershell
Start-VMFailover -VMName "TestVM" -AsTest
Complete-VMFailover -VMName "TestVM"
```

`-AsTest` — тестовое переключение без разрыва репликации (реплика запускается в изолированной сети). `Complete-VMFailover` — боевое переключение, реплика становится основной.

**11. Проверить, что ВМ видит сеть**

```powershell
Get-VMNetworkAdapter -VMName "TestVM" | Format-Table VMName, SwitchName, IPAddresses, Status
```

`SwitchName` — к какому коммутатору подключён адаптер. `IPAddresses` — если пусто, ВМ не получила IP (нет DHCP или статика не настроена).

**12. Посмотреть журнал Hyper-V**

```powershell
Get-WinEvent -LogName "Microsoft-Windows-Hyper-V-VMMS-Admin" -MaxEvents 20 | Format-Table TimeCreated, Id, LevelDisplayName, Message
```

Ищи ошибки с `LevelDisplayName = Error`. Частые ID: 14050 (не удалось запустить ВМ), 16000 (ошибка репликации) [ПРОВЕРИТЬ ID в твоей версии].

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком, L2 №1–43 пройдены.
- **SRV1C01** (10.10.10.25, Windows Server 2022) — существует с L2 №7, в домене `corp.vektor.lab`, учётка `adm.student` — доменный администратор.
- **DC01** (10.10.10.10, Windows Server 2022) — контроллер домена, в домене.
- **WIN11-CL01** (10.10.10.51, DHCP) — рабочая станция ivanov, для проверки связи.
- Роль Hyper-V **не установлена** ни на одной ВМ.
- Пароль стенда: `Lab#2026-vektor`.

### Снапшот

На хосте в VMware Workstation:

```text
vmrun -T ws snapshot "C:\Lab\vektor\VMs\SRV1C01\SRV1C01.vmx" before-l2-044
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-044
```

Для WIN11-CL01 (зашифрована из-за vTPM):

```text
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-044
```

### Шаги

1. **На SRV1C01** открой PowerShell от администратора. Проверь роль:

    ```powershell
    Get-WindowsFeature -Name Hyper-V
    ```

    Ожидаемо: `Install State: Available` — роль не стоит.

2. **На SRV1C01** установи роль:

    ```powershell
    Install-WindowsFeature -Name Hyper-V -IncludeManagementTools -Restart
    ```

    Ожидаемо: сервер перезагрузится, после входа `Get-WindowsFeature -Name Hyper-V` покажет `Installed`.

3. **На SRV1C01** посмотри физические адаптеры:

    ```powershell
    Get-NetAdapter | Format-Table Name, InterfaceDescription, Status
    ```

    Ожидаемо: один адаптер `Ethernet` со статусом `Up`. Запомни имя.

4. **На SRV1C01** создай External-коммутатор:

    ```powershell
    New-VMSwitch -Name "Vektor-External" -NetAdapterName "Ethernet" -AllowManagementOS $true
    ```

    Ожидаемо: команда отработает без ошибок. Проверь `Get-VMSwitch` — появится `Vektor-External` типа `External`. **Внимание:** после создания коммутатора сеть хоста может на 5–10 секунд «моргнуть» — это нормально.

5. **На SRV1C01** создай Internal-коммутатор для тестов:

    ```powershell
    New-VMSwitch -Name "Vektor-Internal" -SwitchType Internal
    ```

    Ожидаемо: `Get-VMSwitch` покажет два коммутатора.

6. **На SRV1C01** создай тестовую ВМ (без ОС, только для проверки механики):

    ```powershell
    New-VM -Name "TestVM" -MemoryStartupBytes 1GB -SwitchName "Vektor-External" -NewVHDPath "C:\VMs\TestVM\TestVM.vhdx" -NewVHDSizeBytes 20GB
    ```

    Ожидаемо: `Get-VM` покажет `TestVM` в состоянии `Off`.

7. **На DC01** включи приёмник репликации:

    ```powershell
    Install-WindowsFeature -Name Hyper-V -IncludeManagementTools -Restart
    Set-VMReplicationServer -ReplicationEnabled $true -AllowedAuthenticationType Kerberos -ReplicationKerberosAuthenticationPort 443 -DefaultStorageLocation "C:\Replica"
    ```

    Ожидаемо: DC01 перезагрузится, `Get-VMReplicationServer` покажет `ReplicationEnabled: True`. **В продакшне Hyper-V на DC не ставят** — это учебный компромисс, чтобы не создавать новую ВМ.

8. **На SRV1C01** включи репликацию TestVM на DC01:

    ```powershell
    Enable-VMReplication -VMName "TestVM" -ReplicaServerName "DC01.corp.vektor.lab" -ReplicaServerPort 443 -AuthenticationType Kerberos -ReplicationFrequencySec 300
    ```

    Ожидаемо: команда отработает. `Get-VMReplication` покажет `State: InitialReplicationInProgress` или `Replicating`.

9. **На SRV1C01** запусти начальную репликацию:

    ```powershell
    Start-VMInitialReplication -VMName "TestVM"
    ```

    Ожидаемо: через 1–2 минуты `Get-VMReplication` покажет `State: Replicating`, `Health: Normal`.

10. **На DC01** проверь, что реплика появилась:

    ```powershell
    Get-VM | Format-Table Name, State, ReplicationState
    ```

    Ожидаемо: `TestVM` в состоянии `Off` с `ReplicationState: Replica`.

11. **На SRV1C01** проверь сетевой адаптер ВМ:

    ```powershell
    Get-VMNetworkAdapter -VMName "TestVM" | Format-Table VMName, SwitchName, Status
    ```

    Ожидаемо: `SwitchName: Vektor-External`, `Status: Ok`.

12. **На WIN11-CL01** проверь связь с SRV1C01 (ВМ TestVM без ОС, поэтому проверяем только хост):

    ```powershell
    Test-NetConnection -ComputerName 10.10.10.25 -Port 443
    ```

    Ожидаемо: `TcpTestSucceeded: True` — порт репликации открыт.

13. **На SRV1C01** посмотри журнал Hyper-V:

    ```powershell
    Get-WinEvent -LogName "Microsoft-Windows-Hyper-V-VMMS-Admin" -MaxEvents 10 | Format-Table TimeCreated, Id, LevelDisplayName
    ```

    Ожидаемо: записи об успешном создании коммутатора и ВМ, ошибок нет.

14. **Запиши в `C:\Lab\vektor\stand-log.md`** что изменилось (см. раздел «Что изменилось на стенде»).

### Проверка

- [ ] На SRV1C01 роль Hyper-V установлена (`Get-WindowsFeature -Name Hyper-V` → `Installed`).
- [ ] На SRV1C01 есть коммутаторы `Vektor-External` (External) и `Vektor-Internal` (Internal).
- [ ] `TestVM` существует на SRV1C01 в состоянии `Off`.
- [ ] На DC01 роль Hyper-V установлена, `Get-VMReplicationServer` → `ReplicationEnabled: True`.
- [ ] `Get-VMReplication` на SRV1C01 показывает `State: Replicating`, `Health: Normal`.
- [ ] На DC01 `Get-VM` показывает `TestVM` с `ReplicationState: Replica`.
- [ ] `Test-NetConnection -ComputerName 10.10.10.25 -Port 443` с WIN11-CL01 → `TcpTestSucceeded: True`.
- [ ] В `stand-log.md` записаны изменения.

### Сломай и почини

**Заявка:**

> **Пользователь:** Петрова, HR
> **ВМ:** WIN10-CL02
> **Что написал:** «Не могу зайти на общую папку `\\FS01\Obshchee`, пишет "не удаётся найти сетевой путь". У Иванова на WIN11-CL01 та же проблема. Началось после обеда, до этого всё работало».
> **Срочность:** Высокая

**Как воспроизвести поломку** (на SRV1C01, после лабораторной):

1. Открой `Get-VMSwitch` — видишь `Vektor-External`.
2. «Случайно» отвяжи коммутатор от физического адаптера:

    ```powershell
    Set-VMSwitch -Name "Vektor-External" -NetAdapterName $null
    ```

    [ПРОВЕРИТЬ: в некоторых версиях параметр `-NetAdapterName $null` не принимается; альтернатива — `Remove-VMSwitch` и создать заново без привязки, либо через GUI `virtmgmt.msc` → Virtual Switch Manager → снять галочку с адаптера.]

3. Проверь на WIN10-CL02: `Test-NetConnection -ComputerName 10.10.10.20` — не проходит. На WIN11-CL01 то же самое.

**Диагностика:**

1. На WIN10-CL02: `Test-NetConnection -ComputerName 10.10.10.20` → `TcpTestSucceeded: False`. Пинг до шлюза 10.10.10.2 — тоже не идёт.
2. На WIN11-CL01: то же самое. Значит, проблема не в клиенте, а в сети или сервере.
3. На SRV1C01: `Get-VMSwitch | Format-Table Name, SwitchType, NetAdapterInterfaceDescription` → у `Vektor-External` пусто в `NetAdapterInterfaceDescription`. Коммутатор «висит в воздухе».
4. `Get-NetAdapter` на SRV1C01 → `Ethernet` в статусе `Up`, но трафик ВМ через него не идёт.
5. Смотрим журнал: `Get-WinEvent -LogName "Microsoft-Windows-Hyper-V-VMMS-Admin" -MaxEvents 20` → запись о том, что коммутатор отвязан от адаптера.

**Решение:**

```powershell
Set-VMSwitch -Name "Vektor-External" -NetAdapterName "Ethernet" -AllowManagementOS $true
```

Проверяем: `Get-VMSwitch` → `NetAdapterInterfaceDescription` заполнен. На WIN10-CL02 `Test-NetConnection -ComputerName 10.10.10.20` → `TcpTestSucceeded: True`.

**Ответ пользователю:**

> «Мария, проблема была на стороне сервера: виртуальный коммутатор Hyper-V на SRV1C01 потерял привязку к физическому адаптеру, из-за этого все ВМ остались без сети. Привязку восстановил, доступ к `\\FS01\Obshchee` должен работать. Проверьте, пожалуйста, и напишите, если что-то ещё не открывается».

**Закрытие заявки:** категория «Сеть / Виртуализация», решение «Восстановлена привязка виртуального коммутатора к физическому адаптеру», время — 15 минут.

### Что изменилось на стенде

- **SRV1C01:** установлена роль Hyper-V, созданы коммутаторы `Vektor-External` (External, привязан к `Ethernet`) и `Vektor-Internal` (Internal), создана ВМ `TestVM` (1 ГБ RAM, 20 ГБ VHDX, `C:\VMs\TestVM`), включена репликация на DC01.
- **DC01:** установлена роль Hyper-V (учебный компромисс), включён приёмник репликации (`C:\Replica`, Kerberos, порт 443), получена реплика `TestVM`.
- **WIN11-CL01, WIN10-CL02:** без изменений.
- **stand-log.md:** записаны все изменения выше с датой и временем.

### Откат

На хосте:

```text
vmrun -T ws stop "C:\Lab\vektor\VMs\SRV1C01\SRV1C01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\SRV1C01\SRV1C01.vmx" before-l2-044
vmrun -T ws start "C:\Lab\vektor\VMs\SRV1C01\SRV1C01.vmx"

vmrun -T ws stop "C:\Lab\vektor\VMs\DC01\DC01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-044
vmrun -T ws start "C:\Lab\vektor\VMs\DC01\DC01.vmx"
```

Для WIN11-CL01 — с `-vp "Lab#2026-vektor"`. После отката убедись, что `Get-WindowsFeature -Name Hyper-V` на SRV1C01 и DC01 показывает `Available`.

## 6. Ошибки новичков и безопасность

1. **Ставить Hyper-V на контроллер домена.** → DC начинает «тормозить», репликация AD ломается, снапшоты ВМ конфликтуют с AD. → В продакшне Hyper-V — отдельный хост, DC — отдельная ВМ или физический сервер. В лаборатории мы это сделали только чтобы не создавать новую ВМ.
2. **Создавать External-коммутатор на боевом сервере без окна.** → Хост на 5–10 секунд теряет сеть, RDP-сессия рвётся. → Согласуй окно, делай через консоль VMware/IPMI, а не по RDP.
3. **Забыть `-AllowManagementOS $true`.** → Хост теряет сеть после создания коммутатора, управлять им можно только через консоль. → Всегда указывай параметр или проверяй `Get-VMSwitch` после создания.
4. **Репликация без проверки свободного места.** → Реплика не создаётся, `Health: Critical`, в журнале ошибка о нехватке места. → Перед включением проверь `Get-PSDrive` на приёмнике, оставь запас 20–30%.
5. **Живая миграция без общего хранилища и без `-IncludeStorage`.** → Ошибка «No common storage», миграция не запускается. → Либо кластер с CSV/SMB, либо `-IncludeStorage` для Shared Nothing.
6. **Игнорировать `Processor Compatibility`.** → Миграция на хост с другим CPU падает с ошибкой. → Включи `Set-VMProcessor -CompatibilityForMigrationEnabled $true` перед миграцией [ПРОВЕРИТЬ название параметра в твоей версии].
7. **Не проверять `Get-VMReplication` после настройки.** → Думаешь, что реплика есть, а её нет. → Всегда проверяй `State` и `Health`, а также `LastReplicationTime`.
8. **Удалять снапшоты ВМ на работающем сервере без понимания.** → Долгая «заморозка» ВМ, таймауты приложений. → Снапшоты — не бэкап; для бэкапа — Hyper-V VSS или сторонние средства.

### Безопасность

- **Не отключай проверку подлинности репликации** (`-AllowedAuthenticationType None`) в продакшне — это открытый HTTP без шифрования, трафик можно перехватить. Только Kerberos или Certificate.
- **Не давай доступ к `virtmgmt.msc` всем подряд.** Членство в группе `Hyper-V Administrators` = фактически root на хосте: можно смонтировать диск ВМ и прочитать данные другой ВМ.
- **Не храни реплики на том же физическом хранилище, что и оригинал.** Пожар/отказ диска убьёт оба экземпляра.
- **Пароль стенда `Lab#2026-vektor` — только для стенда.** В реальной работе — уникальные пароли, LAPS для локальных админов (пройдено в L2 №23).

## 7. Вопросы на собеседовании

**Вопрос 1. Чем Hyper-V отличается от VMware Workstation?**

Как задают: «Вы работали с Hyper-V? Объясните, чем он отличается от VMware Workstation».

Ответ: «Hyper-V — гипервизор типа 1, работает прямо на железе, Windows Server с ролью Hyper-V — это родительский раздел, который управляет гипервизором. VMware Workstation — тип 2, работает поверх ОС. Hyper-V даёт лучшую производительность и подходит для продакшна, Workstation — для разработки и тестов. На стенде я ставил Hyper-V на SRV1C01, создавал External и Internal коммутаторы, настраивал репликацию на DC01 и проверял состояние через `Get-VMReplication`».

Что хочет услышать: понимание разницы типов гипервизоров и практический опыт.

Красный флаг: «Hyper-V — это то же самое, что VMware Workstation, только от Microsoft».

**Вопрос 2. Три типа виртуальных коммутаторов Hyper-V — в чём разница?**

Как задают: «Какие типы виртуальных коммутаторов вы знаете и когда какой использовать?»

Ответ: «External привязывается к физическому адаптеру, ВМ выходят в реальную сеть — для продакшна. Internal — только между хостом и ВМ, без выхода наружу — для изолированных тестов. Private — только между ВМ, хост не участвует — для полной изоляции. На стенде я создавал External `Vektor-External` с `-AllowManagementOS $true`, чтобы хост сохранил сеть, и Internal `Vektor-Internal` для тестов».

Что хочет услышать: чёткое понимание трёх типов и параметра `-AllowManagementOS`.

Красный флаг: путаница между Internal и Private.

**Вопрос 3. Как работает репликация Hyper-V и чем отличается от живой миграции?**

Как задают: «Объясните разницу между репликацией и живой миграцией».

Ответ: «Репликация — асинхронная, копирует ВМ на другой хост по HTTPS/Kerberos, реплика отстаёт на интервал (5–15 минут). При аварии — failover вручную или автоматически. Живая миграция — перенос работающей ВМ без простоя, требует общего хранилища или Shared Nothing, доверия между хостами, сети для миграции. Репликация — для DR, миграция — для обслуживания хостов. На стенде я настраивал репликацию `TestVM` с SRV1C01 на DC01 через `Enable-VMReplication` и проверял `Get-VMReplication`».

Что хочет услышать: понимание асинхронности репликации и требований к миграции.

Красный флаг: «Репликация — это то же самое, что живая миграция».

**Вопрос 4. Что нужно для живой миграции Hyper-V?**

Как задают: «Какие требования к живой миграции?»

Ответ: «Общее хранилище (SMB 3.0, CSV, iSCSI) или Shared Nothing Live Migration с `-IncludeStorage`. Доверие между хостами — Kerberos или CredSSP. Сеть для миграции — TCP 6600 [ПРОВЕРИТЬ порт]. Одинаковые процессоры или включённый Processor Compatibility. Одинаковые версии Hyper-V. На стенде я запускал `Move-VM -Name TestVM -DestinationHost DC01.corp.vektor.lab -IncludeStorage -DestinationStoragePath C:\VMs`».

Что хочет услышать: список требований и понимание Shared Nothing.

Красный флаг: «Просто нажать кнопку Migrate — и всё».

**Вопрос 5. Как диагностировать проблему с сетью ВМ в Hyper-V?**

Как задают: «ВМ не выходит в сеть. Ваши действия?»

Ответ: «Сначала `Get-VMSwitch` — проверить, что External-коммутатор привязан к физическому адаптеру (`NetAdapterInterfaceDescription` не пуст). Потом `Get-VMNetworkAdapter -VMName` — к какому коммутатору подключён адаптер ВМ. Потом `Get-NetAdapter` на хосте — адаптер в статусе `Up`. Потом журнал `Microsoft-Windows-Hyper-V-VMMS-Admin`. На стенде я воспроизводил такую поломку: отвязывал коммутатор от адаптера, ВМ теряли сеть, лечил через `Set-VMSwitch -NetAdapterName Ethernet`».

Что хочет услышать: последовательность диагностики от коммутатора к адаптеру ВМ.

Красный флаг: «Перезагрузить всё — и посмотреть».

## 8. Источники (официальная документация)

- **Microsoft Learn** (`learn.microsoft.com`), раздел «Hyper-V» — статья «Hyper-V technology overview», поиск: `Hyper-V technology overview site:learn.microsoft.com`.
- **Microsoft Learn**, раздел «Hyper-V» — статья «Create a virtual switch for Hyper-V virtual machines», поиск: `Create virtual switch Hyper-V site:learn.microsoft.com`.
- **Microsoft Learn**, раздел «Hyper-V» — статья «Set up Hyper-V Replica», поиск: `Set up Hyper-V Replica site:learn.microsoft.com`.
- **Microsoft Learn**, раздел «Hyper-V» — статья «Live Migration Overview», поиск: `Live Migration Overview Hyper-V site:learn.microsoft.com`.
- **Microsoft Learn**, справочник PowerShell — `Get-VM`, `New-VMSwitch`, `Enable-VMReplication`, `Move-VM`, поиск: `Get-VM PowerShell site:learn.microsoft.com`.
- **Microsoft Learn**, раздел «Windows Server» — статья «Hyper-V Processor Compatibility», поиск: `Processor Compatibility Hyper-V site:learn.microsoft.com` [ПРОВЕРИТЬ актуальность названия параметра].
