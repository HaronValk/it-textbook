# Управление секретами и учётными данными: Vault, парольные менеджеры, ротация, привилегированный доступ

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, вторник, 09:40.

> **Пользователь:** Сидоров Алексей (склад)
> **ВМ:** WIN11-CL01 (работает через RDP с терминала склада)
> **Что написал:** «Не могу зайти на `\\FS01\Obshchee`, пишет "неверное имя пользователя или пароль". Пароль не менял. Вчера всё работало. Срочно, отгружаем заказ.»
> **Срочность:** Высокая

Ты открываешь тикет и видишь: за последние две недели это уже третья заявка «пароль не подходит» от разных людей. У ivanov — учётка заблокирована после смены пароля на FS01, у petrova — сохранённый пароль в RDP-клиенте устарел, у Сидорова — вообще непонятно. И тут же всплывает вопрос посерьёзнее: а где вообще лежат пароли от сервисных учёток, от локального `adm.student` на всех ВМ, от учётки резервного копирования? В блокноте на рабочем столе? В Excel-файле «пароли.xlsx» на сетевой шаре? В голове у уволившегося коллеги?

Именно так и выглядит реальная боль: **секреты (пароли, ключи, токены) расползаются по файлам, чатам и головам, их никто не меняет годами, а когда сотрудник уходит — никто не знает, что он знал**. По статистике утечек (Verizon DBIR, отчёты по инцидентам) скомпрометированные учётные данные — один из главных векторов атак, и в РФ это регулярно подтверждают отчёты по инцидентам в банках и промышленности.

После этой главы ты будешь уметь: вести централизованное хранилище секретов (на стенде — на базе того, что уже есть), настроить ротацию паролей привилегированных учёток, разграничить доступ к секретам по ролям, объяснить разницу между «парольным менеджером для людей» и «хранилищем секретов для машин», и правильно отвечать на собеседовании про PAM (Privileged Access Management — управление привилегированным доступом).

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Разделим два разных зверя, которых постоянно путают.

**Парольный менеджер для людей** — это приложение (KeePassXC, Bitwarden, 1Password, «Менеджер паролей» в браузере), где сотрудник хранит свои личные пароли. Ключевое: **человек** открывает хранилище своим мастер-паролем и копирует нужный секрет руками.

**Хранилище секретов для машин (secrets manager)** — это сервис (HashiCorp Vault, «Секреты» в облаках, CyberArk, отечественные аналоги), где **приложение или скрипт** запрашивает секрет по API, получает его на время, а потом секрет автоматически отзывается/меняется. Ключевое: секрет **никогда не лежит в конфиге**, он выдаётся динамически.

На стенде L2 у нас нет Vault как отдельной ВМ (он появится в DevOps-треке и в уроке 102). Поэтому мы строим **учебное хранилище секретов на том, что уже есть**: файловый сервер FS01 + NTFS-права на группы + GPO + LAPS (проходили в уроке 23). Это честный «Vault для бедных», и он реально используется в компаниях до внедрения полноценного PAM.

### Как устроен типичный secrets manager

```text
   ┌──────────────┐   1. аутентификация (LDAP/Kerberos/токен)
   │  Клиент      │ ─────────────────────────────────────┐
   │ (скрипт,     │                                       ▼
   │  приложение) │                            ┌─────────────────────┐
   │              │   2. запрос секрета        │   Secrets Manager   │
   │              │ ─────────────────────────► │  (Vault / PAM)      │
   │              │                            │                     │
   │              │   3. секрет + TTL          │  ┌───────────────┐  │
   │              │ ◄───────────────────────── │  │ backend:      │  │
   └──────────────┘                            │  │ AD, БД, файлы │  │
                                               │  └───────────────┘  │
                                               │  ┌───────────────┐  │
                                               │  │ audit log     │  │
                                               │  └───────────────┘  │
                                               └─────────────────────┘
                                                        │
                                              4. ротация по расписанию
                                                        ▼
                                               ┌─────────────────────┐
                                               │  Целевая система    │
                                               │  (AD, FS01, БД)     │
                                               └─────────────────────┘
```

Ключевые понятия, которые надо знать наизусть:

