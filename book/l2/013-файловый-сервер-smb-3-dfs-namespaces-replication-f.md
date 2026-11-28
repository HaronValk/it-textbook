# Файловый сервер: SMB 3, DFS Namespaces/Replication, FSRM, квоты, теневые копии, права доступа

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`:

> **Пользователь:** Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Открываю `\\FS01\Buh` — пишет "Отказано в доступе". Вчера всё работало. И ещё: пропал файл "ОСВ_март.xlsx", который я сохранял утром. Срочно, отчёт сдавать через час!»
> **Срочность:** Высокая

Это классика первого года в поддержке. За одной строчкой «нет доступа» может стоять: слетевшая группа в NTFS-правах, переполненная квота, отключённая шара, сломанный DFS-линк или пользователь, который случайно удалил файл и хочет его вернуть. Инженер L2 должен не «перезалить права и уйти», а найти корневую причину и уметь вернуть файл из теневой копии, не поднимая бэкап.

После этой главы ты будешь: понимать, как SMB 3 защищает трафик и почему это важно для 1С и бухгалтерии; уметь поднять DFS Namespace и объяснить, зачем он нужен, когда шары уже работают; настраивать квоты и FSRM (File Server Resource Manager — диспетчер ресурсов файлового сервера); включать теневые копии и восстанавливать из них файлы; разбирать эффективные права через `icacls` и `Get-Acl`; и главное — диагностировать «нет доступа» по шагам, а не наугад.

## 2. Теория «под капотом»

### SMB: что это и какие версии

SMB (Server Message Block) — протокол доступа к файлам и принтерам по сети. Работает поверх TCP-порта **445** (старый NetBIOS-порт 139 — наследие, в современных сетях не нужен). На Windows Server 2019/2022 актуальна **SMB 3.1.1**, и она даёт три вещи, которых нет в SMB 1/2:

- **Шифрование** (SMB Encryption) — трафик между клиентом и сервером шифруется. Критично, когда по сети ходят базы 1С, зарплаты, персональные данные.
- **Подпись** (Signing) — защита от подмены пакетов (MITM). В домене подпись по умолчанию включена для SMB-клиента.
- **Многоканальность** (SMB Multichannel) и **прозрачный переход** (SMB Transparent Failover) — для отказоустойчивых файловых кластеров.

SMB 1.0 (и SMB 2.0) на современных серверах **отключён** — это правильно, потому что SMB1 уязвим (WannaCry, EternalBlue). Если старый сканер или МФУ требует SMB1 — это повод менять устройство, а не включать протокол.

### Схема: путь от клиента до файла

```text
WIN11-CL01 (клиент)                     FS01 (файловый сервер)
+-----------------+                    +---------------------------+
| ivanov (домен)  |  SMB 3.1.1 / 445   |  Служба LanmanServer      |
| \\FS01\Buh\...  | -----------------> |  -> Шара "Buh"            |
+-----------------+   шифрование,      |     (SMB-права: Share)    |
                       подпись          |  -> NTFS-права на папке   |
                                        |  -> Квота (FSRM)          |
                                        |  -> Теневая копия (VSS)   |
                                        +---------------------------+
