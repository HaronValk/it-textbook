# PowerShell для администратора: функции, модули, работа с AD, WMI/CIM, удалённое выполнение

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, утро понедельника:

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02.
> **Что написала:** «Не могу войти на общую папку `\\FS01\HR`, пишет "Отказано в доступе". Вчера всё работало. Срочно, у меня отчёт».
> **Срочность:** высокая.

Ты уже знаешь (L2 №24, №28), что смотреть надо членство в группах, права на папке и кэш Kerberos. Но проверять это руками через `dsa.msc` и свойства папки — пять минут кликов на одного пользователя. А если таких заявок пять в день? PowerShell превращает это в одну строку и тридцать секунд. Именно поэтому L2-инженер обязан уметь писать функции, подключать модули, лезть в AD и WMI и выполнять команды на удалённых машинах — без RDP и без «пойди на сервер и посмотри».

После этой главы ты будешь уметь: писать свою функцию с параметрами и понятным выводом, подключать модули (`ActiveDirectory`, `CimCmdlets`), получать данные из AD и WMI/CIM, запускать команды на DC01 и FS01 по WinRM и оформлять это в переиспользуемый скрипт. Всё — на стенде «Вектор», где домен `corp.vektor.lab` уже есть с L1 №42, а DC01 и FS01 работают.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

