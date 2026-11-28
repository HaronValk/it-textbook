# Управление серверами: Server Manager, RSAT, Windows Admin Center, PowerShell Remoting

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, утро понедельника:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Не могу зайти на DC01 по RDP — пишет, что не хватает лицензий на удалённый рабочий стол. Мне срочно нужен доступ к общим папкам на сервере, чтобы закрыть отчёт.»
> **Срочность:** Высокая

Смотришь на заявку и понимаешь: пользователь путает RDP (удалённый рабочий стол) с администрированием сервера. Ему вообще не нужен RDP на DC01 — ему нужен доступ к файлам. А вот тебе как администратору нужно уметь управлять сервером **без** RDP-сессии: с рабочей станции, через оснастки, через веб-консоль, через PowerShell. Именно этому посвящён урок.

В реальной работе L2 почти никогда не «сидит за консолью сервера». Серверы стоят в стойке (или в виртуалке), к ним ходят по сети: через RSAT с ноутбука, через Windows Admin Center из браузера, через PowerShell Remoting из скрипта. Умение управлять сервером удалённо — это базовая гигиена, которая экономит часы и снижает риск «случайно нажал не туда на консоли продакшена».

После этой главы ты будешь уметь: ставить RSAT на клиентскую Windows, подключаться к DC01 оснастками, настраивать WinRM и PowerShell Remoting, ставить Windows Admin Center на уже существующий сервер и понимать, когда какой инструмент уместен.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Все четыре инструмента из темы — это разные «обёртки» над одними и теми же механизмами удалённого управления Windows. Понимать это важно, потому что при поломке «не работает оснастка» или «не подключается PowerShell» ты будешь знать, куда смотреть.

**Ключевые протоколы и порты:**

| Механизм | Протокол | Порт | Что делает |
|----------|----------|------|------------|
| RPC / DCOM | TCP | 135 + динамические (обычно 49152–65535) | Классические оснастки MMC, Server Manager, службы, реестр |
| SMB | TCP | 445 | Доступ к файлам, часть RPC-вызовов, шары `C$`, `ADMIN$` |
| WinRM (HTTP) | TCP | 5985 | PowerShell Remoting, Windows Admin Center (по умолчанию) |
| WinRM (HTTPS) | TCP | 5986 | То же, но в TLS |
| WMI / CIM | RPC или WinRM | 135 / 5985 | Запросы состояния системы |
| RDP | TCP | 3389 | Полноценная удалённая сессия (не наш инструмент сегодня) |

**Как это выглядит в голове:**

```text
   ┌──────────────────────────┐         ┌──────────────────────────┐
   │  WIN11-CL01 (клиент)     │         │  DC01 (сервер)           │
   │  10.10.10.51 (DHCP)      │         │  10.10.10.10 (статич.)   │
   │                          │         │                          │
   │  RSAT (MMC-оснастки) ────┼── RPC ──┼──> Службы, реестр, AD    │
   │                          │  (135+) │                          │
   │  PowerShell ─────────────┼─ WinRM ─┼──> PSRemoting (5985)     │
   │                          │         │                          │
   │  Браузер ────────────────┼─ HTTP ──┼──> Windows Admin Center  │
   │                          │  (443)  │     (если установлен)    │
   └──────────────────────────┘         └──────────────────────────┘
```

**Server Manager** — это локальная консоль на самом сервере. Она умеет управлять и другими серверами (через «Add other servers to manage»), но по факту использует те же RPC/WinRM. На сервере она есть всегда.

**RSAT** (Remote Server Administration Tools) — набор оснасток MMC и модулей PowerShell, которые ставятся на **клиентскую** Windows, чтобы администрировать серверы без входа на них. В Windows 10/11 RSAT — это «Additional Capabilities» (Дополнительные компоненты), ставится через Параметры или PowerShell.

**Windows Admin Center (WAC)** — веб-консоль (порт 443 по умолчанию), которая ставится на сервер (или на клиент) и даёт браузерный интерфейс к серверам через WinRM. Удобна тем, что не требует установки RSAT на каждую рабочую станцию.

**PowerShell Remoting** — механизм, при котором PowerShell-команды выполняются на удалённой машине, а результат возвращается к тебе. Работает поверх WinRM. Это фундамент для автоматизации: один скрипт — сто серверов.

