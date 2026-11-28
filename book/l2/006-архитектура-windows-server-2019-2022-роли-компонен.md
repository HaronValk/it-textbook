# Архитектура Windows Server 2019/2022: роли, компоненты, Server Core и GUI

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, вторник, 10:40.

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02.
> **Что написала:** «Не открывается сетевая папка на FS01, пишет "Не удается получить доступ к \\FS01\HR". У Иванова с WIN11-CL01 та же история. Началось после обеда. У нас отчёт по зарплате, очень срочно».
> **Срочность:** Высокая.

Ты идёшь на FS01 (10.10.10.20, Windows Server 2022, файлы и печать, в домене `corp.vektor.lab`), открываешь RDP, а там — рабочий стол без привычных иконок, только чёрное окно `cmd` и `sconfig`. Или наоборот: сервер с полным GUI, но в диспетчере задач видно, что половина памяти съедена «Проводником» и «Центром обновления», а служба `LanmanServer` не запущена. Чтобы понять, где искать причину, надо знать, из чего вообще состоит Windows Server: какие роли и компоненты на нём стоят, чем Server Core отличается от Desktop Experience, где живут службы и как их смотреть, когда GUI нет.

Эта тема встречается постоянно. На собеседовании L2 спрашивают: «Чем Core отличается от GUI?», «Где хранятся роли?», «Как поставить роль без интернета?», «Почему на Core нельзя запустить некоторые программы?». В работе ты каждый день будешь выбирать: ставить сервер с GUI или без, искать службу через `services.msc` или через `Get-Service`, смотреть событие в «Просмотре событий» или через `wevtutil`. После этой главы ты будешь понимать архитектуру Windows Server на уровне «что где лежит и как это потрогать руками», уметь ставить и удалять роли, переключаться между Core и GUI и диагностировать сервер, на котором нет привычного интерфейса.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Windows Server — это не «одна большая программа», а слоёный пирог. Снизу вверх:

```text
+-------------------------------------------------------------+
| Прикладное ПО: 1С, антивирус, агент Zabbix, браузер         |
+-------------------------------------------------------------+
| Роли и компоненты (Roles and Features):                     |
|   AD DS, DNS, DHCP, File Server, Print Server, Hyper-V ...  |
+-------------------------------------------------------------+
| Службы (Services): LanmanServer, DnsCache, W32Time ...      |
+-------------------------------------------------------------+
| Ядро, драйверы, подсистемы (NT kernel, HAL, Win32, .NET)    |
+-------------------------------------------------------------+
| Оборудование / виртуальное железо (VMware)                  |
+-------------------------------------------------------------+
```

**Роль (Role)** — это крупный набор функций, который превращает сервер в что-то конкретное: контроллер домена, файловый сервер, DNS-сервер. Роль ставится через `Install-WindowsFeature` (PowerShell) или «Диспетчер сервера → Добавить роли и компоненты». **Компонент (Feature)** — более мелкая штука: клиент Telnet, PowerShell, .NET Framework, SNMP. Компонент может быть нужен роли, а может ставиться сам по себе.

**Служба (Service)** — процесс, который Windows запускает автоматически или по требованию. У каждой службы есть имя (например, `LanmanServer`), отображаемое имя («Сервер») и состояние (Running/Stopped). Роль почти всегда тянет за собой несколько служб: поставил File Server — получил `LanmanServer` (SMB-сервер) и `LanmanWorkstation` (SMB-клиент).

**Server Core vs Desktop Experience.** Это два варианта установки одной и той же ОС. Ядро, драйверы, службы — одинаковые. Разница в том, что в Core нет оболочки `explorer.exe`, нет «Пуска», нет `mmc`-оснасток в привычном виде, нет Internet Explorer/Edge, нет части .NET-компонентов для GUI. Зато Core меньше ест RAM и диск, реже требует перезагрузок и имеет меньшую поверхность атаки. На стенде у нас все Windows Server — с Desktop Experience (так ставились в L1), но знать Core надо: в продакшене его любят именно за стабильность.

**Где что лежит на диске.** Роли и компоненты физически — это файлы в `C:\Windows\System32`, `C:\Windows\SysWOW64`, `C:\Windows\Microsoft.NET`, `C:\Windows\servicing`. Метаданные о том, что установлено, — в компонентном хранилище (Component Store, `C:\Windows\WinSxS`) и в реестре `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing`. Поэтому «удалить роль вручную, потерев папку» — верный способ убить сервер.