```

Ключевая мысль: **доступ определяется пересечением двух наборов прав** — SMB-права шары (Share permissions) и NTFS-права на папке. Итоговое право = самое строгое из двух. Плюс проверяются квоты и (если включено) FSRM-фильтры.

### DFS Namespaces и DFS Replication

**DFS Namespace (DFS-N)** — это «виртуальное дерево» путей. Вместо `\\FS01\Buh` пользователь открывает `\\corp.vektor.lab\Shares\Buh`, а за этим путём может стоять любой сервер. Зачем: когда FS01 устареет и файлы переедут на новый сервер, пользователи не заметят — меняется только цель линка в DFS, ярлыки остаются.

**DFS Replication (DFS-R)** — репликация содержимого папок между серверами (например, между двумя офисами). Работает поверх RPC, использует сжатие и дельта-репликацию (передаёт только изменённые блоки). На нашем стенде второго файлового сервера нет, поэтому DFS-R останется **теорией** — но DFS-N сделать можно и нужно.

### FSRM, квоты, теневые копии

- **FSRM** — роль «Файловые службы и службы хранилища → Диспетчер ресурсов файлового сервера». Умеет: квоты (мягкие/жёсткие), фильтры файлов (запрет `.exe`, `.mp3`), отчёты об использовании диска, экранирование файлов (file screening).
- **Квоты** бывают двух видов: **NTFS-квоты** (встроенные в том, считаются по владельцу файла) и **квоты FSRM** (гибче: по папке, по шаблону, с уведомлениями). На практике чаще берут FSRM.
- **Теневые копии (Volume Shadow Copy Service, VSS)** — мгновенные снимки тома. Пользователь через вкладку «Предыдущие версии» в проводнике восстанавливает файл сам, без участия админа. Это не заменяет бэкап, но снимает 80% заявок «верните файл».

### Права доступа: NTFS vs Share

- **Share permissions** — три уровня: Full Control, Change, Read. Грубые, применяются только по сети.
- **NTFS permissions** — детальные (Read, Write, Modify, Full Control, плюс специальные). Применяются и локально, и по сети.
- **Правило**: на шаре ставь **Everyone → Full Control** (или Change), а реальные ограничения делай через NTFS. Так проще диагностировать и не путаться. В рабочей среде это стандартная практика Microsoft.
- **Наследование**: по умолчанию дочерние папки наследуют права родителя. Отключение наследования — частая причина «пропал доступ».
- **Эффективные права** = сумма разрешающих минус запрещающие (Deny всегда побеждает).

## 3. Аналогия из жизни

Представь офисное здание с проходной. **SMB** — это пропускная система: охранник на входе проверяет твой бейдж (аутентификация) и решает, пускать ли тебя в здание вообще. **Share permissions** — это турникет на входе в конкретный отдел: пускает/не пускает. **NTFS-права** — это уже замки на дверях кабинетов внутри отдела: даже если ты прошёл турникет, в кабинет главбуха тебя не пустят. **Квота** — это ограничение по весу сумки: сколько можешь пронести в отдел. **Теневая копия** — это видеозапись с камеры: если ты потерял документ, можно отмотать и посмотреть, где он лежал час назад. **DFS** — это единая навигация по зданию: неважно, в каком крыле сейчас сидит отдел, табличка «Бухгалтерия» ведёт туда, куда надо.

Где аналогия ломается: в реальном здании охранник один, а в SMB права проверяются на каждом шаге (шара → папка → файл), и ошибка на любом шаге даёт «Отказано в доступе» без объяснения причины.

## 4. Практика и команды

Все команды — на FS01 (PowerShell от `adm.student`) или на WIN11-CL01 (клиент).

### 1. Посмотреть, какие SMB-версии включены и что слушает сервер

```powershell
Get-SmbServerConfiguration | Select-Object EnableSMB1Protocol, EnableSMB2Protocol, EncryptData, RequireSecuritySignature
Get-SmbServerNetworkInterface
```

`EnableSMB1Protocol` должен быть `False`. `EncryptData = True` — шифрование включено для всех шар (нагружает CPU, но для бухгалтерии оправдано). `RequireSecuritySignature = True` — подпись обязательна.

### 2. Список шар и их SMB-права

```powershell
Get-SmbShare
Get-SmbShareAccess -Name Buh
```

`Get-SmbShare` покажет имя, путь, описание. `Get-SmbShareAccess` — кто и с каким уровнем (Read/Change/Full) имеет доступ к шаре. Пример вывода (примерно):

```text
Name  ScopeName AccountName AccessControlType AccessRight
----  --------- ----------- ----------------- -----------
Buh   *         Everyone    Allow             Full
Buh   *         GG-Buh      Allow             Change
```

### 3. NTFS-права на папке

```powershell
Get-Acl -Path 'C:\Shares\Buh' | Format-List
(Get-Acl -Path 'C:\Shares\Buh').Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited
```

Смотрим: `IsInherited = True` — право унаследовано; `False` — задано явно. `AccessControlType = Deny` — запрет, он всегда побеждает.

### 4. Эффективные права конкретного пользователя

```powershell
$acl = Get-Acl -Path 'C:\Shares\Buh'
$acl.Access | Where-Object { $_.IdentityReference -match 'ivanov|GG-Buh' }
```

В GUI: правый клик на папке → **Свойства → Безопасность → Дополнительно → вкладка «Действующие права доступа»** → выбрать пользователя → «Просмотреть действующие права». Это самый быстрый способ ответить на «почему у Иванова нет доступа».

### 5. `icacls` — быстрая проверка и правка из CMD

```cmd
icacls C:\Shares\Buh
icacls C:\Shares\Buh /grant "VEKTOR\GG-Buh:(OI)(CI)M" /T
icacls C:\Shares\Buh /remove "Everyone" /T
```

`(OI)` — Object Inherit (файлы), `(CI)` — Container Inherit (папки), `M` — Modify, `/T` — рекурсивно. `icacls` удобен в скриптах и в runbook'ах.

### 6. Создать шару и выставить права

```powershell
New-Item -Path 'C:\Shares\Buh' -ItemType Directory -Force
New-SmbShare -Name 'Buh' -Path 'C:\Shares\Buh' -FullAccess 'Everyone'
Grant-SmbShareAccess -Name 'Buh' -AccountName 'VEKTOR\GG-Buh' -AccessRight Change -Force
```

Шара с `Everyone: Full` — норма для внутренней сети, реальные ограничения — на NTFS. В рабочей среде так и делают, но с оговоркой: если сервер смотрит в интернет — недопустимо.

### 7. Включить теневые копии (VSS) и посмотреть их

```powershell
# На FS01, от админа
vssadmin list shadows /for=C:
# Создать снимок вручную (для теста)
wmic shadowcopy call create Volume='C:\'
```

В GUI: **Свойства диска C: → вкладка «Теневые копии» → «Создать сейчас»**. Расписание — через «Параметры». На клиенте: правый клик на файле → **Свойства → Предыдущие версии**.

### 8. FSRM: квота на папку

```powershell
# Установить роль (если ещё нет)
Install-WindowsFeature -Name FS-Resource-Manager -IncludeManagementTools