- **TTL (time-to-live)** — сколько живёт выданный секрет. Через TTL он отзывается.
- **Lease (аренда)** — запись «кто, когда, какой секрет получил и до какого момента». По ней делается аудит.
- **Dynamic secrets** — секрет генерируется в момент запроса (например, временная учётка в AD на 1 час). На стенде мы это имитируем вручную.
- **Rotation (ротация)** — плановая смена пароля. Бывает по расписанию (раз в 90 дней) и по событию (увольнение, инцидент).
- **Break-glass (аварийный доступ)** — «запечатанный конверт» с паролем на случай, когда PAM недоступен. Хранится физически (сейф) или в отдельном изолированном хранилище.
- **PAM (Privileged Access Management)** — класс систем, которые управляют именно привилегированными учётками: `adm.student`, доменный администратор, сервисные учётки. Отличается от обычного менеджера паролей тем, что умеет **записывать сессии** (session recording), **выдавать доступ по заявке на время** (just-in-time access) и **автоматически ротировать** пароли.

### Где это живёт в нашей инфраструктуре

- **Люди** (ivanov, petrova, sidorov) — личные пароли, обычный парольный менеджер.
- **Привилегированные учётки** (`adm.student`, доменный админ) — PAM-зона, отдельное хранилище, ротация, break-glass.
- **Сервисные учётки** (учётка для бэкапа, для задач планировщика) — secrets manager, ротация по расписанию, никакого интерактивного входа.
- **Секреты приложений** (строки подключения к БД, API-токены) — secrets manager, выдача по API.

## 3. Аналогия из жизни

Представь ключницу в большой квартире. У каждого члена семьи — свой ключ от входной двери (личный пароль). Ключ от кладовки с инструментами (привилегированная учётка) висит не на общей доске, а в **запираемом ящике**, и открыть его можно только по заявке у старшего: «мне нужно на 2 часа починить кран». Старший записывает в журнал: «Вася, ключ от кладовки, 14:00–16:00, повод — кран». В 16:00 ключ возвращается, а если Вася не вернул — старший идёт и меняет замок (ротация). На случай, если старший заболел, в сейфе у нотариуса лежит **запечатанный конверт** с копией ключа (break-glass).

Аналогия перестаёт работать в одном месте: в жизни ключ можно скопировать и никто не узнает, а в цифровом мире копия секрета — это уже утечка, и её нельзя «вернуть в ящик». Поэтому в ИТ важна не только выдача, но и **аудит каждого обращения**.

## 4. Практика и команды

### 4.1. Посмотреть, кто сейчас в привилегированных группах AD

```powershell
Get-ADGroupMember -Identity "Domain Admins" | Select-Object Name, SamAccountName, objectClass
Get-ADGroupMember -Identity "Enterprise Admins" | Select-Object Name, SamAccountName
Get-ADGroupMember -Identity "Administrators" -Server DC01 | Select-Object Name
```

`Get-ADGroupMember` — из модуля ActiveDirectory (на DC01 он есть после установки роли AD DS). Смотрим: если в `Domain Admins` сидит сервисная учётка или учётка уволенного — это красный флаг. **Правило:** в `Domain Admins` должны быть только именные админские учётки, не сервисные и не пользовательские.

### 4.2. Найти учётки с «пароль не истекает»

```powershell
Get-ADUser -Filter {PasswordNeverExpires -eq $true} -Properties PasswordNeverExpires, LastLogonDate |
    Select-Object Name, SamAccountName, LastLogonDate
```

`PasswordNeverExpires` — флаг «пароль не истекает никогда». Легитимно он стоит только у сервисных учёток, и то лучше через **Managed Service Account** (gMSA), а не через обычную учётку с вечным паролем. У людей такого быть не должно.

### 4.3. Найти учётки, у которых пароль не менялся давно

```powershell
Get-ADUser -Filter {Enabled -eq $true} -Properties PasswordLastSet |
    Where-Object { $_.PasswordLastSet -lt (Get-Date).AddDays(-90) } |
    Select-Object Name, SamAccountName, PasswordLastSet
```

`PasswordLastSet` — дата последней смены. `AddDays(-90)` — «старше 90 дней». Это и есть кандидаты на ротацию.

### 4.4. Проверить LAPS (Local Administrator Password Solution)

LAPS уже проходили в уроке 23 — здесь напоминание, потому что это **базовый элемент управления секретами локальных админов**.

