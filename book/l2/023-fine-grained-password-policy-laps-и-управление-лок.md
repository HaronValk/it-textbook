# Fine-Grained Password Policy, LAPS и управление локальными администраторами

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, утро понедельника:

> **Пользователь:** Сидоров Алексей, склад
> **ВМ:** WIN10-CL02 (рабочее место petrova, но Сидоров сегодня подменяет её на этом ПК)
> **Что написал:** «Не могу войти под своей доменной учёткой — пишет, что пароль неверный. Пароль точно тот же, что в пятницу. Срочно, отгружаем заказы.»
> **Срочность:** Высокая

А через час — вторая:

> **Пользователь:** Иванов Иван, бухгалтерия
> **ВМ:** WIN11-CL01
> **Что написал:** «Забыл пароль от локального администратора на своём ноутбуке. Надо поставить обновление 1С, а без админа не могу. Подскажите пароль.»
> **Срочность:** Средняя

Обе заявки — про пароли, но это разные миры. Первая — про доменную учётку и политику паролей домена. Вторая — про локального администратора на рабочей станции, пароль которого по-хорошему не должен знать никто, включая самого пользователя. Именно здесь начинается L2-уровень: не «сбросить пароль и закрыть тикет», а понять, какая политика действует, почему именно она, и как сделать так, чтобы такие заявки не повторялись.

В реальной работе «Вектора» (и любой компании на AD) ты столкнёшься с тремя вещами постоянно: пароли доменных учёток с разными требованиями для разных групп, локальные администраторы на сотнях рабочих станций и вопрос «а какой пароль от локал-админа на этой машине?». Первое решается **Fine-Grained Password Policy (FGPP)** — тонкой политикой паролей для отдельных групп. Второе и третье — **LAPS** (Local Administrator Password Solution), механизмом, при котором у каждой машины свой уникальный пароль локального админа, хранящийся в AD и доступный только тем, кому разрешено. После этой главы ты будешь уметь: настраивать FGPP через ADSI Edit и проверять её через `Get-ADUserResultantPasswordPolicy`, разворачивать LAPS на домене и клиентах, читать пароль через `Get-LapsADPassword` (или `Get-AdmPwdPassword` для старой версии) и объяснять на собеседовании, зачем это всё нужно.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

### Политики паролей в AD: где они живут

В AD есть **Default Domain Policy** — GPO, которая задаёт парольную политику домена: минимальная длина, срок действия, история, сложность. Она применяется ко **всем** учёткам домена одинаково. Это ограничение встроено в архитектуру: параметры лежат в атрибутах объекта `domainDNS` (например, `minPwdLength`, `pwdHistoryLength`, `maxPwdAge`), и контроллер домена читает их при каждой смене пароля.

Проблема: бухгалтеру нужен пароль 12 символов и смена раз в 60 дней, а сервисной учётке — 24 символа и без смены. Default Domain Policy так не умеет.

**Fine-Grained Password Policy** — это отдельные объекты класса `msDS-PasswordSettings` в контейнере `CN=Password Settings Container,CN=System,DC=corp,DC=vektor,DC=lab`. Каждый объект содержит те же параметры (длина, история, срок, сложность, блокировка), плюс **приоритет** (`msDS-PasswordSettingsPrecedence`) и **привязку к субъектам** (`msDS-PSOAppliesTo` — пользователи или глобальные группы безопасности).

Схема работы:

```text
Пользователь меняет пароль
        │
        ▼
DC01 (эмулятор PDC) читает атрибуты домена (Default Domain Policy)
        │
        ├── есть ли PSO, привязанная к пользователю или его группам?
        │       │
        │       ├── да → берём PSO с НАИМЕНЬШИМ precedence
        │       │        (число меньше = приоритет выше)
        │       │
        │       └── нет → применяем Default Domain Policy
        │
        ▼
Проверка длины / истории / сложности / срока
```

Важные детали:
- **Приоритет:** чем меньше число в `msDS-PasswordSettingsPrecedence`, тем выше приоритет. Если у пользователя две PSO, побеждает та, у которой число меньше.
- **Применение:** PSO применяется к пользователю или к **глобальной** группе безопасности (не Universal, не Domain Local). Вложенность групп учитывается.
- **Результат:** политика применяется при следующей смене пароля. Уже установленный пароль не пересчитывается.
- **Редактирование:** оснастки «Политики паролей» в ADUC нет. Настраивается через **ADSI Edit** (`adsiedit.msc`) или PowerShell-модуль `ActiveDirectory` (командлеты `New-ADFineGrainedPasswordPolicy`, `Add-ADFineGrainedPasswordPolicySubject`).

### LAPS: зачем и как