PowerShell — это не «CMD с другими командами». Это объектный shell: команды (cmdlet'ы) возвращают **объекты** .NET, а не текст. Отсюда всё остальное: `Where-Object`, `Select-Object`, свойства вместо парсинга строк.

Слои, которые надо держать в голове:

```text
+-------------------------------------------------------------+
|  Твой скрипт / консоль PowerShell                           |
+-------------------------------------------------------------+
|  Cmdlet'ы (Get-ADUser, Get-CimInstance, Invoke-Command)     |
+-------------------------------------------------------------+
|  Модули (ActiveDirectory, CimCmdlets, Microsoft.PowerShell. |
|  Management) — наборы cmdlet'ов + функции + типы            |
+-------------------------------------------------------------+
|  Провайдеры и протоколы:                                    |
|   AD      -> LDAP (389/636) к DC01                          |
|   WMI/CIM -> локально RPC/DCOM, удалённо WSMan (5985/5986)  |
|   Remoting-> WinRM поверх HTTP(S) = SOAP, порт 5985/5986    |
+-------------------------------------------------------------+
|  .NET / Win32 API                                           |
+-------------------------------------------------------------+
```

Ключевые понятия:

- **Модуль** — папка с `.psm1` (код) и `.psd1` (манифест). Модуль `ActiveDirectory` ставится как компонент RSAT и работает только с машины, которая видит домен.
- **WMI** (Windows Management Instrumentation) — старый интерфейс к «модели» ОС: диски, службы, процессы, события. **CIM** — его современный стандартизованный вариант. В PowerShell 5.1 и выше используй `Get-CimInstance` вместо `Get-WmiObject` (последний устарел, но ещё работает).
- **WinRM** (Windows Remote Management) — служба на порту 5985 (HTTP) / 5986 (HTTPS), через неё работает `Invoke-Command`, `Enter-PSSession`, `New-PSSession`. На Windows Server 2012+ включена по умолчанию; на клиентах — нет.
- **PowerShell Remoting** — это не RDP и не SSH. Ты отправляешь команду, она выполняется на удалённой машине, обратно летят **сериализованные объекты** (deserialized). Часть свойств и методов при этом теряется — это нормально и важно помнить.

## 3. Аналогия из жизни

PowerShell — это не «командная строка», а **конвейер на заводе**. Cmdlet — станок: берёт деталь (объект), что-то с ней делает, отдаёт дальше. `Where-Object` — контролёр ОТК, отбраковывает. `Select-Object` — упаковщик, оставляет только нужные характеристики. Модуль — это цех: `ActiveDirectory` — цех кадров, `CimCmdlets` — цех железа. `Invoke-Command` — курьер, который везёт задание в другой цех (DC01) и привозит отчёт.

Аналогия ломается на одном: на заводе станки не «возвращают объекты с методами», а PowerShell именно это и делает — и именно из-за этого `Get-ADUser` можно сразу передать в `Disable-ADAccount` без парсинга текста.

## 4. Практика и команды

Все примеры — на DC01 (там домен и модуль AD) или на WIN11-CL01 (клиент домена). Запускай PowerShell **от имени администратора** там, где нужно.

**1. Посмотреть, какие модули есть и что внутри.**

```powershell
Get-Module -ListAvailable | Select-Object Name, Version | Sort-Object Name
Get-Command -Module ActiveDirectory | Measure-Object
```

`-ListAvailable` — показать всё, что установлено, а не только загруженное. `Get-Command -Module` — какие cmdlet'ы даёт модуль. На DC01 модуль `ActiveDirectory` есть по факту роли AD DS; на клиенте — только если поставил RSAT [ПРОВЕРИТЬ, что RSAT стоит на WIN11-CL01 — по хронологии это не гарантировано].

**2. Импортировать модуль и посмотреть команды.**

```powershell
Import-Module ActiveDirectory
Get-Command -Module ActiveDirectory -Name Get-AD*
```

`Import-Module` подгружает модуль в сессию. `Get-AD*` — маска. Вывод примерно: `Get-ADUser`, `Get-ADGroup`, `Get-ADComputer`, `Get-ADDomain` и т.д.

**3. Получить пользователя и его свойства.**

```powershell
Get-ADUser -Identity ivanov -Properties MemberOf, LastLogonDate, Enabled |
    Select-Object Name, SamAccountName, Enabled, LastLogonDate, @{n='Groups';e={$_.MemberOf -join '; '}}
```

`-Properties` — по умолчанию `Get-ADUser` отдаёт только базовый набор; `MemberOf` и `LastLogonDate` надо запросить явно. `@{n=...;e=...}` — вычисляемое свойство (хеш-таблица). Смотри: `Enabled` (не заблокирован ли), `LastLogonDate` (когда реально заходил — реплицируется с задержкой, на DC02 может отличаться), `Groups`.

**4. Найти всех пользователей в OU и отфильтровать.**

```powershell
Get-ADUser -Filter * -SearchBase "OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab" |
    Where-Object Enabled -eq $true |
    Select-Object Name, SamAccountName
```

`-Filter *` — все объекты; `-SearchBase` — ограничить OU. `Where-Object Enabled -eq $true` — синтаксис без фигурных скобок работает в PS 3.0+. Смотри: если пусто — либо OU неверный, либо пользователи не там.

**5. WMI/CIM: диски и службы на локальной машине.**

```powershell
Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" |
    Select-Object DeviceID, @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,1)}}, @{n='SizeGB';e={[math]::Round($_.Size/1GB,1)}}
Get-CimInstance -ClassName Win32_Service -Filter "Name='DNS'" | Select-Object Name, State, StartMode
```

`DriveType=3` — локальные диски (2 — съёмные, 4 — сетевые). `Win32_Service` — службы. Смотри: `FreeGB` меньше 10 — тревога, `State` не `Running` — служба упала.

**6. WMI-события: журнал System за последний час.**

```powershell
Get-CimInstance -ClassName Win32_NTLogEvent -Filter "Logfile='System' AND TimeWritten > '$((Get-Date).AddHours(-1).ToString('yyyyMMddHHmmss.000000+000'))'" |
    Select-Object TimeWritten, EventCode, SourceName, Message -First 20
```

Формат даты в WMI-фильтре — `yyyyMMddHHmmss.000000+000` (UTC). Это неудобно; на практике чаще берут `Get-WinEvent` (L2 №10). Но знать WMI-синтаксис надо — он встречается в чужом коде.

**7. Удалённое выполнение: включить WinRM и проверить.**

```powershell
# на DC01 и FS01 (один раз)
Enable-PSRemoting -Force
# с WIN11-CL01
Test-WSMan -ComputerName DC01
```

`Enable-PSRemoting` включает службу WinRM, настраивает listener и правило брандмауэра. `Test-WSMan` возвращает версию протокола — если ответил, канал есть. На клиенте WIN11-CL01 WinRM по умолчанию выключен; для исходящих подключений он не нужен.

**8. Выполнить команду на удалённой машине.**

```powershell
Invoke-Command -ComputerName DC01 -ScriptBlock {
    Get-Service -Name NTDS | Select-Object Name, Status, StartType
}
```

`-ScriptBlock { }` — код, который выполнится **на DC01**. `$env:COMPUTERNAME` внутри блока вернёт `DC01`, а не твою машину. Смотри: `Status` службы `NTDS` (Active Directory Domain Services) — `Running`.

**9. Несколько машин сразу и передача переменных.**

```powershell
$servers = 'DC01','FS01'
Invoke-Command -ComputerName $servers -ScriptBlock {
    param($tag)
    [pscustomobject]@{
        Computer = $env:COMPUTERNAME
        Tag      = $tag
        Uptime   = (Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    }
} -ArgumentList 'audit-2026'
```

`-ArgumentList` передаёт параметры в `param()` блока. `$env:COMPUTERNAME` внутри блока — имя удалённой машины. `[pscustomobject]@{}` — собрать свой объект. Смотри: `Uptime` в днях; если FS01 недоступен — увидишь ошибку `Connecting to remote server FS01 failed`.

**10. Своя функция с параметрами и понятным выводом.**

```powershell
function Get-VektorUserReport {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SamAccountName,
        [string]$Server = 'DC01'
    )
    $u = Get-ADUser -Identity $SamAccountName -Server $Server `
        -Properties MemberOf, LastLogonDate, Enabled, LockedOut
    [pscustomobject]@{
        User         = $u.SamAccountName
        Enabled      = $u.Enabled
        LockedOut    = $u.LockedOut
        LastLogon    = $u.LastLogonDate
        Groups       = ($u.MemberOf | ForEach-Object { ($_ -split ',')[0] -replace '^CN=','' }) -join '; '
    }
}
Get-VektorUserReport -SamAccountName petrova
```

`[CmdletBinding()]` включает «продвинутые» возможности (общие параметры `-Verbose`, `-ErrorAction`). `[Parameter(Mandatory)]` — обязательный параметр, PowerShell спросит интерактивно. `-Server DC01` — явно указать контроллер (важно, когда DC01 и DC02 могут отдавать разные данные из-за репликации). `-split ','` и `-replace` — вытащить CN из DN. Смотри: `LockedOut` — `True` значит учётка заблокирована (это твоя заявка из раздела 1).

**11. Сохранить функцию в модуль и переиспользовать.**

```powershell
# на DC01
$dir = 'C:\Program Files\WindowsPowerShell\Modules\VektorTools'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
# вставить код функции выше в $dir\VektorTools.psm1
Import-Module VektorTools -Force
Get-Command -Module VektorTools
```

`-Force` — перезагрузить модуль, если уже был загружен. Смотри: `Get-Command` должен показать `Get-VektorUserReport`. Это уже настоящий модуль, а не «скрипт в блокноте».

**12. Удалённая сессия и передача объектов.**

```powershell
$s = New-PSSession -ComputerName FS01
Invoke-Command -Session $s -ScriptBlock { Get-Service Spooler | Select Name, Status }
Remove-PSSession $s
```

`New-PSSession` — открыть сессию (переиспользуется, быстрее чем каждый раз `-ComputerName`). `Remove-PSSession` — закрыть. Смотри: `Spooler` на FS01 — `Running` (печать настроена в L1 №47).

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- DC01 (10.10.10.10) — Windows Server 2022, роль AD DS, домен `corp.vektor.lab`, DNS-зона AD-интегрированная. Учётки `ivanov`, `petrova`, `sidorov`, `adm.student` в OU `Company`. Группы `GG-Buh`, `GG-HR`, `GG-Sklad`, `GG-IT`.
- FS01 (10.10.10.20) — Windows Server 2022, в домене, общие папки `\\FS01\Obshchee`, `\\FS01\Buh`, `\\FS01\HR`.
- WIN11-CL01 (DHCP, в домене) — рабочее место ivanov, вход доменной учёткой.
- Все три машины пингуются, брандмауэр включён, ICMP разрешён.
- На DC01 и FS01 ты — `adm.student` (доменный админ).
- На WIN11-CL01 — доменная учётка `ivanov`; для лабораторной переключись на `VEKTOR\adm.student` (или запусти PowerShell от админа домена).

### Снапшот

В VMware Workstation на **DC01, FS01, WIN11-CL01** сделай снапшот с именем `before-l2-081`. Через `vmrun -T ws`:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-081
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-081
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-081
```