**Установка ролей без интернета.** Раньше (2008 R2) был `ocsetup`, теперь — `Install-WindowsFeature` и `Add-WindowsFeature` (алиас). Если сервер в закрытом контуре, роль ставится с указанием источника: `-Source D:\sources\sxs` (папка `sources\sxs` с установочного ISO). Это стандартный приём в изолированных сетях — и в «Векторе» тоже пригодится.

**Удалённое управление.** Даже если сервер Core, им можно управлять: по RDP (консоль `sconfig`), по WinRM/PowerShell Remoting, через `mmc`-оснастки с другого ПК (например, «Управление компьютером» → «Подключиться к другому компьютеру»). Порты: RDP — 3389/tcp, WinRM — 5985/tcp (HTTP) и 5986/tcp (HTTPS), SMB — 445/tcp.

## 3. Аналогия из жизни

Представь, что Windows Server — это автомобиль. **Ядро и драйверы** — двигатель и ходовая: без них никуда. **Роли** — это то, для чего машина предназначена: скорая помощь, пожарная, грузовик. Одна и та же база (шасси), но надстройки разные. **Компоненты** — опции: кондиционер, фаркоп, дополнительная антенна. **Службы** — это экипаж: водитель, врач, диспетчер; если врач не вышел на смену, скорая стоит, хотя двигатель работает. **Server Core** — это гоночная версия: всё лишнее снято ради скорости и надёжности, но пассажиру с чемоданом туда не сесть. **Desktop Experience** — это семейный минивэн: тяжелее, зато удобнее для пассажиров.

Аналогия ломается на одном: в машине можно выкинуть пассажирское сиденье и поставить обратно за пять минут, а переключение Core ↔ GUI в Windows Server — это отдельная операция с перезагрузкой и не всегда безболезненная (об этом в разделе 6).

## 4. Практика и команды

Все команды ниже — на существующих ВМ стенда: DC01 (10.10.10.10, Windows Server 2022, контроллер домена `corp.vektor.lab`), FS01 (10.10.10.20, Windows Server 2022, файлы и печать). Запускай PowerShell от имени администратора (`adm.student` — он же доменный админ).

**1. Посмотреть, какие роли и компоненты установлены.**

```powershell
Get-WindowsFeature | Where-Object Installed | Select-Object Name, DisplayName
```

`Get-WindowsFeature` (алиас `Get-WindowsOptionalFeature` для клиентских ОС, но на сервере — именно `Get-WindowsFeature`) возвращает все роли и компоненты с флагом `Installed`. Вывод примерный:

```text
Name                          DisplayName
----                          -----------
AD-Domain-Services            Active Directory Domain Services
DNS                           DNS Server
FileAndStorage-Services       File and Storage Services
...
```

Смотреть: на DC01 должны быть `AD-Domain-Services` и `DNS`; на FS01 — `FileAndStorage-Services` и `Print-Server`.

**2. Установить роль (пример — DNS на FS01, только для демонстрации, потом удалим).**

```powershell
Install-WindowsFeature -Name DNS -IncludeManagementTools
```

`-Name` — имя роли (можно несколько через запятую), `-IncludeManagementTools` — доставить оснастки и модули PowerShell для управления. Без этого флага роль работает, но управлять ей из GUI/PowerShell неудобно. Вывод: `Success Restart Needed Exit Code Feature Result`.

**3. Установить роль с локального источника (закрытый контур).**

```powershell
Install-WindowsFeature -Name Web-Server -Source D:\sources\sxs
```

`-Source` указывает папку `sources\sxs` с установочного ISO Windows Server. Нужно, когда сервер не имеет доступа к Windows Update или WSUS. На стенде это пригодится, если отключишь интернет у ВМ.

**4. Удалить роль.**

```powershell
Uninstall-WindowsFeature -Name DNS -Restart:$false
```

`-Restart:$false` — не перезагружать автоматически. Если роль требует перезагрузки, команда вернёт `Restart Needed: Yes`, и перезагрузку делаешь сам в удобное окно.

**5. Посмотреть службы и их состояние.**

```powershell
Get-Service | Where-Object Status -eq 'Running' | Sort-Object DisplayName | Select-Object -First 20
```