# Создать жёсткую квоту 2 ГБ на папку Buh
New-FsrmQuota -Path 'C:\Shares\Buh' -Size 2GB -SoftLimit:$false
Get-FsrmQuota
```

`-SoftLimit:$false` — жёсткая квота (запись блокируется при превышении). `$true` — мягкая (только уведомление). В GUI: **Диспетчер ресурсов файлового сервера → Квоты**.

### 9. FSRM: фильтр файлов (запрет `.exe` и `.mp3`)

```powershell
New-FsrmFileGroup -Name 'Blocked-Ext' -IncludePattern @('*.exe','*.mp3','*.mkv')
New-FsrmFileScreen -Path 'C:\Shares\Buh' -IncludeGroup 'Blocked-Ext'
```

Пользователь не сможет сохранить `.exe` в папку — получит ошибку. Полезно против «а я тебе тут программку скинул».

### 10. DFS Namespace: создать корень и линк

```powershell
Install-WindowsFeature -Name FS-DFS-Namespace -IncludeManagementTools
New-DfsnRoot -Path '\\FS01\Shares' -Type Standalone -TargetPath '\\FS01\Shares'
New-DfsnFolder -Path '\\FS01\Shares\Buh' -TargetPath '\\FS01\Buh'
New-DfsnFolder -Path '\\FS01\Shares\HR'  -TargetPath '\\FS01\HR'
Get-DfsnRoot
Get-DfsnFolder -Path '\\FS01\Shares\*'
```

`Standalone` — без домена (у нас домен есть, но DFS-N в домене — тема следующего уровня; standalone работает и без AD). Пользователь открывает `\\FS01\Shares\Buh` — попадает в `\\FS01\Buh`. Если завтра папка переедет — меняем только `TargetPath`.

### 11. Диагностика «нет доступа» с клиента

```powershell
# На WIN11-CL01
Test-NetConnection -ComputerName FS01 -Port 445
net use \\FS01\Buh
Get-SmbConnection
Get-SmbSession -ClientComputerName '10.10.10.51'   # на FS01
```

`Test-NetConnection` проверяет, что порт 445 открыт. `net use` покажет ошибку доступа. `Get-SmbConnection` на клиенте — какая версия SMB и какая учётка используется. `Get-SmbSession` на сервере — кто сейчас подключён (полезно, когда «файл занят»).

### 12. Проверить, кто держит файл

```powershell
# На FS01
Get-SmbOpenFile | Where-Object { $_.Path -like '*ОСВ_март.xlsx*' }
Close-SmbOpenFile -FileId <id> -Force
```

`Get-SmbOpenFile` покажет, кто и с какого клиента открыл файл. `Close-SmbOpenFile` принудительно закроет (пользователь потеряет несохранённые изменения — предупреди!).

## 5. Лабораторная работа

### Предусловия

- Стенд L1 полностью готов: DC01 (AD `corp.vektor.lab`, OU `Company`, группы `GG-Buh`, `GG-HR`, `GG-Sklad`, `GG-IT`), FS01 (10.10.10.20, в домене, шары `Obshchee`, `Buh`, `HR`), WIN11-CL01 (10.10.10.51, в домене, вход `VEKTOR\ivanov`), WIN10-CL02 (10.10.10.52, вход `VEKTOR\petrova`).
- На FS01 роль «Файловые службы» установлена (L1 №46), FSRM и DFS-N — **ещё нет** (поставим в этой лабораторной).
- Пароль стенда `Lab#2026-vektor`, учётка `adm.student` — доменный админ.