**LAPS (Local Administrator Password Solution)** решает классическую проблему: у всех рабочих станций один и тот же пароль локального админа (потому что ставили с одного образа), его знают все сисадмины, и утечка одного пароля = компрометация всего парка.

LAPS делает так:
1. На каждой машине есть локальная учётка (по умолчанию `Administrator`, но можно указать другую).
2. Агент LAPS (или встроенный клиент в Windows 11 / Server 2022+) генерирует **уникальный случайный пароль** и меняет его по расписанию.
3. Пароль сохраняется в **AD** в атрибутах объекта компьютера: `ms-Mcs-AdmPwd` (старая версия, Windows LAPS) или `msLAPS-Password` (новая, Windows LAPS, встроенная в Windows 11 22H2+ и Server 2022+).
4. Доступ к атрибуту — только у тех, кому выдано право `Read` через ACL на объекте компьютера (обычно группа `GG-IT` или отдельная `LAPS-Readers`).
5. Админ читает пароль через PowerShell или LAPS UI, заходит, делает работу, пароль меняется по расписанию.

Две версии, которые надо различать:

| | Legacy LAPS (Microsoft LAPS) | Windows LAPS (встроенная) |
|---|---|---|
| Появилась | 2015, отдельный MSI | Windows 11 22H2+, Server 2022+ |
| Атрибуты AD | `ms-Mcs-AdmPwd`, `ms-Mcs-AdmPwdExpirationTime` | `msLAPS-Password`, `msLAPS-PasswordExpirationTime` |
| Расширение схемы | обязательно | обязательно (или Windows LAPS с шифрованием) |
| Командлеты | `Get-AdmPwdPassword`, `Reset-AdmPwdPassword` | `Get-LapsADPassword`, `Reset-LapsADPassword` |
| GPO | шаблон LAPS.admx | встроенный в Windows |
| Где хранится | AD | AD или Azure AD (Entra ID) |

На стенде «Вектора» логично использовать **Windows LAPS** — она уже встроена в Windows 11 и Server 2022, не надо ставить MSI. Но схему AD всё равно надо расширить (это делает `Update-LapsADSchema` на DC01).

### Управление локальными администраторами

Помимо LAPS есть ещё два механизма, которые надо знать:
- **Групповые политики** (`Computer Configuration → Preferences → Local Users and Groups` или `Restricted Groups`) — можно добавить/удалить членов локальной группы `Administrators` централизованно.
- **Локальная группа `Administrators`** — по умолчанию в неё входят локальный `Administrator` и (после ввода в домен) `VEKTOR\Domain Admins`. Доменные админы — это плохо для рабочих станций: если ноутбук украдут, доменный админ-пароль даст доступ ко всему домену. Правильно — **убрать Domain Admins из локальных админов** и добавить отдельную группу `GG-IT` (или `GG-Workstation-Admins`).

## 3. Аналогия из жизни

Представь многоквартирный дом. **Default Domain Policy** — это общий домофон: один код на весь подъезд, знают все жильцы, меняют раз в год по решению УК. **FGPP** — это отдельные замки на квартирах: у бухгалтера с сейфом код посложнее и меняется чаще, у сторожа-вахтёра — попроще, но у каждого свой. **LAPS** — это сейф с ключом от служебного помещения: ключ один, лежит в опечатанном конверте у управдома, и каждый раз, когда кто-то им воспользовался, конверт меняют. А **управление локальными администраторами** — это список тех, кому выдали мастер-ключ от всех служебных помещений: если такой список не вести, ключ окажется у половины жильцов.

Аналогия ломается в одном месте: в реальном AD приоритет PSO решается числом, а не «важностью жильца», и одна и та же группа может быть привязана к нескольким PSO — тут уже начинается арифметика, а не здравый смысл.

## 4. Практика и команды

Все команды — на **DC01** (10.10.10.10, Windows Server 2022, домен `corp.vektor.lab`), если не указано иное. Модуль `ActiveDirectory` уже стоит (ставился вместе с ролью AD DS в L1 №42).

### 4.1. Посмотреть текущую доменную политику

```powershell
Get-ADDefaultDomainPasswordPolicy
```

Вывод примерно:

```text
ComplexityEnabled           : True
DistinguishedName           : DC=corp,DC=vektor,DC=lab
LockoutDuration             : 00:30:00
LockoutObservationWindow    : 00:30:00
LockoutThreshold            : 0
MaxPasswordAge              : 42.00:00:00
MinPasswordAge              : 1.00:00:00
MinPasswordLength           : 7
PasswordHistoryCount        : 24
ReversibleEncryptionEnabled : False
```

Смотрим: `MinPasswordLength`, `MaxPasswordAge`, `LockoutThreshold`. Если `LockoutThreshold = 0` — блокировки нет, это типичная ошибка после установки домена. На стенде «Вектора» в L1 №42–45 её, скорее всего, не меняли — проверь.