**Важно про наш стенд:** домена `corp.vektor.lab` пока нет (он появится в L2 №42). Значит, аутентификация между WIN11-CL01 и DC01 — **локальными учётками** через `adm.student` с паролем `Lab#2026-vektor`. Это работает, но требует явного указания учётки в командах (`-Credential`). После появления домена всё станет проще — но это будет позже.

## 3. Аналогия из жизни

Представь, что сервер — это квартира, а ты — её владелец, который живёт в другом городе.

**Server Manager** — это как приехать в квартиру и ходить по ней лично: всё видно, но надо тратить время на дорогу (RDP-сессию).

**RSAT** — это как пульт от умного дома: ты дома у себя, нажимаешь кнопки, а в квартире включается свет. Пульт надо настроить (поставить RSAT), но потом удобно.

**Windows Admin Center** — это как мобильное приложение того же умного дома: открыл с телефона (браузера) — видишь всё, но нужен интернет-канал (WinRM) и сервер приложения (сам WAC).

**PowerShell Remoting** — это как отправить робота-курьера с инструкцией: «сходи, включи свет, вернись с отчётом». Робот работает по строгому протоколу (WinRM), и ты можешь отправить сто роботов сразу.

Аналогия ломается на одном: в умном доме пульт и приложение работают через один облачный сервис, а у нас четыре разных механизма (RPC, WinRM, HTTP, SMB) с разными портами и разными правилами брандмауэра — и именно поэтому «не работает» бывает по четырём разным причинам.

## 4. Практика и команды

Все команды ниже выполняются на **WIN11-CL01** (клиент) или **DC01** (сервер), если не указано иное. Пароль стенда: `Lab#2026-vektor`. Учётки: локальный админ `adm.student` на обеих машинах.

### 4.1. Проверить, что сервер вообще доступен по сети

```powershell
Test-NetConnection -ComputerName 10.10.10.10 -Port 5985
Test-NetConnection -ComputerName 10.10.10.10 -Port 135
Test-NetConnection -ComputerName 10.10.10.10 -Port 445
```

`Test-NetConnection` (алиас `tnc`) проверяет TCP-порт. `-Port` — конкретный порт. Смотри `TcpTestSucceeded : True`. Если `False` — либо служба не запущена, либо брандмауэр, либо сеть. На нашем стенде брандмауэр включён, но ICMP разрешён — поэтому `ping 10.10.10.10` тоже должен отвечать.

### 4.2. Установить RSAT на Windows 11

Через Параметры: **Settings → System → Optional features → Add an optional feature → View features** → ищи «RSAT». Или через PowerShell (нужны права администратора):

```powershell
Get-WindowsCapability -Online -Name "Rsat*" | Select-Object Name, State
Add-WindowsCapability -Online -Name "Rsat.ActiveDirectory.DS-LDS.Tools~~~~0.0.1.0"
Add-WindowsCapability -Online -Name "Rsat.Dns.Tools~~~~0.0.1.0"
```

`Get-WindowsCapability -Online` — список доступных компонентов. `-Name "Rsat*"` — фильтр по имени. `Add-WindowsCapability` — установка. `State` должен стать `Installed`. Точные имена компонентов `[ПРОВЕРИТЬ]` в твоей сборке Windows 11 — список RSAT-компонентов меняется между версиями.

### 4.3. Открыть оснастку AD Users and Computers с клиента

```powershell
dsa.msc
```

Или через меню: **Win+R → dsa.msc**. Откроется оснастка. В ней: **Action → Change Domain Controller** — можно указать DC01. Но домена пока нет, поэтому оснастка покажет ошибку «domain controller could not be contacted» — это нормально до L2 №42. Зато ты убедишься, что оснастка установилась.

### 4.4. Подключиться к DC01 через Server Manager с клиента

На WIN11-CL01: **Server Manager → Manage → Add Servers → DNS → ввести `10.10.10.10` → Find Now → выбрать DC01 → Add → OK**. Теперь DC01 виден в списке серверов. Двойной клик — свойства. Это работает через RPC (порт 135 + динамические). Если «не добавляется» — смотри 4.1.

### 4.5. Включить и проверить WinRM на DC01

На DC01 (через RDP или консоль VMware):

```powershell
Enable-PSRemoting -Force
Get-Service WinRM
winrm enumerate winrm/config/listener
```