### Снапшот

В VMware Workstation на хосте: на FS01, WIN11-CL01, WIN10-CL02, DC01 — снапшот с именем `before-l2-013`.

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-013
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-013
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-013
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-013
```

[ПРОВЕРИТЬ] точный синтаксис `vmrun snapshot` в твоей версии VMware Workstation — в некоторых версиях требуется `-vp` только для зашифрованных ВМ.

### Шаги

1. **На FS01** (RDP или консоль VMware, вход `VEKTOR\adm.student`). Открой PowerShell от админа. Проверь текущее состояние SMB:

    ```powershell
    Get-SmbServerConfiguration | Select-Object EnableSMB1Protocol, EnableSMB2Protocol, EncryptData, RequireSecuritySignature
    ```

    Ожидаемо: `EnableSMB1Protocol = False`, `EnableSMB2Protocol = True`, `EncryptData = False` (по умолчанию), `RequireSecuritySignature = True`. Если SMB1 включён — выключи: `Set-SmbServerConfiguration -EnableSMB1Protocol $false -Force`.

2. **На FS01** включи шифрование SMB для шар (для бухгалтерии оправдано):

    ```powershell
    Set-SmbServerConfiguration -EncryptData $true -Force
    ```

    Ожидаемо: команда отработает без ошибок. Проверь: `Get-SmbServerConfiguration | Select EncryptData` → `True`. **Внимание:** старые клиенты (Windows 7, некоторые NAS) могут перестать подключаться — на нашем стенде таких нет.

3. **На FS01** установи FSRM и DFS-N:

    ```powershell
    Install-WindowsFeature -Name FS-Resource-Manager, FS-DFS-Namespace -IncludeManagementTools
    ```

    Ожидаемо: `Success: True`, `Restart Needed: No`. В «Диспетчере сервера» появятся роли.

4. **На FS01** проверь шары и их SMB-права:

    ```powershell
    Get-SmbShare
    Get-SmbShareAccess -Name Buh
    ```

    Ожидаемо: шары `Obshchee`, `Buh`, `HR` (созданы в L1 №46). У `Buh` — `Everyone: Full` (или `Change` — как настраивал в L1). Запиши в `stand-log.md` фактическое состояние.

5. **На FS01** проверь NTFS-права на `C:\Shares\Buh` (путь из L1 №46; если у тебя папка называется иначе — сверься с `stand-log.md`):

    ```powershell
    (Get-Acl -Path 'C:\Shares\Buh').Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited
    ```

    Ожидаемо: `VEKTOR\GG-Buh` с `Modify` (или `FullControl`), `IsInherited = True` (если наследование не отключал). `Everyone` — только на шаре, не на NTFS.

6. **На FS01** включи теневые копии и создай снимок вручную:

    ```powershell
    vssadmin list shadows /for=C:
    wmic shadowcopy call create Volume='C:\'
    vssadmin list shadows /for=C:
    ```

    Ожидаемо: до создания — «No items found» (примерно), после — одна запись с датой/временем. В GUI: **Свойства диска C: → Теневые копии** — увидишь снимок. Настрой расписание: «Параметры» → «Расписание» → раз в день в 12:00 (для стенда достаточно).

7. **На FS01** создай жёсткую квоту 2 ГБ на `C:\Shares\Buh`:

    ```powershell
    New-FsrmQuota -Path 'C:\Shares\Buh' -Size 2GB -SoftLimit:$false
    Get-FsrmQuota
    ```

    Ожидаемо: квота создана, `Size = 2147483648`, `SoftLimit = False`. В GUI: **Диспетчер ресурсов файлового сервера → Квоты**.

8. **На FS01** создай DFS-корень и линки:

    ```powershell
    New-DfsnRoot -Path '\\FS01\Shares' -Type Standalone -TargetPath '\\FS01\Shares'
    New-DfsnFolder -Path '\\FS01\Shares\Buh' -TargetPath '\\FS01\Buh'
    New-DfsnFolder -Path '\\FS01\Shares\HR'  -TargetPath '\\FS01\HR'
    Get-DfsnFolder -Path '\\FS01\Shares\*'
    ```

    Ожидаемо: два линка, `State = Online`. Если `New-DfsnRoot` ругается на существующий путь — сначала создай пустую папку `C:\DFSRoots\Shares` и укажи её как `TargetPath` [ПРОВЕРИТЬ в твоей версии — поведение `New-DfsnRoot` при существующем пути].

9. **На WIN11-CL01** (вход `VEKTOR\ivanov`) проверь доступ через DFS-путь:

    ```powershell
    Test-NetConnection -ComputerName FS01 -Port 445
    net use \\FS01\Shares\Buh
    Get-SmbConnection
    ```

    Ожидаемо: `TcpTestSucceeded = True`, `net use` — «Команда выполнена успешно», `Get-SmbConnection` покажет `Dialect 3.1.1` и `Encrypted True` (после шага 2). Открой в проводнике `\\FS01\Shares\Buh` — видишь содержимое `\\FS01\Buh`.

10. **На WIN11-CL01** создай тестовый файл и проверь теневую копию:

    ```powershell
    'test' | Out-File '\\FS01\Shares\Buh\test-ivanov.txt'
    ```

    Затем на FS01 создай новый снимок (`wmic shadowcopy call create Volume='C:\'`). На WIN11-CL01: правый клик на `test-ivanov.txt` → **Свойства → Предыдущие версии** → выбери снимок → «Восстановить». Ожидаемо: файл вернулся к состоянию на момент снимка.