### 4.2. Создать FGPP для группы GG-Buh

```powershell
New-ADFineGrainedPasswordPolicy `
  -Name "PSO-Buh-Strong" `
  -Precedence 10 `
  -MinPasswordLength 14 `
  -PasswordHistoryCount 24 `
  -MaxPasswordAge "60.00:00:00" `
  -MinPasswordAge "1.00:00:00" `
  -ComplexityEnabled $true `
  -LockoutThreshold 5 `
  -LockoutDuration "00:30:00" `
  -LockoutObservationWindow "00:30:00" `
  -Description "Усиленная политика для бухгалтерии"
```

Ключи: `-Precedence` — приоритет (меньше = важнее), `-MinPasswordLength` — длина, `-MaxPasswordAge` — срок в формате `дни.часы:минуты:секунды`, `-LockoutThreshold` — число неудачных попыток до блокировки.

### 4.3. Привязать PSO к группе

```powershell
Add-ADFineGrainedPasswordPolicySubject `
  -Identity "PSO-Buh-Strong" `
  -Subjects "GG-Buh"
```

`-Subjects` принимает пользователя или **глобальную** группу. Domain Local и Universal не подойдут — это частая ошибка.

### 4.4. Проверить, какая политика реально применится

```powershell
Get-ADUserResultantPasswordPolicy -Identity ivanov
```

Вывод примерно:

```text
AppliesTo                   : CN=GG-Buh,OU=Бухгалтерия,OU=Company,DC=corp,DC=vektor,DC=lab
ComplexityEnabled           : True
DistinguishedName           : CN=PSO-Buh-Strong,CN=Password Settings Container,CN=System,DC=corp,DC=vektor,DC=lab
MaxPasswordAge              : 60.00:00:00
MinPasswordLength           : 14
Precedence                  : 10
...
```

Если команда вернула пусто — PSO не привязана или пользователь не входит в группу. Если вернула ошибку «Cannot find an object with identity» — проверь, что ivanov существует (он есть с L1 №43).

### 4.5. Посмотреть все PSO в домене

```powershell
Get-ADFineGrainedPasswordPolicy -Filter *
```

Или через ADSI Edit: `adsiedit.msc` → `Default naming context [DC01.corp.vektor.lab]` → `DC=corp,DC=vektor,DC=lab` → `CN=System` → `CN=Password Settings Container`. Здесь видно все объекты `msDS-PasswordSettings`.

### 4.6. Расширить схему AD под Windows LAPS

```powershell
Update-LapsADSchema
```

Команда есть на DC01 с Windows Server 2022 (встроенный модуль `LAPS`). Запускается один раз на домене, требует прав `Schema Admins` (у `adm.student` они есть как у доменного админа). После выполнения в схеме появляются атрибуты `msLAPS-*`. Проверить:

```powershell
Get-ADObject -SearchBase (Get-ADRootDSE).SchemaNamingContext `
  -Filter 'Name -like "msLAPS-*"' | Select-Object Name
```

### 4.7. Выдать группе GG-IT право читать LAPS-пароли

```powershell
Set-LapsADReadPasswordPermission `
  -Identity "OU=Компьютеры,OU=Company,DC=corp,DC=vektor,DC=lab" `
  -AllowedPrincipals "GG-IT"
```

`-Identity` — OU или конкретный компьютер, `-AllowedPrincipals` — группа или пользователь. Право даётся на чтение атрибута `msLAPS-Password` через ACL.

### 4.8. Настроить LAPS через GPO

На DC01 в `gpmc.msc` создай GPO `GPO-LAPS-Workstations` и привяжи к OU `Компьютеры`. Внутри:

```text
Computer Configuration
  → Administrative Templates
    → System
      → LAPS
        → Enable password backup for DSEs: Enabled
        → Password Settings:
            Password Length: 20
            Password Complexity: Large letters + small letters + numbers + specials
            Password Age (Days): 30
        → Name of administrator account to manage: (пусто = встроенный Administrator)
        → Configure authorized password decryptors: (пусто)
```

`Enable password backup for DSEs` — ключевой параметр, без него пароль не пишется в AD. `Password Age` — через сколько дней пароль сменится автоматически.

### 4.9. Прочитать LAPS-пароль с DC01

```powershell
Get-LapsADPassword -Identity WIN11-CL01 -AsPlainText
```

Вывод примерно:

```text
ComputerName        : WIN11-CL01
DistinguishedName   : CN=WIN11-CL01,OU=Компьютеры,OU=Company,DC=corp,DC=vektor,DC=lab
Account             : Administrator
Password            : <20-символьный пароль>
PasswordUpdateTime  : 12.05.2026 9:14:22
ExpirationTimestamp : 11.06.2026 9:14:22
Source              : EncryptedPassword
DecryptionStatus    : Success
AuthorizedDecryptor : CORP\GG-IT
```