[ПРОВЕРИТЬ синтаксис `vmrun` для зашифрованной ВМ в твоей версии VMware Workstation.]

### Шаги

1. **На DC01** открой PowerShell от админа. Проверь модуль AD:

    ```powershell
    Get-Module -ListAvailable ActiveDirectory
    ```

    Ожидаемо: строка с `ActiveDirectory` и версией (примерно `1.0.1.0`).

2. **На DC01** выведи всех пользователей из OU «Бухгалтерия»:

    ```powershell
    Get-ADUser -Filter * -SearchBase "OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab" |
        Select-Object Name, SamAccountName, Enabled
    ```

    Ожидаемо: `ivanov` (Иван Иванов), `Enabled = True`. Если пусто — проверь DN OU через `Get-ADOrganizationalUnit -Filter *`.

3. **На DC01** проверь членство `petrova` в группах:

    ```powershell
    Get-ADUser petrova -Properties MemberOf | Select-Object -ExpandProperty MemberOf
    ```

    Ожидаемо: среди DN будет `CN=GG-HR,OU=Company,DC=corp,DC=vektor,DC=lab`. Если `GG-HR` нет — это и есть причина заявки из раздела 1.

4. **На DC01** включи WinRM и проверь listener:

    ```powershell
    Enable-PSRemoting -Force
    Get-NetTCPConnection -LocalPort 5985 -State Listen
    ```

    Ожидаемо: `Enable-PSRemoting` отработает без ошибок; `Get-NetTCPConnection` покажет `LocalAddress 0.0.0.0`, `LocalPort 5985`, `State Listen`.