11. **На WIN10-CL02** (вход `VEKTOR\petrova`) проверь, что доступа к `Buh` нет:

    ```powershell
    net use \\FS01\Shares\Buh
    ```

    Ожидаемо: ошибка «Отказано в доступе» (System error 5). Петрова в `GG-HR`, не в `GG-Buh` — так и должно быть. Запиши это в `stand-log.md` как эталон поведения.

12. **На FS01** проверь открытые файлы и сессии:

    ```powershell
    Get-SmbSession
    Get-SmbOpenFile
    ```

    Ожидаемо: сессия от `10.10.10.51` (ivanov) и `10.10.10.52` (petrova), открытые файлы — `test-ivanov.txt` (если ещё открыт).

### Проверка

- [ ] `Get-SmbServerConfiguration` показывает `EnableSMB1Protocol = False`, `EncryptData = True`.
- [ ] Роли `FS-Resource-Manager` и `FS-DFS-Namespace` установлены на FS01.
- [ ] Шары `Obshchee`, `Buh`, `HR` видны в `Get-SmbShare`.
- [ ] NTFS-права на `C:\Shares\Buh` содержат `VEKTOR\GG-Buh`.
- [ ] `vssadmin list shadows /for=C:` показывает хотя бы один снимок.
- [ ] `Get-FsrmQuota` показывает квоту 2 ГБ на `C:\Shares\Buh`.
- [ ] `Get-DfsnFolder -Path '\\FS01\Shares\*'` показывает линки `Buh` и `HR` в состоянии `Online`.
- [ ] С WIN11-CL01 `\\FS01\Shares\Buh` открывается, `Get-SmbConnection` показывает `Dialect 3.1.1` и `Encrypted True`.
- [ ] С WIN10-CL02 `\\FS01\Shares\Buh` даёт «Отказано в доступе».
- [ ] Восстановление файла из «Предыдущих версий» работает.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Открываю `\\FS01\Buh` — "Отказано в доступе". Вчера работало. И пропал файл "ОСВ_март.xlsx", который сохранял утром. Срочно!»
> **Срочность:** Высокая