`-AsPlainText` — иначе вернёт зашифрованный blob. `Source` показывает, откуда взят пароль (AD или локально). `AuthorizedDecryptor` — через какую группу получен доступ.

### 4.10. Принудительно сменить LAPS-пароль

```powershell
Reset-LapsADPassword -Identity WIN11-CL01
```

Полезно, когда пароль «засветился» (например, ты его ввёл при коллеге). На клиенте пароль сменится при следующем применении GPO (обычно в течение 90 минут + случайный разброс).

### 4.11. Убрать Domain Admins из локальных администраторов через GPO

В GPO `GPO-LAPS-Workstations` (или отдельной `GPO-Local-Admins`):

```text
Computer Configuration
  → Preferences
    → Control Panel Settings
      → Local Users and Groups
        → New → Local Group
          Group name: Administrators (built-in)
          Action: Update
          Delete all member users: (не ставить)
          Members:
            - VEKTOR\GG-IT (Add)
            - Administrator (Add, local)
          Remove current user from group: (не ставить)
```

Или через **Restricted Groups** (`Computer Configuration → Windows Settings → Security Settings → Restricted Groups`): добавить `Administrators`, в `Members` — `VEKTOR\GG-IT`, в `Member Of` — пусто. Restricted Groups жёстче: он **затирает** всех, кого нет в списке, включая `Domain Admins`. Это то, что нужно.

### 4.12. Проверить членство локальных админов на клиенте

На WIN11-CL01 (под учёткой с правами):

```powershell
net localgroup Administrators
```

Вывод примерно:

```text
Alias name     Administrators
Comment        Administrators have complete and unrestricted access to the computer/domain

Members
-------------------------------------------------------------------------------
Administrator
VEKTOR\GG-IT
VEKTOR\Domain Admins
The command completed successfully.
```

Если `Domain Admins` всё ещё в списке — GPO не применилась или применилась не та. Проверь `gpresult /r` и `gpupdate /force`.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- **DC01** (10.10.10.10, Windows Server 2022): домен `corp.vektor.lab` развёрнут (L1 №42), OU `Company` с подразделениями `Бухгалтерия`, `HR`, `Склад`, `IT`, `Компьютеры`, `Серверы` (L1 №43), группы `GG-Buh`, `GG-HR`, `GG-Sklad`, `GG-IT` (L1 №43), пользователи `ivanov`, `petrova`, `sidorov` (L1 №43). Роль AD DS, DNS. Модуль `ActiveDirectory` установлен.
- **DC02** (10.10.10.11): второй контроллер домена (L2 №17), репликация работает.
- **WIN11-CL01** (DHCP, ~10.10.10.100–150): Windows 11, введена в домен (L1 №44), вход доменной учёткой `ivanov`. Локальный админ `adm.student` есть.
- **WIN10-CL02** (DHCP): Windows 10 LTSC, введена в домен, вход `petrova`.
- **FS01** (10.10.10.20): файловый сервер, в домене (L1 №46). Не трогаем, но помним, что он тоже в OU `Серверы`.
- **UBU01** (10.10.10.30): Linux, не участвует.
- Все ВМ включены, сеть VMnet8 работает, DNS у клиентов — 10.10.10.10.

### Снапшот