`Enable-PSRemoting` — включает службу WinRM, настраивает listener на 5985, добавляет правила брандмауэра. `-Force` — без интерактивных подтверждений. `Get-Service WinRM` — статус `Running`. `winrm enumerate` — список listener'ов, должен быть `Transport = HTTP`, `Port = 5985`. На нашем стенде это надо сделать один раз на DC01.

### 4.6. Подключиться к DC01 по PowerShell Remoting

С WIN11-CL01:

```powershell
$cred = Get-Credential -Credential "DC01\adm.student"
Enter-PSSession -ComputerName 10.10.10.10 -Credential $cred
```

`Get-Credential` — диалог ввода пароля (введи `Lab#2026-vektor`). `DC01\adm.student` — локальная учётка на DC01 (домена пока нет). `Enter-PSSession` — интерактивная сессия. Приглашение сменится на `[10.10.10.10]: PS>`. Выйти — `Exit-PSSession`. Если ошибка «WinRM cannot complete the operation» — вернись к 4.5 и 4.1.

### 4.7. Выполнить команду на DC01 без интерактивной сессии

```powershell
Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
    Get-Service | Where-Object Status -eq 'Running' | Select-Object -First 5 Name, Status
}
```

`Invoke-Command` — «одноразовая» удалённая команда. `-ScriptBlock` — блок кода. Результат возвращается к тебе как объекты. Это основа автоматизации: можно передать массив `-ComputerName` и выполнить на нескольких серверах сразу.

### 4.8. Проверить, что WAC можно поставить (теория + проверка предпосылок)

Windows Admin Center ставится на Windows Server 2019/2022 или Windows 10/11. На нашем стенде удобнее всего поставить его на **DC01** (он уже есть, статический адрес 10.10.10.10). Скачивается с официального сайта Microsoft (evaluation, бесплатно). Установка — MSI, порт по умолчанию 443. Проверка предпосылок:

```powershell
Get-NetTCPConnection -LocalPort 443 -ErrorAction SilentlyContinue
Get-Service WinRM
```

Если 443 занят — WAC предложит другой порт. WinRM должен быть `Running` (см. 4.5). **Важно:** WAC — это отдельный продукт, его установка на стенде не обязательна для сдачи L2, но полезна для портфолио. Полноценная настройка WAC — тема отдельного изучения `[ПРОВЕРИТЬ версию и требования на 2026 год]`.

### 4.9. Посмотреть, какие порты реально слушает DC01

На DC01:

```powershell
Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 135,445,5985,3389 | Select-Object LocalAddress, LocalPort, OwningProcess
```

`Get-NetTCPConnection` — список TCP-соединений. `-State Listen` — только слушающие. `-in` — фильтр по списку портов. `OwningProcess` — PID, по нему можно найти процесс через `Get-Process -Id <PID>`. Так ты увидишь, что реально открыто, а не что «должно быть».

### 4.10. Сравнить локальную и удалённую команду

```powershell
# локально на WIN11-CL01
Get-ComputerInfo | Select-Object CsName, WindowsProductName

# удалённо на DC01
Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
    Get-ComputerInfo | Select-Object CsName, WindowsProductName
}
```

Первая вернёт `CsName = WIN11-CL01`, вторая — `CsName = DC01`. Это самый наглядный способ убедиться, что Remoting работает: имя компьютера в выводе — это имя удалённой машины.

### 4.11. Записать в журнал стенда

После лабораторной — в `C:\Lab\vektor\stand-log.md` строку вида:

```text
## L2-008 — Управление серверами
- DC01: включён WinRM (Enable-PSRemoting), listener 5985
- WIN11-CL01: установлены RSAT-компоненты (AD DS Tools, DNS Tools)
- Проверено: Invoke-Command к 10.10.10.10 под DC01\adm.student
```

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- **WIN11-CL01** — Windows 11, адрес получен по DHCP (после L1 №33), локальная учётка `ivanov`, локальный админ `adm.student`. В домен НЕ введена (домена ещё нет).
- **DC01** — Windows Server 2022, статический 10.10.10.10, рабочая группа WORKGROUP, роли AD DS/DNS/DHCP установлены (по хронологии L1), но домена `corp.vektor.lab` ещё нет (появится в L2 №42). Локальный админ `adm.student`.
- Сеть VMnet8 (10.10.10.0/24), шлюз 10.10.10.2, хост 10.10.10.1.
- Пароль стенда: `Lab#2026-vektor`.
- Обе ВМ включены, ping между ними проходит.