`Get-Service` — аналог `services.msc`. Фильтр по `Status`, сортировка по `DisplayName`. Вывод примерный: список из 20 служб, отсортированных по алфавиту отображаемых имён. Смотреть: `LanmanServer` (Сервер), `Dnscache` (DNS-клиент), `W32Time` (время) должны быть `Running`.

**6. Запустить/остановить службу.**

```powershell
Stop-Service -Name LanmanServer
Start-Service -Name LanmanServer
Get-Service -Name LanmanServer | Select-Object Name, Status, StartType
```

`Stop-Service`/`Start-Service` — управление состоянием. `StartType` показывает, запускается ли служба автоматически (`Automatic`), вручную (`Manual`) или отключена (`Disabled`). На FS01 `LanmanServer` должен быть `Automatic` и `Running` — иначе SMB-шары не работают.

**7. Через GUI: «Диспетчер сервера» → «Управление» → «Добавить роли и компоненты».**

Путь: `Server Manager` → меню `Manage` → `Add Roles and Features` → мастер из 4–5 шагов (Before you begin → Installation type → Server selection → Server roles → Features → Confirmation). На шаге `Server roles` отмечаешь галочкой роль, мастер сам подтягивает зависимости. Это тот же `Install-WindowsFeature`, только с чекбоксами.

**8. Посмотреть установленные обновления и версию ОС.**

```powershell
Get-ComputerInfo | Select-Object WindowsProductName, WindowsVersion, OsBuildNumber, OsArchitecture
```

`Get-ComputerInfo` — сводка о системе. Вывод примерный: `WindowsProductName: Windows Server 2022 Standard`, `OsBuildNumber: 20348`, `OsArchitecture: 64-bit`. Полезно, когда в заявке «сервер тормозит» — сразу видно, что за сборка.

**9. Проверить, Core это или GUI.**

```powershell
(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').InstallationType
```

Значение `Server` — это Core, `Server Core` — тоже Core (в разных версиях формулировка отличается), `Server` с установленным `Server-Gui-Shell` — Desktop Experience. Более надёжно:

```powershell
Get-WindowsFeature -Name Server-Gui-Shell, Server-Gui-Mgmt
```

Если `Server-Gui-Shell` установлен — это GUI. Если нет — Core. `[ПРОВЕРИТЬ]` точное поведение на твоей сборке 2022.

**10. Список событий через `wevtutil` (пригодится на Core, где нет «Просмотра событий»).**

```cmd
wevtutil el
wevtutil qe System /c:5 /rd:true /f:text
```

`el` — список журналов, `qe System` — прочитать журнал System, `/c:5` — последние 5 событий, `/rd:true` — в обратном порядке (свежие сверху), `/f:text` — текстовый формат. Вывод примерный: пять последних записей журнала System с датой, источником и текстом.

**11. Удалённое управление через WinRM.**

```powershell
Test-WSMan -ComputerName FS01
Enter-PSSession -ComputerName FS01 -Credential VEKTOR\adm.student
```

`Test-WSMan` проверяет, отвечает ли WinRM на 5985/tcp. `Enter-PSSession` открывает интерактивную сессию PowerShell на удалённом сервере. На стенде WinRM включён по умолчанию на серверах с 2012 R2. Если не отвечает — смотри службу `WinRM` и правило брандмауэра «Windows Remote Management (HTTP-In)».

**12. `sconfig` — текстовое меню настройки (особенно на Core).**

```cmd
sconfig
```

Запускается из `cmd` на сервере. Меню: 1 — домен/рабочая группа, 2 — имя компьютера, 4 — настройка удалённого управления, 5 — обновления, 6 — скачать и установить обновления, 7 — RDP, 8 — сеть, 9 — дата/время, 10 — выход. На Core это основной способ первичной настройки без GUI.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком по хронологии: DC01 (10.10.10.10, Windows Server 2022, домен `corp.vektor.lab`, роли AD DS и DNS), FS01 (10.10.10.20, Windows Server 2022, в домене, файлы и печать), WIN11-CL01 (10.10.10.51, домен), WIN10-CL02 (10.10.10.52, домен).
- Учётки: `adm.student` (доменный админ), `ivanov`, `petrova` — доменные.
- Все ВМ включены, сеть VMnet8 (10.10.10.0/24) работает, ping между DC01 и FS01 проходит.
- На хосте открыт `C:\Lab\vektor\stand-log.md` для записи изменений.