На хосте, при выключенных ВМ (или через `vmrun` с работающими):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-023
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC02\DC02.vmx" before-l2-023
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-023
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-023
```

`-vp` для WIN11-CL01 обязателен — ВМ зашифрована из-за vTPM. Синтаксис `-vp` [ПРОВЕРИТЬ в твоей версии VMware Workstation].

### Шаги

1. **На DC01** открой PowerShell от имени администратора (`adm.student`). Проверь текущую доменную политику:

    ```powershell
    Get-ADDefaultDomainPasswordPolicy | Format-List MinPasswordLength, MaxPasswordAge, LockoutThreshold
    ```

    Ожидаемо: `MinPasswordLength` = 7, `MaxPasswordAge` = 42 дня, `LockoutThreshold` = 0 (или иное — запиши в журнал).

2. **На DC01** создай FGPP для бухгалтерии:

    ```powershell
    New-ADFineGrainedPasswordPolicy -Name "PSO-Buh-Strong" -Precedence 10 `
      -MinPasswordLength 14 -PasswordHistoryCount 24 `
      -MaxPasswordAge "60.00:00:00" -MinPasswordAge "1.00:00:00" `
      -ComplexityEnabled $true -LockoutThreshold 5 `
      -LockoutDuration "00:30:00" -LockoutObservationWindow "00:30:00"
    ```

    Ожидаемо: команда отработает без ошибок, объект создан в `CN=Password Settings Container`.

3. **На DC01** привяжи PSO к группе `GG-Buh`:

    ```powershell
    Add-ADFineGrainedPasswordPolicySubject -Identity "PSO-Buh-Strong" -Subjects "GG-Buh"
    ```

    Ожидаемо: без вывода. Если ошибка «The specified account name is not valid» — проверь, что `GG-Buh` — глобальная группа.

4. **На DC01** проверь, что политика применится к ivanov:

    ```powershell
    Get-ADUserResultantPasswordPolicy -Identity ivanov | Format-List Name, Precedence, MinPasswordLength, MaxPasswordAge
    ```

    Ожидаемо: `Name = PSO-Buh-Strong`, `Precedence = 10`, `MinPasswordLength = 14`, `MaxPasswordAge = 60.00:00:00`.

5. **На DC01** проверь, что к petrova (HR) PSO не применяется:

    ```powershell
    Get-ADUserResultantPasswordPolicy -Identity petrova
    ```

    Ожидаемо: пусто (или ошибка «Cannot find an object» — тогда проверь, что petrova в домене; она есть с L1 №43). Значит, для неё действует Default Domain Policy.

6. **На DC01** расширь схему под Windows LAPS:

    ```powershell
    Update-LapsADSchema
    ```

    Ожидаемо: предупреждение о необратимости, затем «The schema has been successfully updated» [ПРОВЕРИТЬ формулировку в твоей версии]. После — проверь:

    ```powershell
    Get-ADObject -SearchBase (Get-ADRootDSE).SchemaNamingContext -Filter 'Name -like "msLAPS-*"' | Select-Object Name
    ```

    Ожидаемо: список атрибутов `msLAPS-Password`, `msLAPS-PasswordExpirationTime` и др.

7. **На DC01** выдай `GG-IT` право читать LAPS-пароли на OU `Компьютеры`:

    ```powershell
    Set-LapsADReadPasswordPermission -Identity "OU=Компьютеры,OU=Company,DC=corp,DC=vektor,DC=lab" -AllowedPrincipals "GG-IT"
    ```

    Ожидаемо: без вывода. Проверь ACL:

    ```powershell
    (Get-Acl "AD:OU=Компьютеры,OU=Company,DC=corp,DC=vektor,DC=lab").Access | Where-Object {$_.IdentityReference -like "*GG-IT*"}
    ```

    Ожидаемо: запись с `ReadProperty` для `GG-IT`.

8. **На DC01** создай GPO `GPO-LAPS-Workstations` и привяжи к OU `Компьютеры`:

    ```powershell
    New-GPO -Name "GPO-LAPS-Workstations"
    New-GPLink -Name "GPO-LAPS-Workstations" -Target "OU=Компьютеры,OU=Company,DC=corp,DC=vektor,DC=lab"
    ```

    Ожидаемо: GPO создана и привязана. Дальше настрой параметры через `gpmc.msc` (см. п. 4.8): `Enable password backup for DSEs = Enabled`, `Password Length = 20`, `Password Age = 30`.

9. **На WIN11-CL01** обнови политики и проверь, что LAPS-клиент активен:

    ```powershell
    gpupdate /force
    Get-LapsAADPassword -Identity WIN11-CL01 -AsPlainText
    ```

    Ожидаемо: `gpupdate` применит GPO. `Get-LapsAADPassword` — это для Entra ID, на стенде без облака вернёт ошибку; используй `Get-LapsADPassword` с DC01 (шаг 10). На клиенте проверь, что служба LAPS работает:

    ```powershell
    Get-Service LAPS
    ```

    Ожидаемо: `Status = Running` [ПРОВЕРИТЬ имя службы в твоей версии Windows 11].

10. **На DC01** прочитай LAPS-пароль WIN11-CL01:

    ```powershell
    Get-LapsADPassword -Identity WIN11-CL01 -AsPlainText
    ```

    Ожидаемо: `Password` — 20-символьная строка, `Account = Administrator`, `AuthorizedDecryptor = CORP\GG-IT`. Если `DecryptionStatus = Failure` — проверь шаг 7 (права) и шаг 9 (клиент записал пароль).

11. **На WIN11-CL01** проверь локальных админов:

    ```powershell
    net localgroup Administrators
    ```

    Ожидаемо: `Administrator`, `VEKTOR\GG-IT`, `VEKTOR\Domain Admins`. Пока `Domain Admins` есть — это нормально, уберём в шаге 12.

12. **На DC01** настрой Restricted Groups в GPO `GPO-LAPS-Workstations` (см. п. 4.11): `Administrators` → `Members = VEKTOR\GG-IT, Administrator`. На WIN11-CL01:

    ```powershell
    gpupdate /force
    net localgroup Administrators
    ```

    Ожидаемо: `VEKTOR\Domain Admins` исчез, остались `Administrator` и `VEKTOR\GG-IT`.

13. **На WIN11-CL01** проверь, что `ivanov` (не в GG-IT) не может прочитать LAPS-пароль. Выйди из сессии `adm.student`, войди как `ivanov`, открой PowerShell:

    ```powershell
    Get-LapsADPassword -Identity WIN11-CL01 -AsPlainText
    ```

    Ожидаемо: ошибка доступа (`Access is denied` или `DecryptionStatus = Failure`). Это и есть цель LAPS.

14. **На DC01** запиши в журнал `C:\Lab\vektor\stand-log.md`:

    ```text
    ## L2 №23 — FGPP, LAPS, локальные админы
    - Создана PSO-Buh-Strong (precedence 10, длина 14, срок 60 дней), привязана к GG-Buh
    - Схема AD расширена под Windows LAPS (Update-LapsADSchema)
    - GG-IT получила право чтения LAPS-паролей на OU Компьютеры
    - GPO-LAPS-Workstations: LAPS включён, длина 20, срок 30 дней
    - Restricted Groups: Domain Admins убраны из локальных админов WIN11-CL01
    ```

### Проверка

- [ ] `Get-ADFineGrainedPasswordPolicy -Filter *` показывает `PSO-Buh-Strong`.
- [ ] `Get-ADUserResultantPasswordPolicy -Identity ivanov` возвращает `PSO-Buh-Strong`.
- [ ] `Get-ADUserResultantPasswordPolicy -Identity petrova` возвращает пусто.
- [ ] `Get-ADObject -Filter 'Name -like "msLAPS-*"'` в схеме показывает атрибуты LAPS.
- [ ] `Get-LapsADPassword -Identity WIN11-CL01 -AsPlainText` на DC01 под `adm.student` возвращает пароль.
- [ ] Тот же командлет под `ivanov` на WIN11-CL01 возвращает ошибку доступа.
- [ ] `net localgroup Administrators` на WIN11-CL01 не содержит `VEKTOR\Domain Admins`.
- [ ] В `stand-log.md` записаны все изменения.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов Иван, бухгалтерия
> **ВМ:** WIN11-CL01
> **Что написал:** «Пытаюсь сменить пароль — пишет, что новый пароль не соответствует требованиям, хотя я ввожу 10 символов с цифрами и заглавными. Раньше 8 хватало. Что случилось?»
> **Срочность:** Средняя

**Как воспроизвести поломку.** На DC01 (под `adm.student`) привяжи к `GG-Buh` ещё одну PSO с более высоким приоритетом (меньшим числом) и длиной 16:

```powershell
New-ADFineGrainedPasswordPolicy -Name "PSO-Buh-Test" -Precedence 5 `
  -MinPasswordLength 16 -PasswordHistoryCount 24 `
  -MaxPasswordAge "60.00:00:00" -MinPasswordAge "1.00:00:00" `
  -ComplexityEnabled $true
Add-ADFineGrainedPasswordPolicySubject -Identity "PSO-Buh-Test" -Subjects "GG-Buh"
```