```powershell
# На DC01: расширенный атрибут LAPS в схеме
Get-ADObject -SearchBase (Get-ADRootDSE).SchemaNamingContext -Filter {Name -eq "ms-Mcs-AdmPwd"} |
    Select-Object Name, DistinguishedName

# На DC01: кто может читать пароль LAPS у конкретной ВМ
Get-ADComputer WIN11-CL01 -Properties ms-Mcs-AdmPwdExpirationTime |
    Select-Object Name, ms-Mcs-AdmPwdExpirationTime
```

`ms-Mcs-AdmPwd` — атрибут, где LAPS хранит пароль локального админа. `ms-Mcs-AdmPwdExpirationTime` — когда он истечёт и будет ротирован. Если атрибут пустой — LAPS на этой ВМ не работает, локальный админ `adm.student` живёт со статическим паролем `Lab#2026-vektor` (на стенде это допустимо, в бою — нет).

### 4.5. Создать защищённую папку для секретов на FS01

```powershell
# На FS01, от adm.student
New-Item -Path "C:\Secrets" -ItemType Directory
New-SmbShare -Name "Secrets" -Path "C:\Secrets" -FullAccess "VEKTOR\GG-IT" -ChangeAccess "VEKTOR\adm.student"
```

`New-SmbShare` — создаёт SMB-шару. `-FullAccess "VEKTOR\GG-IT"` — полный доступ только группе IT (в неё входят админы). `-ChangeAccess` — изменение для `adm.student`. **Важно:** SMB-права — это только «дверь», реальная защита — NTFS (следующий шаг).

### 4.6. Настроить NTFS-права на папку секретов

```powershell
# На FS01
$acl = Get-Acl "C:\Secrets"
$acl.SetAccessRuleProtection($true, $false)   # отключаем наследование
$acl.Access | ForEach-Object { $acl.RemoveAccessRule($_) | Out-Null }
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    "VEKTOR\GG-IT", "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
$acl.AddAccessRule($rule)
Set-Acl -Path "C:\Secrets" -AclObject $acl
```

`SetAccessRuleProtection($true, $false)` — отключает наследование и **не копирует** унаследованные правила. Дальше добавляем только `GG-IT`. Итог: даже если кто-то получит доступ к шаре `\\FS01\Secrets`, без членства в `GG-IT` он не прочитает файлы.

### 4.7. Создать файл секретов с шифрованием (KeePassXC)

KeePassXC — бесплатный кроссплатформенный менеджер паролей, ставится на WIN11-CL01. Файл `.kdbx` шифруется AES-256, мастер-пароль не хранится нигде.

```text
1. Скачать KeePassXC с официального сайта keepassxc.org (Windows installer).
2. Установить на WIN11-CL01.
3. Database → New Database → сохранить в \\FS01\Secrets\vektor.kdbx
4. Задать мастер-пароль (НЕ тот же, что доменный!).
5. Добавить записи: FS01-adm.student, DC01-adm.student, backup-svc.
```

Файл `.kdbx` можно безопасно хранить на шаре — без мастер-пароля он бесполезен. Мастер-пароль хранится **только в голове** у двух-трёх человек (принцип «две головы» — если один уйдёт, второй откроет).

### 4.8. Ротация пароля сервисной учётки через PowerShell

```powershell
# На DC01, от adm.student
$newPwd = ConvertTo-SecureString -String (Read-Host -AsSecureString "Новый пароль для backup-svc") -AsPlainText -Force
Set-ADAccountPassword -Identity "backup-svc" -NewPassword $newPwd -Reset
Set-ADUser -Identity "backup-svc" -PasswordNeverExpires $true
```

`Set-ADAccountPassword -Reset` — принудительная смена без знания старого (нужны права админа). `PasswordNeverExpires $true` — для сервисной учётки это нормально, потому что ротацию делает **процедура**, а не истечение срока. В идеале — gMSA, где пароль ротируется автоматически каждые 30 дней.

### 4.9. Проверить, кто читал файл секретов (аудит)

```powershell
# На FS01: включить аудит доступа к папке
$acl = Get-Acl "C:\Secrets"
$auditRule = New-Object System.Security.AccessControl.FileSystemAuditRule(
    "Everyone", "ReadData,WriteData", "ContainerInherit,ObjectInherit", "None", "Success,Failure")
$acl.AddAuditRule($auditRule)
Set-Acl -Path "C:\Secrets" -AclObject $acl

# Затем в Event Viewer → Security → фильтр Event ID 4663 (попытка доступа к объекту)
Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4663} -MaxEvents 20 |
    Select-Object TimeCreated, Message
```