5. **На FS01** сделай то же самое (WinRM):

    ```powershell
    Enable-PSRemoting -Force
    ```

    Ожидаемо: без ошибок. Если ругается на сетевой профиль — проверь, что сеть в VMware стоит как `Private` (`Get-NetConnectionProfile`).

6. **На WIN11-CL01** (под `adm.student`) проверь доступность WinRM на DC01 и FS01:

    ```powershell
    Test-WSMan -ComputerName DC01
    Test-WSMan -ComputerName FS01
    ```

    Ожидаемо: оба вернут `wsmid`, `ProtocolVersion`, `ProductVersion`. Если ошибка — проверь DNS (`Resolve-DnsName DC01.corp.vektor.lab`) и брандмауэр на серверах.

7. **На WIN11-CL01** выполни команду на DC01:

    ```powershell
    Invoke-Command -ComputerName DC01 -ScriptBlock {
        [pscustomobject]@{
            Host   = $env:COMPUTERNAME
            NTDS   = (Get-Service NTDS).Status
            Domain = (Get-ADDomain).DNSRoot
        }
    }
    ```

    Ожидаемо: `Host = DC01`, `NTDS = Running`, `Domain = corp.vektor.lab`. Если `Get-ADDomain` не распознан — на DC01 модуль AD есть по факту роли, но проверь `Import-Module ActiveDirectory` внутри блока.

8. **На WIN11-CL01** проверь диск и службу на FS01 через CIM:

    ```powershell
    Invoke-Command -ComputerName FS01 -ScriptBlock {
        Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" |
            Select-Object DeviceID, @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,1)}}
        Get-CimInstance Win32_Service -Filter "Name='Spooler'" | Select-Object Name, State
    }
    ```

    Ожидаемо: `C:` с каким-то `FreeGB` (примерно 20–40 ГБ, зависит от твоего стенда), `Spooler` в состоянии `Running`.

9. **На DC01** создай модуль `VektorTools` с функцией из раздела 4 (пункт 10):

    ```powershell
    $dir = 'C:\Program Files\WindowsPowerShell\Modules\VektorTools'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    # скопируй код функции Get-VektorUserReport в $dir\VektorTools.psm1
    Import-Module VektorTools -Force
    Get-VektorUserReport -SamAccountName ivanov
    ```

    Ожидаемо: объект с полями `User = ivanov`, `Enabled = True`, `LockedOut = False`, `Groups` содержит `GG-Buh`.