Теперь у `ivanov` две PSO: `PSO-Buh-Strong` (precedence 10, длина 14) и `PSO-Buh-Test` (precedence 5, длина 16). Побеждает та, у которой число меньше, — то есть 16. Пользователь вводит 10 символов — не проходит.

**Диагностика.**

1. На DC01: `Get-ADUserResultantPasswordPolicy -Identity ivanov` — видим `PSO-Buh-Test`, `MinPasswordLength = 16`.
2. `Get-ADFineGrainedPasswordPolicy -Filter * | Format-Table Name, Precedence, MinPasswordLength` — видим обе PSO, у `PSO-Buh-Test` precedence 5.
3. Смотрим, кто привязан: `Get-ADFineGrainedPasswordPolicySubject -Identity "PSO-Buh-Test"` — `GG-Buh`.
4. Понимаем: кто-то (в учебном сценарии — «коллега») создал тестовую PSO и забыл удалить.

**Решение.** Удалить тестовую PSO:

```powershell
Remove-ADFineGrainedPasswordPolicy -Identity "PSO-Buh-Test" -Confirm:$false
```

Проверить: `Get-ADUserResultantPasswordPolicy -Identity ivanov` снова возвращает `PSO-Buh-Strong` с длиной 14.

**Ответ пользователю:** «Иван, добрый день. Причина — временная тестовая политика паролей, которая перекрывала основную. Удалил, теперь действует прежнее требование: 14 символов. Попробуйте сменить пароль ещё раз, если не получится — напишите, посмотрю вместе с вами».

**Закрытие заявки.** Категория «AD / Пароли», решение «Удалена конфликтующая FGPP», время — 15 минут. В журнал: «Обнаружена и удалена PSO-Buh-Test (precedence 5), перекрывавшая PSO-Buh-Strong».