### Снапшот

В VMware Workstation на каждой затрагиваемой ВМ (DC01, FS01) сделай снапшот с именем `before-l2-006`. Через GUI: правый клик по ВМ → `Snapshot` → `Take Snapshot`. Через `vmrun`:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-006
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-006
```

Путь к `.vmx` уточни в своей папке ВМ — имя файла может отличаться `[ПРОВЕРИТЬ]`.

### Шаги

1. **На DC01** открой PowerShell от админа. Посмотри установленные роли:

    ```powershell
    Get-WindowsFeature | Where-Object Installed | Select-Object Name, DisplayName
    ```

    Ожидаемо: в списке `AD-Domain-Services`, `DNS`, `FileAndStorage-Services`, `GPMC` (если ставился в L1 №45). Запиши список в `stand-log.md`.

2. **На DC01** проверь тип установки:

    ```powershell
    Get-WindowsFeature -Name Server-Gui-Shell, Server-Gui-Mgmt
    ```

    Ожидаемо: оба `Installed` — это Desktop Experience. Запомни: на стенде все серверы с GUI.

3. **На FS01** открой PowerShell от админа. Посмотри службы, связанные с файловым сервером:

    ```powershell
    Get-Service -Name LanmanServer, LanmanWorkstation, Spooler | Select-Object Name, DisplayName, Status, StartType
    ```

    Ожидаемо: все три `Running`, `LanmanServer` и `Spooler` — `Automatic`, `LanmanWorkstation` — `Automatic`.

4. **На FS01** установи роль DNS (только для демонстрации, потом удалим):

    ```powershell
    Install-WindowsFeature -Name DNS -IncludeManagementTools
    ```

    Ожидаемо: `Success`, `Restart Needed: No`. Роль появилась, но не настроена — это нормально, мы её сейчас удалим.

5. **На FS01** проверь, что роль появилась:

    ```powershell
    Get-WindowsFeature -Name DNS
    ```

    Ожидаемо: `Install State: Installed`.

6. **На FS01** удали роль DNS обратно:

    ```powershell
    Uninstall-WindowsFeature -Name DNS -Restart:$false
    ```

    Ожидаемо: `Success`, `Restart Needed: No`. Роль удалена, служба `DNS` остановлена.

7. **На FS01** проверь, что служба `DNS` больше не запущена:

    ```powershell
    Get-Service -Name DNS -ErrorAction SilentlyContinue
    ```

    Ожидаемо: либо пусто (служба удалена вместе с ролью), либо `Stopped`. `[ПРОВЕРИТЬ]` — поведение зависит от того, была ли служба установлена ранее.

8. **На FS01** посмотри последние 5 событий журнала System через `wevtutil` (пригодится на Core):

    ```cmd
    wevtutil qe System /c:5 /rd:true /f:text
    ```

    Ожидаемо: пять последних записей с датой, источником (например, `Service Control Manager`), Event ID и текстом. Среди них будут события установки/удаления роли DNS.

9. **На FS01** проверь WinRM и удалённое управление:

    ```powershell
    Test-WSMan -ComputerName FS01
    ```

    Ожидаемо: `wsmid`, `ProtocolVersion: 2.0`, `ProductVersion: OS: 0.0.0 SP: 0.0 Stack: 3.0` (примерно). Если ошибка — проверь службу `WinRM` и правило брандмауэра.

10. **На WIN11-CL01** (или прямо на FS01) открой удалённую сессию PowerShell:

    ```powershell
    Enter-PSSession -ComputerName FS01 -Credential VEKTOR\adm.student
    ```

    Ожидаемо: приглашение `[FS01]: PS C:\Users\adm.student\Documents>`. Выйти — `Exit-PSSession`.

11. **На FS01** запусти `sconfig` (в отдельном `cmd` от админа):

    ```cmd
    sconfig
    ```

    Ожидаемо: текстовое меню с пунктами 1–15. Ничего не меняй, просто посмотри — это то, что видит админ на Core.

12. **На DC01** проверь версию и сборку:

    ```powershell
    Get-ComputerInfo | Select-Object WindowsProductName, WindowsVersion, OsBuildNumber
    ```

    Ожидаемо: `Windows Server 2022 Standard`, `OsBuildNumber: 20348` (примерно). Запиши в журнал.

13. **На хосте** в `C:\Lab\vektor\stand-log.md` запиши: какие роли на DC01 и FS01, тип установки (Desktop Experience), что роль DNS ставилась и удалялась, что WinRM работает.

### Проверка

- [ ] На DC01 `Get-WindowsFeature` показывает `AD-Domain-Services` и `DNS` как `Installed`.
- [ ] На DC01 `Server-Gui-Shell` установлен (Desktop Experience).
- [ ] На FS01 службы `LanmanServer`, `LanmanWorkstation`, `Spooler` в состоянии `Running`.
- [ ] Роль DNS на FS01 ставилась и успешно удалена.
- [ ] `wevtutil qe System /c:5` на FS01 выдаёт 5 событий.
- [ ] `Test-WSMan -ComputerName FS01` отвечает без ошибки.
- [ ] `Enter-PSSession` на FS01 открывает удалённую сессию.
- [ ] `sconfig` на FS01 открывает текстовое меню.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка.**

> **Пользователь:** Иванов Иван (бухгалтерия), ВМ WIN11-CL01.
> **Что написал:** «Не открывается \\FS01\Buh, пишет "Не удается получить доступ". У Петровой с WIN10-CL02 то же самое. Началось минут 20 назад. У нас закрытие месяца, срочно!»
> **Срочность:** Критическая.

**Как воспроизвести поломку.** На FS01 от админа останови службу `LanmanServer`:

```powershell
Stop-Service -Name LanmanServer -Force
```

`-Force` нужен, потому что служба может иметь зависимые службы. После этого SMB-сервер на FS01 не отвечает, шары `\\FS01\Obshchee`, `\\FS01\Buh`, `\\FS01\HR` недоступны с клиентов. Симптом совпадает с заявкой: «не открывается папка, у всех».

**Диагностика по шагам.**

1. С WIN11-CL01 проверь доступность FS01:

    ```powershell
    Test-NetConnection -ComputerName FS01 -Port 445
    ```

    Ожидаемо: `TcpTestSucceeded: False` — порт 445/tcp (SMB) не отвечает. Значит, проблема на стороне FS01, а не на клиенте.

2. Проверь ping до FS01:

    ```powershell
    Test-Connection -ComputerName FS01 -Count 2
    ```

    Ожидаемо: ping проходит (правило ICMP разрешено на всех профилях). Значит, сеть жива, проблема в службе.

3. Зайди на FS01 по RDP (или через `Enter-PSSession`, если WinRM ещё работает). Проверь службу:

    ```powershell
    Get-Service -Name LanmanServer | Select-Object Name, Status, StartType
    ```

    Ожидаемо: `Status: Stopped`, `StartType: Automatic`. Вот и корень.

4. Посмотри в журнал System, кто остановил службу:

    ```cmd
    wevtutil qe System /q:"*[System[(EventID=7036)]]" /c:5 /rd:true /f:text
    ```

    Ожидаемо: событие 7036 «Служба "Сервер" перешла в состояние "Остановлена"». Время совпадает с началом заявки.

**Решение.** Запусти службу обратно:

```powershell
Start-Service -Name LanmanServer
Get-Service -Name LanmanServer | Select-Object Status
```

Ожидаемо: `Running`. С WIN11-CL01 проверь `Test-NetConnection -ComputerName FS01 -Port 445` — `TcpTestSucceeded: True`. Открой `\\FS01\Buh` — папка открывается.

**Ответ пользователю.** «Иван, проблема была на файловом сервере FS01: остановилась служба "Сервер" (SMB). Запустил, папки `\\FS01\Buh`, `\\FS01\Obshchee`, `\\FS01\HR` снова доступны. Проверь, пожалуйста, у себя и у Петровой. Если повторится — сразу пиши, будем искать причину остановки».

**Закрытие заявки.** Категория: «Файловый сервер → SMB». Решение: «Перезапущена служба LanmanServer на FS01». Корневая причина: `[ПРОВЕРИТЬ]` — в учебной поломке службу остановили вручную; в реальной работе смотреть событие 7036 и искать, кто/что остановил (обновление, скрипт, антивирус, падение). Запись в `stand-log.md`.

### Что изменилось на стенде

- DC01: без изменений (только чтение состояния).
- FS01: роль DNS ставилась и удалена; служба `LanmanServer` останавливалась и запущена обратно; состояние — как до лабораторной.
- WIN11-CL01, WIN10-CL02: без изменений.
- `stand-log.md`: запись о ролях, типе установки, проверке WinRM и инциденте с SMB.

### Откат

Если что-то пошло не так: в VMware Workstation правый клик по ВМ → `Snapshot` → `Snapshot Manager` → выбери `before-l2-006` → `Go To`. Или через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-006
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-006
```