### Снапшот

В VMware Workstation на хосте — снапшот `before-l2-008` на **обеих** ВМ (WIN11-CL01 и DC01). Для WIN11-CL01 (зашифрована из-за vTPM) используй:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-008
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-008
```

`[ПРОВЕРИТЬ]` точный синтаксис `vmrun snapshot` в твоей версии VMware Workstation — команда может требовать флаг `-T ws` перед `snapshot`, а путь к `.vmx` — быть абсолютным.

### Шаги

1. **На WIN11-CL01** открой PowerShell от имени администратора. Проверь связность с DC01:
    ```powershell
    Test-NetConnection -ComputerName 10.10.10.10 -Port 135
    Test-NetConnection -ComputerName 10.10.10.10 -Port 445
    ```
    Ожидаемо: `TcpTestSucceeded : True` для обоих портов. Если `False` — проверь, что DC01 включён и в его брандмауэре разрешены File and Printer Sharing и WMI (по умолчанию на Server 2022 они разрешены для доменного и частного профиля; на стенде сеть VMnet8 обычно определяется как частная `[ПРОВЕРИТЬ]`).

2. **На WIN11-CL01** установи RSAT-компоненты:
    ```powershell
    Get-WindowsCapability -Online -Name "Rsat*" | Select-Object Name, State
    Add-WindowsCapability -Online -Name "Rsat.ActiveDirectory.DS-LDS.Tools~~~~0.0.1.0"
    Add-WindowsCapability -Online -Name "Rsat.Dns.Tools~~~~0.0.1.0"
    ```
    Ожидаемо: после установки `State` для этих компонентов — `Installed`. Точные имена `[ПРОВЕРИТЬ]` в твоей сборке.

3. **На WIN11-CL01** открой Server Manager и добавь DC01:
    - **Server Manager → Manage → Add Servers → вкладка DNS → ввести `10.10.10.10` → Find Now → выбрать DC01 → стрелка вправо → OK**.
    Ожидаемо: DC01 появился в списке серверов, статус Manageability — `Online - Performance counters not started` (это нормально, счётчики производительности не запущены — тема L2 №9).

4. **На DC01** (через консоль VMware или RDP) включи WinRM:
    ```powershell
    Enable-PSRemoting -Force
    Get-Service WinRM
    winrm enumerate winrm/config/listener
    ```
    Ожидаемо: служба `Running`, listener `Transport = HTTP`, `Port = 5985`. Если `Enable-PSRemoting` ругается на «network profile is Public» — переключи профиль сети на Private: `Set-NetConnectionProfile -NetworkCategory Private` (на стенде это безопасно; в боевой среде — только осознанно).

5. **На WIN11-CL01** проверь доступность WinRM:
    ```powershell
    Test-NetConnection -ComputerName 10.10.10.10 -Port 5985
    ```
    Ожидаемо: `TcpTestSucceeded : True`.

6. **На WIN11-CL01** подключись интерактивно:
    ```powershell
    $cred = Get-Credential -Credential "DC01\adm.student"
    Enter-PSSession -ComputerName 10.10.10.10 -Credential $cred
    ```
    Введи пароль `Lab#2026-vektor`. Ожидаемо: приглашение `[10.10.10.10]: PS>`. Выполни `hostname` — вернёт `DC01`. Выйди: `Exit-PSSession`.

7. **На WIN11-CL01** выполни удалённую команду без интерактивной сессии:
    ```powershell
    Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
        Get-ComputerInfo | Select-Object CsName, WindowsProductName
    }
    ```
    Ожидаемо: `CsName = DC01`, `WindowsProductName = Windows Server 2022 ...` (точная строка зависит от сборки).

8. **На WIN11-CL01** проверь, какие порты реально слушает DC01 (удалённо):
    ```powershell
    Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
        Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 135,445,5985,3389 |
            Select-Object LocalAddress, LocalPort, OwningProcess
    }
    ```
    Ожидаемо: строки для 135, 445, 5985. Порт 3389 может отсутствовать, если RDP на DC01 не включён (по умолчанию на Server 2022 RDP выключен — это нормально).