**Как воспроизвести поломку** (на FS01, от `adm.student`):

1. Убедись, что `ivanov` входит в `GG-Buh` (это состояние L1 №43–44).
2. Сломай NTFS-права: удали явное разрешение для `GG-Buh` на `C:\Shares\Buh`:

    ```powershell
    icacls C:\Shares\Buh /remove:g "VEKTOR\GG-Buh" /T
    ```

    Теперь у `GG-Buh` нет прав на папку — ivanov получит «Отказано в доступе», хотя шара открыта.
3. Сломай файл: на FS01 удали `C:\Shares\Buh\ОСВ_март.xlsx` (создай его заранее от ivanov, чтобы был снимок).

**Диагностика (по шагам):**

1. С WIN11-CL01: `Test-NetConnection -ComputerName FS01 -Port 445` → `TcpTestSucceeded = True`. Значит, сеть и SMB-служба живы — проблема в правах, не в сети.
2. `net use \\FS01\Buh` → «Отказано в доступе» (System error 5). Подтверждает проблему прав.
3. На FS01: `Get-SmbShareAccess -Name Buh` → `Everyone: Full` (или `Change`). Шара открыта — значит, проблема на NTFS.
4. На FS01: `(Get-Acl 'C:\Shares\Buh').Access | Format-Table IdentityReference, FileSystemRights, IsInherited` → **нет** `VEKTOR\GG-Buh`. Вот причина.
5. Проверь, что ivanov действительно в группе: на DC01 `Get-ADGroupMember GG-Buh` → ivanov есть. Значит, дело не в членстве.
6. Файл: на FS01 `vssadmin list shadows /for=C:` → есть снимок до удаления. На WIN11-CL01 правый клик на папке `Buh` → **Свойства → Предыдущие версии** → выбери снимок → «Открыть» → найди `ОСВ_март.xlsx` → «Копировать» → вставь обратно в `Buh`.

**Решение:**

```powershell
# На FS01
icacls C:\Shares\Buh /grant "VEKTOR\GG-Buh:(OI)(CI)M" /T
```

Проверь: `(Get-Acl 'C:\Shares\Buh').Access | Where-Object { $_.IdentityReference -match 'GG-Buh' }` → `Modify`, `IsInherited = True` (или `False`, если задал явно — оба варианта рабочие, но лучше наследование).

**Ответ пользователю:**

> Иван, доступ восстановлен — слетело разрешение группы «Бухгалтерия» на папке. Файл `ОСВ_март.xlsx` восстановлен из теневой копии за сегодня, проверь содержимое. Если снова пропадёт — сразу пиши, разберёмся, почему.

**Закрытие заявки:** категория «Файловый доступ → NTFS-права», решение «восстановлено разрешение GG-Buh, файл восстановлен из VSS», время — 15 минут. Запись в `stand-log.md`: «L2-13: сломаны/восстановлены NTFS-права на C:\Shares\Buh; проверено восстановление из VSS».

### Что изменилось на стенде