После отката ВМ запусти и проверь, что DC01 и FS01 в домене, ping и SMB работают.

## 6. Ошибки новичков и безопасность

1. **Удалять роль «вручную», стирая папки.** → К чему приводит: сервер перестаёт загружаться или роль «висит» в полуразобранном состоянии, `sfc /scannow` не всегда спасает. → Как правильно: только `Uninstall-WindowsFeature` или «Удалить роли и компоненты» в «Диспетчере сервера».

2. **Ставить роль без `-IncludeManagementTools`.** → К чему приводит: роль работает, но оснасток и модулей PowerShell нет, управлять неудобно. → Как правильно: всегда добавлять флаг, если не уверен, что инструменты уже стоят.

3. **Ставить роль на контроллер домена «просто посмотреть».** → К чему приводит: на DC01 лишние роли (например, DHCP) конфликтуют с AD/DNS, а удаление может потребовать перезагрузки в неудобное время. → Как правильно: демонстрационные роли ставить на отдельный сервер (FS01), а на DC — только то, что нужно.

4. **Путать «служба остановлена» и «роль удалена».** → К чему приводит: новичок удаляет роль, хотя достаточно было запустить службу. → Как правильно: сначала `Get-Service`, потом `Get-WindowsFeature`; роль удаляют, только если она действительно не нужна.