`4663` — событие «попытка доступа к объекту». В `Message` будет, кто и что делал. Это и есть **аудит обращений к секретам** — без него PAM бесполезен.

### 4.10. Найти «забытые» секреты в конфигах (Linux)

```bash
# На UBU01: поиск подозрительных строк в конфигах
sudo grep -rIl -E "(password|passwd|secret|token)\s*=" /etc/ 2>/dev/null | head -20
```

`-r` — рекурсивно, `-I` — игнорировать бинарные файлы, `-l` — только имена файлов, `-E` — регулярка. Смотрим, где пароли лежат **в открытом виде**. На стенде это нормально для учебных сервисов, в бою — повод для тикета «перевести на secrets manager».

### 4.11. Проверить, что пароль не попал в историю PowerShell

```powershell
Get-Content (Get-PSReadLineOption).HistorySavePath | Select-String -Pattern "password|pwd|secret"
```

`HistorySavePath` — файл истории PSReadLine (по умолчанию `%APPDATA%\Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt`). Если в истории есть пароли — их надо срочно менять и чистить историю. **Правило:** пароли в командную строку не вводим, только через `Read-Host -AsSecureString` или интерактивный запрос.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов полностью, стенд L2 пройден до урока 75 включительно.
- DC01 (10.10.10.10) — контроллер домена `corp.vektor.lab`, роли AD DS, DNS, DHCP.
- FS01 (10.10.10.20) — в домене, шары `\\FS01\Obshchee`, `\\FS01\Buh`, `\\FS01\HR`.
- WIN11-CL01 (DHCP, домен) — рабочее место ivanov, есть RDP.
- UBU01 (10.10.10.30) — Ubuntu Server 24.04, SSH, `adm.student`.
- Учётки: `adm.student` (доменный админ), `ivanov`, `petrova`, `sidorov`; группы `GG-IT`, `GG-Buh`, `GG-HR`, `GG-Sklad`.
- LAPS настроен в уроке 23 (или, если нет — работаем с локальным `adm.student`).
- На WIN11-CL01 установлен KeePassXC (поставим в шаге 3).

### Снапшот

В VMware Workstation на каждой затрагиваемой ВМ (DC01, FS01, WIN11-CL01, UBU01) сделай снапшот с именем `before-l2-076`.

```powershell
# С хоста, для каждой ВМ
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-076
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-076
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-076
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-076
```

Для WIN11-CL01 ключ `-vp` обязателен — ВМ зашифрована из-за vTPM.

### Шаги

1. **На DC01: инвентаризация привилегированных учёток.** Открой PowerShell от `adm.student`, выполни:

    ```powershell
    Get-ADGroupMember -Identity "Domain Admins" | Select-Object Name, SamAccountName
    Get-ADGroupMember -Identity "Enterprise Admins" | Select-Object Name, SamAccountName
    Get-ADUser -Filter {PasswordNeverExpires -eq $true} -Properties PasswordNeverExpires |
        Select-Object Name, SamAccountName
    ```

    Ожидаемо: в `Domain Admins` — `adm.student` (и, возможно, `Administrator`). В списке «пароль не истекает» — `Administrator` и, если создавал, сервисные учётки. Запиши результат в `stand-log.md`.

2. **На DC01: найти учётки со старым паролем.**

    ```powershell
    Get-ADUser -Filter {Enabled -eq $true} -Properties PasswordLastSet |
        Where-Object { $_.PasswordLastSet -lt (Get-Date).AddDays(-90) } |
        Select-Object Name, SamAccountName, PasswordLastSet
    ```

    Ожидаемо: `Administrator` (если не менял) и, возможно, `ivanov`/`petrova` — если их пароли ставились в уроке 43 и не менялись. Это кандидаты на ротацию.

3. **На WIN11-CL01: установить KeePassXC.** Скачай установщик с `keepassxc.org` (бесплатно, open source). Установи. Создай базу `vektor.kdbx` с мастер-паролем, **отличным** от доменного (например, `Vektor-Kdbx-2026!` — учебный, в бою так нельзя). Сохрани базу в `C:\Users\ivanov\Documents\vektor.kdbx` (пока локально, на шару положим в шаге 5).