- **FS01:** установлены роли `FS-Resource-Manager` и `FS-DFS-Namespace`; включено `EncryptData = True` для SMB; создана жёсткая квота 2 ГБ на `C:\Shares\Buh`; создан DFS-корень `\\FS01\Shares` с линками `Buh` → `\\FS01\Buh` и `HR` → `\\FS01\HR`; включены теневые копии тома C: с расписанием раз в день; в `C:\Shares\Buh` создан тестовый файл `test-ivanov.txt`.
- **WIN11-CL01:** проверен доступ через DFS-путь, восстановлен файл из предыдущей версии.
- **WIN10-CL02:** проверено отсутствие доступа к `Buh` (эталон).
- **DC01:** без изменений (только чтение `Get-ADGroupMember`).
- **stand-log.md:** запись о выполнении L2-13.

### Откат

В VMware Workstation: правый клик на ВМ → **Snapshot Manager** → выбери `before-l2-013` → **Restore**. Или через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-013
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-013
```

Для WIN11-CL01 (зашифрована) добавь `-vp "Lab#2026-vektor"` [ПРОВЕРИТЬ синтаксис в твоей версии]. После отката обнови `stand-log.md`: «L2-13 откатан к before-l2-013».

## 6. Ошибки новичков и безопасность

1. **Ставить `Everyone: Full` и на шаре, и на NTFS.** → Любой, кто прошёл аутентификацию, читает и удаляет всё. → На шаре — `Everyone: Full` (или `Change`), на NTFS — конкретные группы (`GG-Buh`, `GG-HR`).
2. **Отключать наследование «на всякий случай».** → Дочерние папки теряют права родителя, пользователи жалуются на «пропал доступ». → Отключай наследование только осознанно, копируя текущие права (`icacls ... /inheritance:d`), а не очищая.
3. **Использовать Deny для «запрета».** → Deny побеждает любое Allow, и пользователь, который в двух группах, теряет доступ непредсказуемо. → Не ставь Deny, если можно просто не давать Allow.
4. **Включать SMB1 «чтобы заработал старый сканер».** → Открываешь дыру EternalBlue. → Меняй устройство или настраивай SMB2/3; SMB1 — только в изолированном сегменте и с письменным обоснованием.
5. **Считать теневые копии бэкапом.** → VSS живёт на том же диске; при отказе диска снимки пропадут вместе с данными. → VSS — для быстрого восстановления, бэкап — отдельно (L1 №48, L2 №49).
6. **Ставить квоту без уведомлений.** → Пользователь упирается в лимит и не понимает, почему «не сохраняется». → В FSRM настрой уведомления (порог 85%, 95%, 100%) на почту админа и пользователя.
7. **Закрывать файл через `Close-SmbOpenFile` без предупреждения.** → Пользователь теряет несохранённые данные. → Сначала позвони, предупреди, потом закрывай.
8. **Забывать про DFS-линк при переезде папки.** → Пользователи ходят по старому пути, получают ошибку. → Меняй `TargetPath` линка, а не путь в ярлыках.

### Безопасность

В рабочей среде **нельзя**: включать SMB1 без письменного обоснования; давать `Everyone: Full` на шаре, смотрящей в интернет; хранить на файловом сервере пароли/ключи в открытом виде; отключать аудит доступа к папкам с персональными данными (152-ФЗ); использовать один пароль на весь стенд (у нас `Lab#2026-vektor` — только для лаборатории). Шифрование SMB (`EncryptData = True`) — обязательный минимум для бухгалтерии и 1С, но помни: оно грузит CPU, на слабом сервере может просадить производительность — проверяй на пилотной группе.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем отличаются Share permissions от NTFS и что важнее?»**

Ответ: Share permissions — грубые (Read/Change/Full), применяются только при доступе по сети. NTFS — детальные, применяются и локально, и по сети. Итоговое право — самое строгое из двух. На практике на шаре ставят `Everyone: Full` (или `Change`), а реальные ограничения — на NTFS, потому что так проще диагностировать и не путаться. Если пользователь говорит «нет доступа», проверяю оба уровня.

*Что хочет услышать интервьюер:* понимание, что доступ — это пересечение, и что диагностика идёт по обоим уровням.

*Красный флаг:* «Share permissions вообще не нужны» или «NTFS важнее, шара не важна».

**Вопрос 2. «Пользователь удалил файл на шаре. Как вернёшь?»**