5. **Игнорировать `Restart Needed`.** → К чему приводит: роль числится установленной, но не работает до перезагрузки; в заявке «всё сделал, не работает». → Как правильно: после `Install-WindowsFeature` смотреть `Restart Needed` и планировать окно перезагрузки.

6. **Ставить Core там, где нужен GUI, и наоборот.** → К чему приводит: на Core не запустится 1С-клиент или браузер; на GUI сервер ест лишнюю RAM. → Как правильно: Core — для инфраструктурных ролей (DNS, DHCP, файлы), GUI — для серверов, где работают прикладные программы с интерфейсом.

7. **Забывать про `sconfig` на Core.** → К чему приводит: админ лезет в реестр и `netsh`, хотя всё делается в текстовом меню. → Как правильно: на Core первым делом `sconfig`.

8. **Не проверять WinRM перед удалённой работой.** → К чему приводит: `Enter-PSSession` падает с ошибкой, а причина — служба `WinRM` или брандмауэр. → Как правильно: `Test-WSMan` до подключения.

**Безопасность.** В боевой среде нельзя: ставить роли на продуктивный DC без окна обслуживания; отключать брандмауэр «чтобы проверить» (на стенде это допустимо, в продакшене — инцидент ИБ); давать `adm.student` доменные права на всё (в реальности — тиринг и отдельные учётки для администрирования, подробнее в L2 №25); хранить пароль стенда `Lab#2026-vektor` в открытом виде в скриптах (в реальности — менеджер секретов, L2 №76). На стенде широкие права — учебная необходимость, в рабочей среде так нельзя.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем Server Core отличается от Desktop Experience?**
Как задают: «Вот у нас сервер без GUI, сможешь с ним работать? Чем он отличается от обычного?»
Ответ: «Это два варианта установки одной ОС. Ядро, драйверы и службы одинаковые. В Core нет оболочки explorer, Пуска, mmc-оснасток в привычном виде, части .NET для GUI. Зато Core меньше ест RAM и диск, реже требует перезагрузок, меньше поверхность атаки. Управление — через sconfig, PowerShell, WinRM, RDP-консоль, удалённые mmc с другого ПК. На стенде я проверял тип установки через `Get-WindowsFeature -Name Server-Gui-Shell` и работал с `sconfig`».
Что хочет услышать: понимание, что Core — это не «обрезанная» ОС, а тот же сервер без оболочки, и что управлять им можно удалённо.
Красный флаг: «Core — это отдельная версия Windows Server» или «на Core нельзя ставить роли».