4. **На FS01: создать защищённую папку секретов.**

    ```powershell
    New-Item -Path "C:\Secrets" -ItemType Directory
    New-SmbShare -Name "Secrets" -Path "C:\Secrets" -FullAccess "VEKTOR\GG-IT" -ChangeAccess "VEKTOR\adm.student"
    ```

    Ожидаемо: шара `\\FS01\Secrets` видна, но прочитать её сможет только `GG-IT` и `adm.student`.

5. **На FS01: настроить NTFS-права (отключить наследование).**

    ```powershell
    $acl = Get-Acl "C:\Secrets"
    $acl.SetAccessRuleProtection($true, $false)
    $acl.Access | ForEach-Object { $acl.RemoveAccessRule($_) | Out-Null }
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        "VEKTOR\GG-IT", "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
    $acl.AddAccessRule($rule)
    Set-Acl -Path "C:\Secrets" -AclObject $acl
    Get-Acl "C:\Secrets" | Format-List
    ```

    Ожидаемо: в `Access` только `VEKTOR\GG-IT` с `FullControl`. Наследование отключено.

6. **На WIN11-CL01: положить базу KeePassXC на шару.** Скопируй `vektor.kdbx` в `\\FS01\Secrets\`. Проверь, что `ivanov` (не в `GG-IT`) **не может** открыть папку:

    ```powershell
    # От имени ivanov (не админа)
    Get-ChildItem "\\FS01\Secrets"
    ```

    Ожидаемо: `Access is denied`. Это и есть разграничение доступа.

7. **На DC01: включить аудит доступа к папке секретов.** Выполни на FS01:

    ```powershell
    $acl = Get-Acl "C:\Secrets"
    $auditRule = New-Object System.Security.AccessControl.FileSystemAuditRule(
        "Everyone", "ReadData,WriteData", "ContainerInherit,ObjectInherit", "None", "Success,Failure")
    $acl.AddAuditRule($auditRule)
    Set-Acl -Path "C:\Secrets" -AclObject $acl
    ```

    Затем на FS01 в `secpol.msc` → Local Policies → Audit Policy → Audit object access → включить Success и Failure (если ещё не включено). Ожидаемо: после открытия `vektor.kdbx` от `adm.student` в Event Viewer → Security появится событие 4663.

8. **На DC01: ротация пароля сервисной учётки.** Если сервисной учётки нет — создай учебную `backup-svc` (не в `Domain Admins`, только в `Backup Operators`):

    ```powershell
    New-ADUser -Name "backup-svc" -SamAccountName "backup-svc" -Enabled $true `
        -AccountPassword (ConvertTo-SecureString "Old-Backup-2025!" -AsPlainText -Force) `
        -PasswordNeverExpires $true
    Add-ADGroupMember -Identity "Backup Operators" -Members "backup-svc"
    ```

    Затем ротация:

    ```powershell
    $newPwd = ConvertTo-SecureString -String "New-Backup-2026!" -AsPlainText -Force
    Set-ADAccountPassword -Identity "backup-svc" -NewPassword $newPwd -Reset
    ```

    Ожидаемо: пароль сменён, `PasswordLastSet` обновился. Запиши новый пароль в KeePassXC (запись `backup-svc`).

9. **На UBU01: найти секреты в конфигах.**

    ```bash
    sudo grep -rIl -E "(password|passwd|secret|token)\s*=" /etc/ 2>/dev/null | head -20
    ```

    Ожидаемо: список файлов (примерно `/etc/ssh/sshd_config` — там `PasswordAuthentication`, это не секрет; возможно, конфиги учебных сервисов). Разбери каждый: где реальный секрет, где просто настройка.

10. **На WIN11-CL01: проверить историю PowerShell на утечки.**

    ```powershell
    Get-Content (Get-PSReadLineOption).HistorySavePath | Select-String -Pattern "password|pwd|secret"
    ```

    Ожидаемо: пусто или только команды без паролей. Если что-то нашлось — смени пароль и очисти историю (`Clear-History`, удалить файл истории).

11. **Записать в `stand-log.md`.** В `C:\Lab\vektor\stand-log.md` добавь блок:

    ```text
    ## L2-076 — Управление секретами
    - FS01: создана папка C:\Secrets, шара \\FS01\Secrets, NTFS только GG-IT
    - FS01: включён аудит доступа к C:\Secrets (Event ID 4663)
    - DC01: создана backup-svc (Backup Operators), пароль ротирован
    - WIN11-CL01: установлен KeePassXC, база vektor.kdbx на \\FS01\Secrets
    - UBU01: инвентаризация секретов в /etc (без изменений)
    ```

### Проверка

- [ ] `Get-ADGroupMember "Domain Admins"` показывает только именные админские учётки.
- [ ] `Get-ADUser -Filter {PasswordNeverExpires -eq $true}` — только `Administrator` и `backup-svc`.
- [ ] Шара `\\FS01\Secrets` доступна только `GG-IT` и `adm.student`.
- [ ] `ivanov` получает `Access is denied` при попытке открыть `\\FS01\Secrets`.
- [ ] В Event Viewer на FS01 есть событие 4663 после открытия `vektor.kdbx`.
- [ ] `backup-svc` имеет обновлённый `PasswordLastSet`.
- [ ] База `vektor.kdbx` открывается мастер-паролем, отличным от доменного.
- [ ] `stand-log.md` обновлён.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов Иван (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Открываю `\\FS01\Secrets` — "Отказано в доступе". Мне сказали, что там лежит база паролей для бухгалтерии. Раньше открывалось.»
> **Срочность:** Средняя

**Как воспроизвести поломку.** В шаге 5 мы отключили наследование и оставили только `GG-IT`. `ivanov` в `GG-IT` не входит — значит, доступа у него и не должно быть. «Раньше открывалось» — потому что до шага 5 наследование от `C:\` давало `Users` доступ на чтение. То есть поломка — это **не поломка, а корректная работа новой политики**, но пользователь этого не знает.

**Диагностика:**

1. Проверь членство: `Get-ADGroupMember "GG-IT"` — `ivanov` там нет.
2. Проверь ACL: `Get-Acl "C:\Secrets" | Format-List` — только `GG-IT`.
3. Проверь, что `ivanov` реально не должен иметь доступ: спроси у руководителя бухгалтерии, какие секреты нужны. Скорее всего, ему нужен **не весь** `Secrets`, а конкретная запись в KeePassXC (например, пароль от 1С-базы бухгалтерии).

**Решение.** Не давать `ivanov` доступ к `C:\Secrets` (там лежат пароли админов — это нарушение принципа наименьших привилегий). Вместо этого:

- Создать отдельную папку `C:\Secrets\Buh` с NTFS-правами `GG-Buh` (только для бухгалтерии).
- Положить туда отдельную базу `buh.kdbx` с паролями только бухгалтерских сервисов.
- Мастер-пароль от `buh.kdbx` знает руководитель бухгалтерии и `adm.student`.

```powershell
New-Item -Path "C:\Secrets\Buh" -ItemType Directory
$acl = Get-Acl "C:\Secrets\Buh"
$acl.SetAccessRuleProtection($true, $false)
$acl.Access | ForEach-Object { $acl.RemoveAccessRule($_) | Out-Null }
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    "VEKTOR\GG-Buh", "Modify", "ContainerInherit,ObjectInherit", "None", "Allow")
$acl.AddAccessRule($rule)
Set-Acl -Path "C:\Secrets\Buh" -AclObject $acl
```

**Ответ пользователю:** «Иван, доступ к общей папке секретов у тебя и не должен быть — там пароли администраторов. Для бухгалтерии мы сделали отдельную папку `\\FS01\Secrets\Buh` с базой паролей только для ваших сервисов. Мастер-пароль у руководителя бухгалтерии. Если нужен конкретный пароль — напиши, какой сервис, добавим запись.»

**Закрытие заявки:** категория «Права доступа», решение «Разграничение по группам, создана отдельная папка для GG-Buh», в `stand-log.md` — запись о новой папке.

### Что изменилось на стенде

- **FS01:** создана папка `C:\Secrets`, шара `\\FS01\Secrets` (доступ `GG-IT` + `adm.student`), NTFS только `GG-IT`, наследование отключено. Включён аудит доступа (Event ID 4663). Создана подпапка `C:\Secrets\Buh` (доступ `GG-Buh`).
- **DC01:** создана сервисная учётка `backup-svc` (группа `Backup Operators`, `PasswordNeverExpires`), пароль ротирован.
- **WIN11-CL01:** установлен KeePassXC, создана база `vektor.kdbx` (мастер-пароль учебный), положена на `\\FS01\Secrets`.
- **UBU01:** без изменений (только инвентаризация).
- **`stand-log.md`:** добавлен блок L2-076.

### Откат

В VMware Workstation на каждой ВМ: правый клик → Snapshots → `before-l2-076` → Revert. Или с хоста:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-076
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-076
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-076
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-076
```