10. **На WIN11-CL01** проверь, что функция работает и через удалённую сессию:

    ```powershell
    Invoke-Command -ComputerName DC01 -ScriptBlock {
        Import-Module VektorTools
        Get-VektorUserReport -SamAccountName petrova
    }
    ```

    Ожидаемо: объект с `User = petrova`, `Groups` содержит `GG-HR`. Обрати внимание: объект вернулся **deserialized** — свойства читаются, но методов у него уже нет.

11. **На DC01** запиши в `stand-log.md` (на хосте, `C:\Lab\vektor\stand-log.md`):

    ```text
    L2-081: на DC01 и FS01 включён WinRM (Enable-PSRemoting).
    На DC01 создан модуль VektorTools (C:\Program Files\WindowsPowerShell\Modules\VektorTools).
    Функция Get-VektorUserReport проверена на ivanov и petrova.
    ```

### Проверка

- [ ] `Get-Module -ListAvailable ActiveDirectory` на DC01 возвращает модуль.
- [ ] `Get-ADUser` в OU «Бухгалтерия» возвращает `ivanov`.
- [ ] `petrova` состоит в `GG-HR`.
- [ ] `Get-NetTCPConnection -LocalPort 5985 -State Listen` на DC01 и FS01 показывает listener.
- [ ] `Test-WSMan` с WIN11-CL01 к DC01 и FS01 успешен.
- [ ] `Invoke-Command` к DC01 возвращает `NTDS = Running`.
- [ ] `Invoke-Command` к FS01 возвращает `Spooler = Running`.
- [ ] Модуль `VektorTools` импортируется, функция `Get-VektorUserReport` работает локально и удалённо.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02.
> **Что написала:** «Опять не пускает на `\\FS01\HR`, "Отказано в доступе". Вчера работало, я ничего не меняла».
> **Срочность:** высокая.

**Как воспроизвести поломку** (на DC01, под `adm.student`):

```powershell
Remove-ADGroupMember -Identity GG-HR -Members petrova -Confirm:$false
```

Теперь `petrova` не входит в `GG-HR`, а папка `\\FS01\HR` выдана именно этой группе (L1 №46). Симптом совпадает с заявкой.

**Диагностика по шагам:**

1. С WIN11-CL01 (под `adm.student`) проверь членство:

    ```powershell
    Invoke-Command -ComputerName DC01 -ScriptBlock {
        Get-ADUser petrova -Properties MemberOf | Select-Object -ExpandProperty MemberOf
    }
    ```

    Ожидаемо: `GG-HR` в списке **нет**. Причина найдена.

2. Проверь, что дело не в блокировке учётки:

    ```powershell
    Invoke-Command -ComputerName DC01 -ScriptBlock {
        Get-ADUser petrova -Properties LockedOut, Enabled | Select-Object LockedOut, Enabled
    }
    ```

    Ожидаемо: `LockedOut = False`, `Enabled = True`. Значит, дело не в блокировке.

3. Проверь права на папке (на FS01):

    ```powershell
    Invoke-Command -ComputerName FS01 -ScriptBlock {
        Get-Acl 'C:\Shares\HR' | Select-Object -ExpandProperty Access |
            Where-Object IdentityReference -like '*GG-HR*'
    }
    ```

    Ожидаемо: запись с `IdentityReference = VEKTOR\GG-HR`, `FileSystemRights = Read` (или `Modify` — как настраивал в L1 №46). Права на месте, проблема в членстве. [ПРОВЕРИТЬ путь `C:\Shares\HR` — в L1 №46 ты мог выбрать другой; подставь свой.]

4. Верни пользователя в группу:

    ```powershell
    Add-ADGroupMember -Identity GG-HR -Members petrova
    ```

5. Попроси Петрову **выйти и войти** (или `klist purge` на её машине) — кэш Kerberos обновится, и папка откроется.

**Ответ пользователю:**

> Мария, доступ восстановлен. Вас случайно убрали из группы `GG-HR`, которая даёт права на папку `\\FS01\HR`. Вернул. Пожалуйста, выйдите и войдите в систему заново — после этого папка откроется. Если снова повторится — напишите, разберёмся, почему.

**Закрытие заявки:** категория «Доступ к файловым ресурсам», решение «восстановлено членство в GG-HR», корневая причина «учётка удалена из группы (проверить, кто и когда — событие 4728/4732 в журнале Security на DC01)».