### Что изменилось на стенде

- **DC01:** создана FGPP `PSO-Buh-Strong` (precedence 10, длина 14, срок 60 дней, история 24, блокировка 5/30 мин), привязана к `GG-Buh`. Схема AD расширена под Windows LAPS. Группе `GG-IT` выдано право чтения LAPS-паролей на OU `Компьютеры`. Создана GPO `GPO-LAPS-Workstations`, привязана к OU `Компьютеры`, внутри: LAPS включён (длина 20, срок 30 дней), Restricted Groups для `Administrators` (`VEKTOR\GG-IT`, `Administrator`).
- **WIN11-CL01:** применены GPO, LAPS-клиент записал пароль в AD, `Domain Admins` удалены из локальных админов.
- **WIN10-CL02:** GPO применится при следующем `gpupdate` (в лабораторной не трогали, но политика на OU уже действует).
- **DC02:** репликация схемы и PSO (проверить `repadmin /replsummary`).
- **stand-log.md:** запись по уроку.

### Откат

Выключи ВМ и восстанови снапшоты:

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\DC01\DC01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-023
vmrun -T ws start "C:\Lab\vektor\VMs\DC01\DC01.vmx"
```

Аналогично для DC02, WIN11-CL01 (с `-vp`), WIN10-CL02. **Важно:** откат схемы AD снапшотом — грубый приём, в боевой среде так нельзя (схема реплицируется, откат одного DC ломает репликацию). На стенде допустимо, потому что DC02 тоже откатывается.

## 6. Ошибки новичков и безопасность

1. **Привязка PSO к Domain Local или Universal группе.** → PSO не применится, `Get-ADUserResultantPasswordPolicy` вернёт пусто. → Привязывай только к глобальным группам безопасности или пользователям.

2. **Забыть про precedence.** → Две PSO на одну группу, побеждает та, у которой число меньше, а не та, что создана позже. → Всегда проверяй `Get-ADFineGrainedPasswordPolicy -Filter * | Format-Table Name, Precedence` перед созданием новой.

3. **Ждать, что FGPP применится к существующему паролю.** → Политика срабатывает только при следующей смене. → В заявке пиши «пароль нужно сменить, чтобы применились новые требования».

4. **Расширять схему AD без бэкапа.** → `Update-LapsADSchema` необратим. → Перед запуском — снапшот DC01 и DC02, а в боевой среде — System State backup (L1 №48).

5. **Давать право чтения LAPS-паролей группе `Domain Users`.** → Любой пользователь прочитает пароль локального админа любой машины. → Только `GG-IT` или отдельная `LAPS-Readers`, и только на OU `Компьютеры`, не на весь домен.

6. **Оставлять `Domain Admins` в локальных админах.** → Кража ноутбука = компрометация домена. → Restricted Groups с явным списком `VEKTOR\GG-IT` + локальный `Administrator`.

7. **Хранить LAPS-пароль в тикете или в чате.** → Пароль «засветился», LAPS теряет смысл. → Прочитал, использовал, `Reset-LapsADPassword`, нигде не записал.

8. **Ставить LAPS MSI на Windows 11 22H2+.** → Конфликт со встроенным клиентом. → На Windows 11 22H2+ и Server 2022+ используй встроенный Windows LAPS, MSI — только для старых ОС.

### Безопасность

В боевой среде **нельзя**: давать право чтения LAPS-паролей широкой группе; хранить пароли в текстовых файлах на файловом сервере; использовать один и тот же пароль локального админа на всех машинах (это ровно то, что LAPS устраняет); отключать LAPS «потому что неудобно». На стенде «Вектора» пароль `Lab#2026-vektor` — учебный, в реальной работе такой пароль недопустим. Права `Schema Admins` и `Domain Admins` в боевой среде выдаются на время операции и отзываются сразу после (подробнее — L2 №25).

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем Fine-Grained Password Policy отличается от Default Domain Policy?»**

Ответ: «Default Domain Policy — одна на весь домен, задаёт параметры в атрибутах объекта домена. FGPP — отдельные объекты `msDS-PasswordSettings` в контейнере Password Settings Container, привязываются к пользователям или глобальным группам и имеют приоритет. Если у пользователя несколько PSO, побеждает та, у которой меньше число precedence. На стенде я настраивал PSO для бухгалтерии: длина 14, срок 60 дней, приоритет 10 — и проверял через `Get-ADUserResultantPasswordPolicy`, что она применяется к ivanov и не применяется к petrova».

Что хочет услышать интервьюер: понимание, что FGPP — не GPO, а объекты в AD; знание precedence; умение проверить результат.