После отката удали блок L2-076 из `stand-log.md` (или пометь как «откатано»).

## 6. Ошибки новичков и безопасность

1. **Хранить пароли в Excel/блокноте на сетевой шаре.** → Любой, у кого есть доступ к шаре, читает все пароли; файл попадает в бэкапы и в поисковый индекс. → Правильно: KeePassXC/Bitwarden с шифрованием, файл `.kdbx` на шаре с NTFS только для нужной группы.

2. **Один мастер-пароль на всех.** → Увольнение одного = компрометация всех. → Правильно: у каждого свой мастер-пароль, общий — только для break-glass в сейфе.

3. **Мастер-пароль = доменный пароль.** → Утечка одного = утечка обоих. → Правильно: разные пароли, разные политики.

4. **Сервисная учётка в `Domain Admins`.** → Компрометация сервиса = полный контроль над доменом. → Правильно: сервисная учётка только в `Backup Operators` или с делегированием на конкретный сервер.

5. **`PasswordNeverExpires` на пользовательских учётках.** → Пароль живёт годами, утекает, никто не замечает. → Правильно: только для сервисных, и то лучше gMSA.

6. **Пароли в истории PowerShell/Bash.** → Любой, кто получит доступ к профилю, прочитает пароли. → Правильно: `Read-Host -AsSecureString`, `Get-Credential`, чистить историю.