Ответ: Сначала проверю, включены ли теневые копии (`vssadmin list shadows /for=C:`). Если есть — на клиенте правый клик на папке → «Предыдущие версии» → выбрать снимок → восстановить. Если снимков нет — смотрю бэкап (Windows Server Backup на FS01, L1 №48). Если и бэкапа нет — файл потерян, объясняю пользователю и предлагаю включить VSS на будущее. В рабочей среде VSS настроен по расписанию, и 80% таких заявок закрываются за 5 минут без админа.

*Что хочет услышать интервьюер:* знание VSS и понимание, что это не бэкап.

*Красный флаг:* «Подниму бэкап всего сервера» — избыточно и долго.

**Вопрос 3. «Зачем нужен DFS Namespace, если шары уже работают?»**

Ответ: DFS-N даёт единый путь (`\\corp.vektor.lab\Shares\Buh`), за которым может стоять любой сервер. Когда FS01 устареет и файлы переедут на новый сервер, пользователи не заметят — меняется только `TargetPath` линка, ярлыки и скрипты остаются. Плюс удобно делать отказоустойчивость: несколько целей у одного линка. DFS-R — это уже репликация содержимого между серверами, отдельная история.

*Что хочет услышать интервьюер:* понимание абстракции пути и того, что DFS-N ≠ DFS-R.

*Красный флаг:* «DFS — это бэкап» или «DFS-R заменяет бэкап».

**Вопрос 4. «Пользователь говорит, что файл "занят" и не сохраняется. Что делать?»**

Ответ: На FS01 смотрю `Get-SmbOpenFile` — кто и с какого клиента держит файл. Если это его же вторая сессия (забыл закрыть на другом ПК) — прошу закрыть. Если другой пользователь — звоню, предупреждаю, потом `Close-SmbOpenFile -Force`. В рабочей среде сначала предупреждение, потом закрытие, иначе потеря несохранённых данных.

*Что хочет услышать интервьюер:* знание `Get-SmbOpenFile`/`Close-SmbOpenFile` и аккуратность.

*Красный флаг:* «Перезагружу сервер» — недопустимо.

**Вопрос 5. «Что такое FSRM и зачем квоты?»**

Ответ: FSRM — диспетчер ресурсов файлового сервера, умеет квоты (мягкие/жёсткие), фильтры файлов (запрет `.exe`, `.mp3`), отчёты. Квоты нужны, чтобы одна папка не съела весь диск: например, жёсткая квота 2 ГБ на `Buh` — при превышении запись блокируется, пользователь получает ошибку. Настраиваю уведомления на 85/95/100%, чтобы админ узнал заранее. NTFS-квоты тоже есть, но FSRM гибче (по папке, по шаблону).

*Что хочет услышать интервьюер:* понимание разницы NTFS-квот и FSRM, и что квоты — про capacity planning.

*Красный флаг:* «Квоты не нужны, диск большой».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com), раздел «Windows Server → Storage → File and Storage Services»: статьи «SMB security enhancements», «DFS Namespaces overview», «File Server Resource Manager overview», «Shadow Copies (VSS)». Поиск: `SMB 3.1.1 encryption Windows Server`, `DFS Namespace standalone root`, `FSRM quota PowerShell`, `vssadmin list shadows`.
- **Microsoft Learn**, «Windows PowerShell → SmbShare module»: `New-SmbShare`, `Get-SmbShareAccess`, `Get-SmbOpenFile`. Поиск: `SmbShare PowerShell cmdlets`.
- **Microsoft Learn**, «Windows PowerShell → FileServerResourceManager module»: `New-FsrmQuota`, `New-FsrmFileScreen`. Поиск: `FileServerResourceManager PowerShell`.
- **Microsoft Learn**, «Windows PowerShell → DFSR module»: `New-DfsnRoot`, `New-DfsnFolder`. Поиск: `DFSN PowerShell cmdlets`.
- **Microsoft Learn**, «icacls command reference». Поиск: `icacls syntax Microsoft`.
- **VMware** (docs.vmware.com), «VMware Workstation User Guide», раздел «Using Snapshots». Поиск: `vmrun snapshot revertToSnapshot Workstation`. [ПРОВЕРИТЬ] точный синтаксис `vmrun snapshot` в твоей версии.