### Что изменилось на стенде

- DC01: включён WinRM (`Enable-PSRemoting`), слушает 5985.
- FS01: включён WinRM (`Enable-PSRemoting`), слушает 5985.
- DC01: создан модуль `VektorTools` в `C:\Program Files\WindowsPowerShell\Modules\VektorTools` с функцией `Get-VektorUserReport`.
- В ходе «Сломай и почини»: `petrova` временно удалена из `GG-HR` и возвращена обратно (итоговое состояние — как было).
- Новых ВМ, ролей, адресов и учёток нет.

### Откат

В VMware Workstation: правый клик по ВМ → **Snapshots** → выбрать `before-l2-081` → **Go to**. Либо через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-081
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-081
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-081
```

[ПРОВЕРИТЬ синтаксис `revertToSnapshot` для зашифрованной ВМ.] После отката WinRM выключен, модуль `VektorTools` отсутствует — стенд как до урока.

## 6. Ошибки новичков и безопасность

1. **`Get-WmiObject` вместо `Get-CimInstance`.** Работает, но устарел, медленнее, не поддерживает сессии и `-ComputerName` через WinRM так же гибко. → Используй `Get-CimInstance` и `*-CimSession`.

2. **`Invoke-Command` без `-ComputerName`.** Выполнится локально, а ты думаешь, что на сервере. → Всегда проверяй `$env:COMPUTERNAME` внутри блока или добавляй его в вывод.

3. **Забыть `-Properties` в `Get-ADUser`.** `MemberOf`, `LastLogonDate`, `LockedOut` не придут — и ты сделаешь неверный вывод «пользователь не в группе». → Явно перечисляй нужные свойства.

4. **Смотреть `LastLogonDate` только на одном DC.** Свойство реплицируется с задержкой; на DC02 может быть старее. → Для точного времени — `LastLogon` на каждом DC или `Get-ADUserResultantPasswordPolicy` для политик.

5. **Путать `-Filter` и `-LDAPFilter`.** `-Filter` — PowerShell-подобный синтаксис, `-LDAPFilter` — сырой LDAP. Смешивать нельзя. → Для простого — `-Filter`, для сложного — `-LDAPFilter`.

6. **Использовать `Invoke-Expression` для «динамических» команд.** Открывает дыру инъекции. → Строй объекты и передавай параметры, а не строки.

7. **Хранить пароли в скрипте.** `ConvertTo-SecureString -AsPlainText -Force` в файле — это пароль в открытом виде. → На стенде допустимо, в бою — `Get-Credential`, managed service account, хранилище секретов (тема L2 №76).

8. **Забыть `Remove-PSSession`.** Сессии висят, занимают ресурсы, через час — «cannot create session». → Закрывай в `finally` или используй `-Session` с явным `Remove-PSSession`.

### Безопасность

- **`Enable-PSRemoting -Force` на всех машинах «чтобы работало»** — в бою так нельзя: WinRM по HTTP (5985) передаёт данные в открытом виде, включая учётные данные в некоторых сценариях. В рабочей среде — только HTTPS (5986) с сертификатом, ограничение по IP через брандмауэр, отдельная OU для машин с WinRM.
- **`Invoke-Command` под доменным админом на клиентских машинах** — нарушает модель тиринга (L2 №25). Для клиентов — отдельная учётка с ограниченными правами.
- **Модуль в `C:\Program Files\WindowsPowerShell\Modules`** — правильное место (только админ может писать). Не клади свои модули в `C:\Users\...\Documents\WindowsPowerShell\Modules`, если модуль должен работать под другими учётками.
- **`Set-ADUser -Enabled $false` без `-Confirm`** — выключит учётку без вопросов. В скриптах — всегда `-WhatIf` на первом прогоне, потом `-Confirm:$false` осознанно.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем `Get-CimInstance` отличается от `Get-WmiObject` и что использовать?»**

Ответ: «`Get-WmiObject` — старый cmdlet, работает через DCOM, устарел начиная с PowerShell 3.0. `Get-CimInstance` — современный, работает через WSMan (WinRM), поддерживает CIM-сессии, лучше дружит с удалёнными машинами и кроссплатформенностью. На стенде я использую `Get-CimInstance` для дисков, служб и событий; `Get-WmiObject` встречаю только в старом коде».

Что хочет услышать интервьюер: понимание, что WMI и CIM — не одно и то же, и что ты не пишешь новый код на устаревшем API.

Красный флаг: «Да это одно и то же, разницы нет».

**Вопрос 2. «Как выполнить команду на удалённом сервере без RDP?»**

Ответ: «Через PowerShell Remoting: на сервере `Enable-PSRemoting`, на клиенте `Test-WSMan` для проверки, затем `Invoke-Command -ComputerName DC01 -ScriptBlock { ... }` или `New-PSSession` + `Invoke-Command -Session`. Работает по WinRM, порт 5985 (HTTP) или 5986 (HTTPS). На стенде я так проверял службу NTDS на DC01 и Spooler на FS01 с клиента WIN11-CL01».

Что хочет услышать: знание WinRM, портов, разницы между `-ComputerName` и `-Session`.

Красный флаг: «Через psexec» или «Через RDP и руками».

**Вопрос 3. «Как получить всех пользователей из конкретного OU и отфильтровать по членству в группе?»**

Ответ: «`Get-ADUser -Filter * -SearchBase "OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab" -Properties MemberOf | Where-Object { $_.MemberOf -match 'GG-Buh' }`. `-SearchBase` ограничивает OU, `-Properties MemberOf` подтягивает членство, `Where-Object` фильтрует. Если нужно быстро на большом домене — лучше `-LDAPFilter "(memberOf=CN=GG-Buh,...)"`, потому что фильтрация на стороне DC быстрее, чем тянуть всё и фильтровать в PowerShell».

Что хочет услышать: понимание `-SearchBase`, `-Properties` и того, что фильтровать лучше на DC.

Красный флаг: «`Get-ADUser -Filter *` и потом глазами в Excel».

**Вопрос 4. «Что такое deserialized объект и почему это важно при удалённом выполнении?»**

Ответ: «Когда `Invoke-Command` возвращает объект с удалённой машины, он сериализуется в XML и на клиенте восстанавливается как `Deserialized.*`. Свойства читаются, но методы и часть типов теряются. Поэтому, например, `Get-ADUser` через `Invoke-Command` вернёт объект, у которого нельзя вызвать метод, но можно прочитать свойства. Если нужны методы — работай внутри `-ScriptBlock` на удалённой машине и возвращай уже готовый результат».

Что хочет услышать: понимание границы «где выполняется код» и «где живёт объект».

Красный флаг: «Не знаю, всегда работает».

**Вопрос 5. «Как ты организуешь свои функции, чтобы не копировать их из скрипта в скрипт?»**

Ответ: «Собираю в модуль: папка `VektorTools` в `C:\Program Files\WindowsPowerShell\Modules`, файл `.psm1` с функциями, манифест `.psd1` с версией и экспортом. `Import-Module VektorTools` — и функции доступны во всех сессиях. На стенде у меня так `Get-VektorUserReport`. В будущем — версионирование в Git (L2 №85) и раскатка через Ansible (L2 №86)».

Что хочет услышать: понимание модуля как единицы переиспользования, а не «скрипт в блокноте».

Красный флаг: «Копирую функцию в каждый скрипт, так проще».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com), раздел **PowerShell** → **PowerShell 5.1 / 7 documentation** → **Reference**. Поиск: `about_Functions_Advanced`, `Import-Module`, `Get-CimInstance`.
- **Microsoft Learn**, раздел **Active Directory Domain Services** → **ActiveDirectory module cmdlets**. Поиск: `Get-ADUser`, `Search-ADAccount`, `ActiveDirectory module reference`.
- **Microsoft Learn**, раздел **Windows Remote Management (WinRM)** → **PowerShell Remoting**. Поиск: `about_Remote`, `Enable-PSRemoting`, `Invoke-Command`.
- **Microsoft Learn**, раздел **CIM and WMI**. Поиск: `Get-CimInstance`, `Win32_LogicalDisk`, `Win32_Service`.
- **VMware** (docs.vmware.com), раздел **VMware Workstation** → **Using vmrun**. Поиск: `vmrun snapshot revertToSnapshot Workstation`. [ПРОВЕРИТЬ синтаксис для зашифрованных ВМ в твоей версии.]