7. **Нет аудита доступа к секретам.** → Невозможно расследовать инцидент: кто читал пароли. → Правильно: включить аудит (Event ID 4663) и хранить логи (в уроке 91 — централизованные логи).

8. **Ротация «когда вспомним».** → Пароль живёт до увольнения сотрудника. → Правильно: расписание (90 дней для людей, 30 дней для сервисов), автоматизация.

### Безопасность

- **В боевой среде нельзя** хранить пароли в конфигах, скриптах, Git-репозиториях, тикетах, чатах. Даже «временно».
- **Нельзя** давать доступ к PAM-хранилищу «всем админам» — только тем, кому реально нужно, и по заявке.
- **Нельзя** использовать один мастер-пароль на команду — при увольнении придётся менять всё.
- **Break-glass** должен быть физически изолирован (сейф, конверт) и вскрытие должно фиксироваться.
- На стенде пароль `Lab#2026-vektor` — учебный. В бою такой пароль — грубейшее нарушение.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем secrets manager отличается от парольного менеджера?**

*Как спросят:* «Вот у нас есть KeePass, зачем нам Vault?»

*Ответ:* «Парольный менеджер — для людей: сотрудник открывает хранилище мастер-паролем и копирует пароль руками. Secrets manager — для машин: приложение запрашивает секрет по API, получает его на время (TTL), а потом секрет отзывается или ротируется автоматически. Vault умеет выдавать динамические секреты — например, временную учётку в AD на час, которая потом удаляется. KeePass так не умеет. На стенде я строил учебное хранилище на FS01: папка с NTFS только для GG-IT, база KeePassXC, аудит доступа через Event ID 4663. Это работает, но ротация там ручная — в Vault она автоматическая.»

*Что хочет услышать интервьюер:* понимание разницы «человек vs машина», TTL, динамических секретов, автоматической ротации.

*Красный флаг:* «Vault — это просто KeePass для серверов» (непонимание API и динамических секретов).

**Вопрос 2. Как вы управляете привилегированными учётками?**

*Как спросят:* «Что такое PAM и зачем он нужен?»

*Ответ:* «PAM — это класс систем для управления привилегированными учётками: доменный админ, локальный админ на серверах, сервисные учётки. Ключевые функции: выдача доступа по заявке на время (just-in-time), запись сессий (session recording), автоматическая ротация паролей, break-glass на случай отказа PAM. На стенде я делал базовый вариант: LAPS для локальных админов (пароль ротируется автоматически), отдельная папка секретов на FS01 с NTFS только для GG-IT, аудит доступа. В бою это был бы CyberArk, «Секреты» в облаке или отечественный аналог.»

*Что хочет услышать интервьюер:* понимание JIT, session recording, break-glass, LAPS.

*Красный флаг:* «Все админы в Domain Admins, так проще» (нарушение наименьших привилегий).