**Вопрос 2. Как поставить роль на сервере без интернета?**
Как задают: «Сервер в закрытом контуре, Windows Update недоступен. Как поставишь роль?»
Ответ: «Через `Install-WindowsFeature -Name <роль> -Source D:\sources\sxs`, где `D:\sources\sxs` — папка с установочного ISO Windows Server той же версии и сборки. Если версия не совпадает, установка упадёт с ошибкой источника. На стенде я так делал для Web-Server, когда отключал интернет у ВМ».
Что хочет услышать: знание флага `-Source` и того, что источник должен совпадать по версии.
Красный флаг: «Скачаю с интернета» или «поставлю через DISM без источника, само подтянется».

**Вопрос 3. Где смотреть, какие роли установлены, и как отличить «служба остановлена» от «роль удалена»?**
Как задают: «Сервер не отдаёт файлы. С чего начнёшь?»
Ответ: «Сначала `Get-Service -Name LanmanServer` — если `Stopped`, запускаю `Start-Service`. Потом `Get-WindowsFeature -Name FileAndStorage-Services` — если `Installed`, роль на месте. Если роль удалена, ставлю обратно. В журнале System ищу событие 7036 — оно показывает, когда и какая служба меняла состояние. На стенде я так разбирал заявку: служба LanmanServer была остановлена, порт 445 не отвечал, ping проходил — значит, сеть жива, проблема в службе».
Что хочет услышать: чёткий порядок «сеть → служба → роль → журнал».
Красный флаг: «Сразу переустановлю роль» или «перезагружу сервер, само пройдёт».

**Вопрос 4. Что такое роль и что такое компонент? Приведи примеры.**
Как задают: «Объясни разницу между ролью и компонентом».
Ответ: «Роль — крупный набор функций, превращающий сервер в что-то конкретное: AD DS, DNS, DHCP, File Server, Print Server, Hyper-V. Компонент — более мелкая штука: клиент Telnet, PowerShell, .NET Framework, SNMP. Роль может требовать компоненты, компонент может ставиться сам. Ставятся и удаляются через `Install-WindowsFeature`/`Uninstall-WindowsFeature` или мастер в Диспетчере сервера».
Что хочет услышать: понимание иерархии и что оба ставятся одним инструментом.
Красный флаг: «Роль и компонент — одно и то же».

**Вопрос 5. Как управлять сервером Core, если на нём нет GUI?**
Как задают: «Дали Core, а ты привык к мышке. Что делать?»
Ответ: «Первым делом `sconfig` — текстовое меню для сети, имени, домена, RDP, обновлений. Дальше PowerShell локально или через `Enter-PSSession` с другого ПК (WinRM, 5985/tcp). Журналы — `wevtutil`. Оснастки mmc можно запускать с рабочей станции и подключаться к серверу: "Управление компьютером" → "Подключиться к другому компьютеру". RDP на 3389/tcp тоже работает, но там будет только консоль cmd и PowerShell».
Что хочет услышать: знание `sconfig`, WinRM и удалённых mmc.
Красный флаг: «На Core нельзя работать» или «поставлю GUI обратно» без понимания последствий.

## 8. Источники (официальная документация)

- Microsoft Learn, раздел «Windows Server» — обзор ролей и компонентов. Поиск: `Windows Server roles and features overview site:learn.microsoft.com`.
- Microsoft Learn, статья «Install-WindowsFeature» (модуль ServerManager) — синтаксис, ключи `-Source`, `-IncludeManagementTools`, `-Restart`. Поиск: `Install-WindowsFeature PowerShell site:learn.microsoft.com`.
- Microsoft Learn, статья «Server Core vs. Desktop Experience» — сравнение вариантов установки. Поиск: `Server Core vs Desktop Experience site:learn.microsoft.com`.
- Microsoft Learn, статья «SConfig» — текстовое меню настройки. Поиск: `sconfig Windows Server site:learn.microsoft.com`.
- Microsoft Learn, статья «Windows Remote Management (WinRM)» — порты, настройка. Поиск: `WinRM ports 5985 5986 site:learn.microsoft.com`.
- Microsoft Learn, статья «wevtutil» — работа с журналами событий из командной строки. Поиск: `wevtutil command-line reference site:learn.microsoft.com`.
- Microsoft Learn, статья «Get-WindowsFeature» — список ролей и компонентов. Поиск: `Get-WindowsFeature site:learn.microsoft.com`.