9. **На WIN11-CL01** открой `dsa.msc` (оснастка AD Users and Computers). Ожидаемо: оснастка открывается, но выдаёт ошибку «domain controller could not be contacted» — домена ещё нет. Это подтверждает, что RSAT установлен и оснастка работает.

10. **На WIN11-CL01** запиши в `C:\Lab\vektor\stand-log.md` изменения (см. 4.11). Закрой сессии, если остались.

### Проверка

- [ ] `Test-NetConnection` на 135, 445, 5985 к 10.10.10.10 — `True`.
- [ ] RSAT-компоненты `Rsat.ActiveDirectory.DS-LDS.Tools` и `Rsat.Dns.Tools` — `Installed`.
- [ ] DC01 виден в Server Manager на WIN11-CL01.
- [ ] `Get-Service WinRM` на DC01 — `Running`.
- [ ] `Enter-PSSession` к 10.10.10.10 под `DC01\adm.student` работает, `hostname` возвращает `DC01`.
- [ ] `Invoke-Command` возвращает `CsName = DC01`.
- [ ] `dsa.msc` открывается (с ошибкой про домен — это ожидаемо).
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «После обеда перестал открываться Server Manager — при добавлении DC01 пишет «The RPC server is unavailable». Раньше работало. Мне нужно посмотреть на сервере состояние диска.»
> **Срочность:** Средняя

**Как воспроизвести поломку** (на DC01, через консоль VMware):

```powershell
Stop-Service -Name RpcSs -Force
```

Или (мягче, но реалистичнее для «после обеда»): остановить службу, от которой зависит RPC-доступ к дискам:

```powershell
Stop-Service -Name LanmanServer -Force
```

`LanmanServer` — служба «Server» (SMB-сервер). Без неё RPC-вызовы к DC01 по SMB-каналу (`ADMIN$`, `C$`) падают, и Server Manager не может получить данные о дисках. Симптом «RPC server is unavailable» — типичный.

**Диагностика (на WIN11-CL01):**

1. Проверить связность:
    ```powershell
    Test-NetConnection -ComputerName 10.10.10.10 -Port 135
    Test-NetConnection -ComputerName 10.10.10.10 -Port 445
    ```
    Ожидаемо: 135 — `True`, 445 — `False` (потому что LanmanServer остановлен). Это первый признак: RPC жив, а SMB — нет.

2. Проверить, что DC01 пингуется: `ping 10.10.10.10` — отвечает (ICMP разрешён).

3. Проверить WinRM: `Test-NetConnection -ComputerName 10.10.10.10 -Port 5985` — `True` (WinRM не зависит от LanmanServer). Значит, через PowerShell Remoting ты всё ещё можешь зайти на DC01 и посмотреть, что со службой:
    ```powershell
    Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
        Get-Service LanmanServer, RpcSs | Select-Object Name, Status
    }
    ```
    Ожидаемо: `LanmanServer` — `Stopped`, `RpcSs` — `Running`.

**Решение (на DC01 через PowerShell Remoting):**

```powershell
Invoke-Command -ComputerName 10.10.10.10 -Credential $cred -ScriptBlock {
    Start-Service -Name LanmanServer
    Get-Service LanmanServer
}
```

Ожидаемо: `Status = Running`. После этого на WIN11-CL01 Server Manager снова видит DC01, диски отображаются.

**Ответ пользователю:**

> Иван, проблема была на стороне сервера: остановилась служба «Server» (SMB), из-за этого Server Manager не мог получить данные о дисках. Служба перезапущена, доступ восстановлен. Проверьте, пожалуйста, что диск виден. Если повторится — сообщите, посмотрим журналы.

**Закрытие заявки:** категория «Сервер / Службы», решение «Перезапуск службы LanmanServer», корневая причина — «Служба остановлена (причина выясняется)». В реальной работе — обязательно посмотреть журнал System на DC01 на предмет события 7036/7034 (тема L2 №10).

### Что изменилось на стенде

- **DC01:** включён WinRM (`Enable-PSRemoting`), listener на 5985, служба `WinRM` — `Running`. Служба `LanmanServer` перезапущена (в рамках «сломай и почини»).
- **WIN11-CL01:** установлены RSAT-компоненты `Rsat.ActiveDirectory.DS-LDS.Tools` и `Rsat.Dns.Tools`. DC01 добавлен в Server Manager.
- **Домен:** не менялся (домена ещё нет).
- **Адреса:** не менялись.
- **Учётки:** не менялись.
- **stand-log.md:** добавлена запись L2-008.