Красный флаг: «FGPP настраивается в ADUC» (нет, только ADSI Edit или PowerShell).

**Вопрос 2. «Зачем нужен LAPS и как он работает?»**

Ответ: «LAPS решает проблему одинакового пароля локального админа на всех машинах. Агент на каждой машине генерирует уникальный случайный пароль, меняет его по расписанию и пишет в AD в атрибут объекта компьютера — `msLAPS-Password` в новой версии или `ms-Mcs-AdmPwd` в старой. Читать атрибут могут только те, кому выдано право через ACL. Админ читает пароль через `Get-LapsADPassword`, заходит, работает, при необходимости делает `Reset-LapsADPassword`. На стенде я разворачивал Windows LAPS: расширял схему, настраивал GPO, выдавал право GG-IT и проверял, что ivanov пароль прочитать не может».

Что хочет услышать: понимание, что пароль уникален на каждой машине, хранится в AD, доступ по ACL.

Красный флаг: «LAPS хранит пароли в файле на сервере» (нет, в AD).

**Вопрос 3. «Как убрать Domain Admins из локальных администраторов рабочих станций?»**

Ответ: «Через GPO: либо Restricted Groups — жёстко задаёт список членов и затирает всех остальных, либо Preferences → Local Users and Groups — мягче, добавляет/удаляет конкретных. Я использовал Restricted Groups: в GPO на OU Компьютеры задал Members = VEKTOR\GG-IT и локальный Administrator. После `gpupdate /force` на клиенте `net localgroup Administrators` показывает только эти две записи. Доменные админы остаются в локальных админах только на контроллерах домена, где это необходимо».

Что хочет услышать: знание обоих механизмов, понимание разницы, умение проверить.

Красный флаг: «Просто удалил Domain Admins руками на каждой машине» (не масштабируется).

**Вопрос 4. «Что делать, если пользователь не может сменить пароль, хотя вводит корректный?»**

Ответ: «Сначала смотрю, какая политика реально применяется: `Get-ADUserResultantPasswordPolicy`. Если возвращает PSO — проверяю её параметры и precedence. Если пусто — смотрю Default Domain Policy через `Get-ADDefaultDomainPasswordPolicy`. Дальше проверяю, не блокирована ли учётка (`Get-ADUser -Identity ... -Properties LockedOut`), не истёк ли пароль, нет ли конфликтующих PSO на группе. На стенде была ситуация: коллега создал тестовую PSO с precedence 5 и длиной 16 — она перекрывала основную, и пользователь с 10 символами не проходил. Удалил тестовую — заработало».

Что хочет услышать: системный подход, а не «сбросил пароль и всё».

Красный флаг: «Сразу сбрасываю пароль, не разбираясь» (не диагностика).

**Вопрос 5. «Какие риски у LAPS и как их закрывать?»**

Ответ: «Первый риск — слишком широкое право чтения: если дать Domain Users, любой прочитает пароль. Закрывается выдачей права только GG-IT и только на OU Компьютеры. Второй — пароль засветился: админ прочитал при коллеге, ввёл в тикете. Закрывается `Reset-LapsADPassword` после использования и запретом писать пароль в тикеты. Третий — расширение схемы необратимо: перед `Update-LapsADSchema` нужен бэкап System State. Четвёртый — старые ОС без встроенного клиента: там нужен MSI, и это отдельная головная боль. На стенде я проверял, что ivanov не может прочитать пароль — это и есть базовая проверка, что права настроены правильно».

Что хочет услышать: понимание модели угроз, а не только «LAPS — это хорошо».

Красный флаг: «LAPS полностью безопасен, рисков нет».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com) — раздел «Fine-Grained Password Policies», поиск: `fine-grained password policy active directory`.
- **Microsoft Learn** — раздел «Windows LAPS», поиск: `Windows LAPS overview`, `Get-LapsADPassword`, `Update-LapsADSchema`.
- **Microsoft Learn** — раздел «Legacy Microsoft LAPS», поиск: `Microsoft LAPS legacy ms-Mcs-AdmPwd`.
- **Microsoft Learn** — «Restricted Groups» и «Local Users and Groups Preferences», поиск: `restricted groups group policy`.
- **Microsoft Learn** — «Active Directory Schema» (про `msDS-PasswordSettings`), поиск: `msDS-PasswordSettings attribute`.
- **Microsoft TechNet / Windows Server docs** — «ADSI Edit», поиск: `adsiedit.msc password settings container`.
- **Microsoft Learn** — «Group Policy Preferences», поиск: `group policy preferences local users and groups`.

Всё, что касается точных формулировок вывода командлетов `Get-LapsADPassword` и `Update-LapsADSchema` в твоей версии Windows Server 2022, помечай `[ПРОВЕРИТЬ]` при первом запуске — версии обновлений меняют текст сообщений.