**Вопрос 3. Как настроить ротацию паролей?**

*Как спросят:* «Как часто менять пароли и как это автоматизировать?»

*Ответ:* «Для людей — по политике домена (например, 90 дней, но современные рекомендации NIST говорят, что частая смена без признаков компрометации не помогает, лучше длинные пароли + MFA). Для сервисных учёток — 30 дней, автоматически. Лучший вариант — gMSA (group Managed Service Account), где Windows сам ротирует пароль каждые 30 дней, и никто его не знает. Если gMSA нельзя — скрипт по расписанию: `Set-ADAccountPassword -Reset`, запись нового пароля в secrets manager, обновление конфига сервиса. На стенде я ротировал `backup-svc` вручную через PowerShell и записывал в KeePassXC.»

*Что хочет услышать интервьюер:* знание gMSA, понимание, что ротация должна быть автоматической, а не «когда вспомним».

*Красный флаг:* «Меняем пароли раз в год, этого достаточно» (не соответствует реалиям).

**Вопрос 4. Что такое break-glass и как его организовать?**

*Как спросят:* «Что делать, если PAM упал, а доступ к серверу нужен срочно?»

*Ответ:* «Break-glass — это аварийный доступ на случай отказа основной системы управления секретами. Организуется как «запечатанный конверт»: пароль от привилегированной учётки хранится физически (сейф) или в отдельном изолированном хранилище, доступ к которому есть у двух-трёх человек. Вскрытие фиксируется в журнале, после использования пароль немедленно ротируется. На стенде я бы сделал так: конверт с паролем `adm.student` в сейфе у руководителя IT, журнал вскрытий в `stand-log.md`, после вскрытия — смена пароля и запись в KeePassXC.»

*Что хочет услышать интервьюер:* понимание, что PAM — это единая точка отказа, и нужен план Б.

*Красный флаг:* «Break-glass не нужен, PAM же надёжный» (непонимание рисков).

**Вопрос 5. Как найти утёкшие секреты в инфраструктуре?**

*Как спросят:* «Как вы проверяете, что пароли не лежат в конфигах?»

*Ответ:* «Регулярный скан: на Linux — `grep -rIl -E "(password|secret|token)\s*=" /etc/`, на Windows — поиск по конфигам и скриптам, проверка истории PowerShell (`Get-PSReadLineOption).HistorySavePath`), проверка Git-репозиториев (git-secrets, trufflehog). Плюс инвентаризация учёток: `Get-ADUser -Filter {PasswordNeverExpires -eq $true}`, `Get-ADUser -Properties PasswordLastSet` с фильтром по дате. На стенде я находил секреты в `/etc/` на UBU01 и проверял историю PowerShell на WIN11-CL01.»

*Что хочет услышать интервьюер:* системный подход (скан + инвентаризация + аудит), а не «я посмотрел глазами».

*Красный флаг:* «У нас всё в порядке, мы проверяли год назад» (нет регулярности).

## 8. Источники (официальная документация)

- **HashiCorp Vault** — домен `developer.hashicorp.com`, раздел «Vault Documentation», поисковая фраза: `hashicorp vault dynamic secrets ttl`.
- **Microsoft Learn** — домен `learn.microsoft.com`, раздел «Group Managed Service Accounts», поисковая фраза: `group managed service account gmsa overview`.
- **Microsoft Learn** — домен `learn.microsoft.com`, раздел «Windows LAPS», поисковая фраза: `windows laps overview`.
- **KeePassXC** — домен `keepassxc.org`, раздел «Documentation», поисковая фраза: `keepassxc user guide database`.
- **NIST SP 800-63B** — домен `pages.nist.gov`, раздел «Digital Identity Guidelines», поисковая фраза: `nist 800-63b password rotation`.
- **MITRE ATT&CK** — домен `attack.mitre.org`, раздел «Credential Access», поисковая фраза: `mitre attack credential access techniques`.
- **CyberArk** — домен `docs.cyberark.com`, раздел «Privileged Access Management», поисковая фраза: `cyberark pam session recording` [ПРОВЕРИТЬ актуальность раздела].
- **Отечественные аналоги** — «Секреты» в Yandex Cloud (`yandex.cloud/ru/docs`), поисковая фраза: `yandex cloud lockbox secrets` [ПРОВЕРИТЬ доступность из РФ].