### Откат

В VMware Workstation на хосте:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-008
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-008
```

`[ПРОВЕРИТЬ]` синтаксис `revertToSnapshot` в твоей версии VMware Workstation. Через GUI: **VM → Snapshot → Snapshot Manager → выбрать `before-l2-008` → Go To**.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** включать WinRM «на всякий случай» на всех серверах без понимания, кто и откуда подключается.
   **К чему приводит:** открытый 5985 в боевой среде — это вектор атаки (перехват NTLM, брутфорс). В 2026 году WinRM без HTTPS и без ограничения по IP — плохая практика.
   **Как правильно:** включать WinRM только там, где нужно, ограничивать брандмауэром по подсетям, использовать HTTPS-listener (5986) с сертификатом (тема L2 №15).

2. **Ошибка:** ставить RSAT на сервер.
   **К чему приводит:** лишние компоненты на сервере = лишняя поверхность атаки и лишние обновления.
   **Как правильно:** RSAT — на клиентские рабочие станции администраторов. На сервере — Server Manager и PowerShell.

3. **Ошибка:** использовать `adm.student` с паролем `Lab#2026-vektor` в командах `Invoke-Command` в открытом виде в скриптах.
   **К чему приводит:** пароль в истории PowerShell, в логах, в Git.
   **Как правильно:** `Get-Credential` (интерактивно) или `Export-Clixml` с защитой DPAPI (тема L2 №76), или доменная учётка после L2 №42.

4. **Ошибка:** путать «сервер недоступен по сети» и «сервис не отвечает».
   **К чему приводит:** час диагностики сети, когда проблема в остановленной службе.
   **Как правильно:** сначала `Test-NetConnection` по портам (4.1), потом `Get-Service` на сервере (через Remoting или консоль).

5. **Ошибка:** закрывать окно PowerShell с активной `Enter-PSSession`, думая, что «сессия останется».
   **К чему приводит:** сессия завершается, но на сервере могут остаться «висячие» процессы, запущенные в этой сессии.
   **Как правильно:** всегда `Exit-PSSession` или `Remove-PSSession`.

6. **Ошибка:** ставить Windows Admin Center на контроллер домена «потому что он уже есть».
   **К чему приводит:** WAC — это веб-приложение с IIS/Kestrel, на DC ему не место (принцип разделения ролей).
   **Как правильно:** WAC — на отдельный сервер управления. На нашем стенде до появления SRV1C01 (L2 №7 — уже есть) или другого сервера — только теория и проверка предпосылок.

7. **Ошибка:** игнорировать профиль сети (`Public` vs `Private`) при `Enable-PSRemoting`.
   **К чему приводит:** WinRM не включается, потому что брандмауэр блокирует правила для Public-профиля.
   **Как правильно:** проверить `Get-NetConnectionProfile`, при необходимости `Set-NetConnectionProfile -NetworkCategory Private` (осознанно, понимая последствия).

### Безопасность

- **Не включай WinRM на DC01 в боевой среде без HTTPS и ограничения по IP.** На стенде это допустимо, потому что сеть изолирована в VMware.
- **Не используй один пароль на весь стенд в реальной работе.** `Lab#2026-vektor` — только для лаборатории. В боевой среде — уникальные пароли, LAPS (тема L2 №23), MFA для админского доступа.
- **Не давай `adm.student` прав доменного админа «на всякий случай».** После L2 №42 — отдельные учётки для администрирования, принцип наименьших привилегий (тема L2 №25).
- **Не логируй пароли в `stand-log.md` и в Git.** В журнале — только факты изменений, без секретов.

## 7. Вопросы на собеседовании

**Вопрос 1.** «Чем Server Manager отличается от RSAT и когда что использовать?»

**Ответ:** Server Manager — локальная консоль на сервере, есть всегда, умеет управлять и другими серверами через RPC/WinRM. RSAT — набор оснасток и модулей PowerShell, который ставится на клиентскую Windows, чтобы администрировать серверы без входа на них. На сервере RSAT не нужен, на клиенте — нужен. На практике: на сервере — Server Manager и PowerShell, на рабочей станции админа — RSAT.

**Что хочет услышать интервьюер:** понимание, что это разные инструменты для разных мест, а не «одно вместо другого».

**Красный флаг:** «RSAT ставится на сервер, чтобы управлять другими серверами» — путаница.

**Вопрос 2.** «Как работает PowerShell Remoting и какие порты нужны?»

**Ответ:** Поверх WinRM. По умолчанию HTTP-listener на 5985, HTTPS — на 5986. `Enable-PSRemoting` включает службу, настраивает listener и правила брандмауэра. `Enter-PSSession` — интерактивная сессия, `Invoke-Command` — одноразовая команда или блок на нескольких серверах. Аутентификация — Kerberos в домене, NTLM/локальные учётки вне домена (с `-Credential`).

**Что хочет услышать интервьюер:** знание портов, разницы между `Enter-PSSession` и `Invoke-Command`, понимание аутентификации.

**Красный флаг:** «PowerShell Remoting работает по RDP» — грубая ошибка.

**Вопрос 3.** «Пользователь пишет, что Server Manager не видит сервер, ошибка RPC server is unavailable. Твои действия?»

**Ответ:** Сначала `Test-NetConnection` по портам 135 и 445 к серверу. Если 135 открыт, а 445 закрыт — скорее всего, остановлена служба `LanmanServer` (Server) или брандмауэр блокирует SMB. Если оба закрыты — сеть или брандмауэр. Дальше — через PowerShell Remoting (если WinRM жив) или через консоль сервера проверить `Get-Service LanmanServer, RpcSs`. Перезапустить службу, проверить журнал System на предмет события 7036/7034.

**Что хочет услышать интервьюер:** структурный подход «сеть → порты → службы → журналы», а не «перезагрузи сервер».

**Красный флаг:** «Перезагрузить сервер» как первое действие.

**Вопрос 4.** «Зачем нужен Windows Admin Center, если есть RSAT и PowerShell?»

**Ответ:** WAC — веб-консоль, не требует установки RSAT на каждую рабочую станцию, даёт единый интерфейс к серверам, кластерам, Hyper-V, хранилищам. Удобен для команд, где несколько админов и разные ОС на рабочих местах. Минусы: отдельный сервер приложения, зависимость от WinRM, дополнительные требования к безопасности (HTTPS, аутентификация). На стенде до появления отдельного сервера управления — только теория.

**Что хочет услышать интервьюер:** понимание, что WAC — не замена, а дополнение, и что у него есть цена (отдельный сервер, безопасность).

**Красный флаг:** «WAC ставится на DC» — грубая ошибка.

**Вопрос 5.** «Как выполнить одну команду на десяти серверах сразу?»

**Ответ:** `Invoke-Command -ComputerName $servers -Credential $cred -ScriptBlock { ... }`, где `$servers` — массив имён или адресов. Результат — объекты с свойством `PSComputerName`, по которому можно группировать. Для больших инфраструктур — Ansible (тема L2 №86) или Desired State Configuration.

**Что хочет услышать интервьюер:** знание `Invoke-Command` с массивом и понимание, что для масштаба нужны инструменты оркестрации.

**Красный флаг:** «Написать цикл `foreach` с `Enter-PSSession`» — неэффективно и хрупко.

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com) — раздел «Remote Server Administration Tools (RSAT)», поиск: `RSAT Windows 11 install`.
- **Microsoft Learn** — раздел «PowerShell Remoting», поиск: `about_Remote PowerShell Remoting`.
- **Microsoft Learn** — раздел «Windows Admin Center overview», поиск: `Windows Admin Center overview requirements`.
- **Microsoft Learn** — раздел «Server Manager», поиск: `Server Manager add servers to manage`.
- **Microsoft Learn** — раздел «WinRM», поиск: `Windows Remote Management WinRM ports 5985 5986`.
- **Microsoft Learn** — раздел «Test-NetConnection», поиск: `Test-NetConnection PowerShell`.
- **Microsoft Learn** — раздел «Invoke-Command», поиск: `Invoke-Command PowerShell remoting`.
- **Microsoft Learn** — раздел «Get-NetTCPConnection», поиск: `Get-NetTCPConnection PowerShell`.

Все ссылки — на главный домен `learn.microsoft.com`; конкретные URL и версии статей `[ПРОВЕРИТЬ]` на 2026 год, так как структура документации Microsoft периодически меняется.
