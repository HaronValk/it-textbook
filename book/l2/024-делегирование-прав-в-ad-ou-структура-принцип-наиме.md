# Делегирование прав в AD: OU-структура и принцип наименьших привилегий

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, тема: «Нужен доступ к сбросу паролей в HR».

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02.
> **Что написала:** «Иван Иванов из бухгалтерии постоянно просит меня сбросить пароль новому сотруднику, пока он в отпуске. Мне каждый раз звонить вам? Можно мне самой сбрасывать пароли сотрудникам HR?»
> **Срочность:** средняя, но повторяется раз в неделю.

Классическая ситуация: бизнес хочет, чтобы рутинные операции делал не ты, а человек «на месте». Отказать — плохо, дать доменного администратора — катастрофа. Правильный ответ — **делегирование**: дать Марии ровно те права, которые нужны для сброса паролей в OU `HR`, и ничего больше. Это и есть принцип наименьших привилегий (least privilege) в действии.

После главы ты будешь уметь: строить OU-структуру под делегирование, выдавать права через мастер Delegation of Control и вручную через ACL, проверять, что выдал именно то, что хотел, и отзывать права, когда человек уходит с должности. Это одна из самых частых задач L2-админа в конторе с AD — и одна из самых частых причин инцидентов, когда её делают «на глазок».

## 2. Теория «под капотом»

В AD у каждого объекта (пользователь, группа, OU, компьютер) есть **дискреционный список управления доступом** — DACL (Discretionary Access Control List). DACL — это список записей ACE (Access Control Entry). Каждая ACE отвечает на три вопроса: **кто** (Security Principal — пользователь или группа), **что можно** (какое право: Read, Write, Create Child, Reset Password и т.д.) и **к чему** (к какому объекту или атрибуту применяется).

Ключевая идея: **права в AD наследуются сверху вниз по дереву OU**. Если дать право на корневую OU домена, оно «протечёт» на всё внутри. Поэтому делегирование почти всегда делают на **конкретную OU**, а не на домен.

```text
corp.vektor.lab (домен)
└── Company (OU)
    ├── Бухгалтерия (OU)   ← GG-Buh, ivanov
    ├── HR (OU)            ← GG-HR,  petrova
    ├── Склад (OU)         ← GG-Sklad, sidorov
    └── IT (OU)            ← GG-IT,  adm.student
├── Компьютеры (OU)
└── Серверы (OU)

Права на OU "HR"  ──наследование──▶  объекты внутри OU "HR"
Права на "Company" ──наследование──▶  ВСЕ дочерние OU (опасно!)
```

Два способа выдать права:

1. **Мастер Delegation of Control** (GUI, `dsa.msc`) — генерирует готовый набор ACE из шаблона («Reset user passwords», «Create, delete, and manage user accounts» и т.п.). Быстро, но негибко.
2. **Вручную через ACL** (вкладка Security → Advanced → Add) — точный контроль над каждым правом и над тем, к каким именно объектам оно применяется (только к пользователям, только к компьютерам, только к конкретному атрибуту).

Важно понимать: **делегировать надо группе, а не человеку**. Группа `GG-HR` уже есть на стенде с L1 №43. Выдаёшь права группе — при смене сотрудника просто меняешь состав группы, а ACL не трогаешь.

Ещё один слой — **AdminSDHolder** и защищённые группы (Domain Admins, Enterprise Admins и т.д.). У них наследование отключено, и права на них делегировать нельзя штатно. Это защита от «случайно дал права на админов». На стенде это не критично, но знать надо.

## 3. Аналогия из жизни

Представь офисное здание. Домен — это здание целиком. OU — это этажи. Пользователи — это сотрудники в кабинетах. Делегирование — это выдача **ключа от одного этажа**, а не от всего здания.

Мастер Delegation of Control — это как заказать у завхоза стандартный ключ «от этажа HR». Вручную через ACL — как самому нарезать ключ под конкретную дверь и конкретный замок. Принцип наименьших привилегий — это когда уборщице дают ключ от подсобки, а не от сейфовой комнаты, даже если «ей же надо туда заходить».

Аналогия ломается на наследовании: в реальном здании ключ от этажа не даёт автоматически доступ к сейфам внутри кабинетов, а в AD право на OU **наследуется** на всё содержимое, если явно не отключить наследование на дочернем объекте.

## 4. Практика и команды

Все команды — на DC01 (10.10.10.10), домен `corp.vektor.lab`, учётка `VEKTOR\adm.student` (доменный админ). PowerShell запускай от имени администратора.

**1. Посмотреть текущую OU-структуру.**

```powershell
Get-ADOrganizationalUnit -Filter * -Properties CanonicalName |
    Select-Object Name, DistinguishedName | Sort-Object DistinguishedName
```

`-Filter *` — все OU. `CanonicalName` — «человеческий» путь через слэши. Смотри, что OU `Company` содержит четыре дочерние, а `Компьютеры` и `Серверы` — на верхнем уровне.

**2. Посмотреть ACL на OU (кто что может).**

```powershell
(Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
    Where-Object { $_.IdentityReference -notlike "*NT AUTHORITY*" -and
                   $_.IdentityReference -notlike "*BUILTIN*" } |
    Select-Object IdentityReference, ActiveDirectoryRights, AccessControlType
```

`Get-Acl "AD:..."` — читает DACL прямо из AD. Фильтр убирает системные записи, чтобы видеть только «человеческие» права. Вывод примерный: увидишь `VEKTOR\Domain Admins`, `VEKTOR\Enterprise Admins`, `VEKTOR\GG-HR` (если уже делегировал).

**3. Выдать права через мастер (GUI).**

`dsa.msc` → правый клик на OU `HR` → **Delegate Control…** → Add → `GG-HR` → на шаге Tasks выбери **Reset user passwords and force password change at next logon** → Next → Finish.

Мастер создаст одну ACE на OU с наследованием на дочерние объекты-пользователи.

**4. Проверить, что мастер на самом деле выдал.**

```powershell
(Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
    Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
    Format-List IdentityReference, ActiveDirectoryRights, ObjectType,
                InheritanceType, InheritedObjectType
```

`ObjectType` — GUID конкретного расширенного права (например, `00299570-246d-11d0-a768-00aa006e0529` — это Reset Password). `InheritedObjectType` — к каким объектам применяется (пользователи, группы, компьютеры). `InheritanceType` — `All`, `Descendents`, `None`. Смотри, что `InheritanceType` = `All` или `Descendents`, иначе право не сработает на вложенных.

**5. Выдать права вручную через ACL (точнее).**

```powershell
$ou = "OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab"
$acl = Get-Acl "AD:$ou"
$sid = (Get-ADGroup GG-HR).SID
$rule = New-Object System.DirectoryServices.ActiveDirectoryAccessRule(
    $sid,
    [System.DirectoryServices.ActiveDirectoryRights]::ExtendedRight,
    [System.Security.AccessControl.AccessControlType]::Allow,
    [Guid]"00299570-246d-11d0-a768-00aa006e0529",   # Reset Password
    [System.DirectoryServices.ActiveDirectorySecurityInheritance]::Descendents,
    [Guid]"bf967aba-0de6-11d0-a285-00aa003049e2"    # user class
)
$acl.AddAccessRule($rule)
Set-Acl -Path "AD:$ou" -AclObject $acl
```

`ExtendedRight` — расширенное право (не базовое Read/Write). GUID `00299570-...` — Reset Password, `bf967aba-...` — класс `user`. `Descendents` — наследовать на всё внутри OU. Такой способ даёт ровно одно право и только на пользователей, а не на группы и компьютеры.

**6. Проверить эффективные права конкретного пользователя.**

```powershell
$user = Get-ADUser petrova -Properties nTSecurityDescriptor
$user.nTSecurityDescriptor.Access |
    Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
    Select-Object ActiveDirectoryRights, ObjectType, AccessControlType
```

`nTSecurityDescriptor` — атрибут AD, в котором лежит DACL объекта. Если правило унаследовалось с OU, увидишь его здесь с `IsInherited = True`.

**7. Отозвать права.**

```powershell
$ou = "OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab"
$acl = Get-Acl "AD:$ou"
$acl.Access | Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
    ForEach-Object { $acl.RemoveAccessRule($_) | Out-Null }
Set-Acl -Path "AD:$ou" -AclObject $acl
```

`RemoveAccessRule` возвращает bool, `Out-Null` глушит вывод. После этого проверь пунктом 2, что записей `GG-HR` не осталось.

**8. Посмотреть, кто входит в группу (перед выдачей прав).**

```powershell
Get-ADGroupMember GG-HR | Select-Object Name, SamAccountName, objectClass
```

`objectClass` покажет, что в группе только пользователи, а не вложенные группы. Если в группе есть вложенная группа — права «протекут» на её членов, проверяй рекурсивно (`-Recursive`).

**9. Проверить наследование на дочернем объекте.**

```powershell
(Get-ADUser petrova -Properties nTSecurityDescriptor).nTSecurityDescriptor.Access |
    Where-Object { $_.IsInherited -eq $true } |
    Select-Object IdentityReference, ActiveDirectoryRights
```

`IsInherited = True` — правило пришло с родителя. Если на объекте наследование отключено (галочка «Include inheritable permissions from this object's parent» снята), унаследованных записей не будет — и делегирование не сработает.

**10. Сравнить ACL до и после (для отката и аудита).**

```powershell
$before = (Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
    Select-Object IdentityReference, ActiveDirectoryRights, ObjectType
$before | Export-Csv C:\Lab\vektor\docs\acl-hr-before.csv -NoTypeInformation -Encoding UTF8
```

`Export-Csv` — сохранить снимок в `C:\Lab\vektor\docs`. Пригодится, если что-то пошло не так и надо понять, что изменилось. `-Encoding UTF8` — чтобы кириллица в путях не побилась.

**11. Проверить, что делегирование реально работает (от имени пользователя).**

На WIN10-CL02 под учёткой `petrova` (доменной, после L1 №44):

```powershell
Set-ADAccountPassword -Identity ivanov -Reset `
    -NewPassword (ConvertTo-SecureString "Temp#2026-vektor" -AsPlainText -Force)
```

Если делегирование выдано правильно — команда пройдёт. Если нет — `Access is denied`. Это и есть настоящая проверка, а не «в GUI галочка стоит».

## 5. Лабораторная работа

### Предусловия

- DC01 (10.10.10.10) — Windows Server 2022, домен `corp.vektor.lab` развёрнут (L1 №42), OU `Company` с дочерними `Бухгалтерия`, `HR`, `Склад`, `IT`, группы `GG-Buh`, `GG-HR`, `GG-Sklad`, `GG-IT` (L1 №43).
- DC02 (10.10.10.11) — второй контроллер, репликация работает (L2 №17).
- WIN10-CL02 (10.10.10.52) — Windows 10 LTSC, введён в домен (L1 №44), вход доменной учёткой `petrova` возможен.
- WIN11-CL01 (10.10.10.51) — Windows 11, введён в домен, учётка `ivanov`.
- Учётка `adm.student` — доменный администратор.
- Папка `C:\Lab\vektor\docs` на хосте существует.

### Снапшот

В VMware Workstation на хосте сделай снапшот `before-l2-024` на **DC01**, **DC02**, **WIN10-CL02** и **WIN11-CL01**. На DC01 и DC02 — обязательно (изменения AD реплицируются), на клиентах — чтобы откатить проверки.

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-024
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC02\DC02.vmx" before-l2-024
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-024
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-024
```

WIN11-CL01 зашифрована из-за vTPM, поэтому `-vp` с паролем. Синтаксис `vmrun` [ПРОВЕРИТЬ в твоей версии VMware Workstation].

### Шаги

1. **На DC01** открой PowerShell от администратора, проверь OU-структуру:

    ```powershell
    Get-ADOrganizationalUnit -Filter * | Select-Object Name, DistinguishedName
    ```

    Ожидаемо: `Company`, `Бухгалтерия`, `HR`, `Склад`, `IT`, `Компьютеры`, `Серверы`. Если чего-то нет — стоп, стенд не в том состоянии.

2. **На DC01** сними снимок ACL OU `HR` до изменений:

    ```powershell
    (Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
        Select-Object IdentityReference, ActiveDirectoryRights, ObjectType |
        Export-Csv C:\Lab\vektor\docs\acl-hr-before.csv -NoTypeInformation -Encoding UTF8
    ```

    Ожидаемо: файл создан, в нём только системные записи и `Domain Admins`/`Enterprise Admins`.

3. **На DC01** запусти `dsa.msc`, найди OU `HR` внутри `Company`, правый клик → **Delegate Control…** → Add → `GG-HR` → Next → выбери **Reset user passwords and force password change at next logon** → Next → Finish.

    Ожидаемо: мастер завершился без ошибок.

4. **На DC01** проверь, что именно выдал мастер:

    ```powershell
    (Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
        Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
        Format-List IdentityReference, ActiveDirectoryRights, ObjectType, InheritanceType
    ```

    Ожидаемо: одна запись `VEKTOR\GG-HR`, `ActiveDirectoryRights = ExtendedRight`, `ObjectType = 00299570-246d-11d0-a768-00aa006e0529`, `InheritanceType = All` или `Descendents`. Если `InheritanceType = None` — право не сработает на пользователях внутри OU, надо переделать.

5. **На DC01** проверь, что право унаследовалось на `petrova`:

    ```powershell
    (Get-ADUser petrova -Properties nTSecurityDescriptor).nTSecurityDescriptor.Access |
        Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
        Select-Object ActiveDirectoryRights, ObjectType, IsInherited
    ```

    Ожидаемо: запись есть, `IsInherited = True`.

6. **На WIN10-CL02** войди под `VEKTOR\petrova`, открой PowerShell и попробуй сбросить пароль `ivanov`:

    ```powershell
    Set-ADAccountPassword -Identity ivanov -Reset `
        -NewPassword (ConvertTo-SecureString "Temp#2026-vektor" -AsPlainText -Force)
    ```

    Ожидаемо: команда **проходит** (ivanov в OU `Бухгалтерия`, но право выдано на OU `HR` — стоп, проверь: если ivanov в `Бухгалтерия`, а право на `HR`, команда должна упасть с `Access is denied`). Это важный момент: делегирование на `HR` **не** даёт прав на `Бухгалтерия`. Если команда прошла — значит, право выдано слишком широко, разбирайся.

7. **На WIN10-CL02** под `petrova` попробуй сбросить пароль пользователя в OU `HR`. На стенде в `HR` только `petrova` — сбрось пароль самой себе через `Set-ADAccountPassword -Identity petrova -Reset ...`.

    Ожидаемо: команда проходит. Это подтверждает, что делегирование работает в пределах OU `HR`.

8. **На DC01** проверь, что `GG-HR` **не** может создавать пользователей (мастер выдал только Reset Password):

    ```powershell
    (Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
        Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
        Select-Object ActiveDirectoryRights, ObjectType
    ```

    Ожидаемо: только `ExtendedRight` с GUID Reset Password. Нет `CreateChild`, `DeleteChild`, `WriteProperty` на `userAccountControl` и т.п. Если есть — мастер выдал больше, чем надо, отзывай и делай вручную (пункт 5 раздела 4).

9. **На DC01** проверь репликацию на DC02:

    ```powershell
    repadmin /replsummary
    ```

    Ожидаемо: 0 ошибок. ACL — это атрибут `nTSecurityDescriptor`, он реплицируется как обычный атрибут.

10. **На DC01** запиши в `C:\Lab\vektor\stand-log.md` (на хосте): что делегировал, кому, на какую OU, какое право, дата, снапшот `before-l2-024`.

### Проверка

- [ ] OU-структура соответствует L1 №43.
- [ ] Снимок ACL `acl-hr-before.csv` сохранён в `C:\Lab\vektor\docs`.
- [ ] На OU `HR` есть ровно одна ACE для `GG-HR` с правом Reset Password.
- [ ] Право унаследовалось на `petrova` (`IsInherited = True`).
- [ ] `petrova` может сбросить пароль в OU `HR`, но не в `Бухгалтерия`.
- [ ] `GG-HR` не может создавать/удалять пользователей.
- [ ] `repadmin /replsummary` без ошибок.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02.
> **Что написала:** «Пытаюсь сбросить пароль новому сотруднику в HR — пишет "Access is denied". Вчера всё работало, я ничего не меняла».
> **Срочность:** высокая (сотрудник не может войти).

**Как воспроизвести поломку.** На DC01 в `dsa.msc` открой свойства OU `HR` → Security → Advanced → выдели ACE для `GG-HR` → Edit → сними галочку **"Apply to: Descendant User objects"**, оставь **"This object only"**. OK, Apply. Теперь право действует только на саму OU, но не на пользователей внутри — `petrova` получает `Access is denied`.

**Диагностика.**

1. На DC01 проверь ACL:

    ```powershell
    (Get-Acl "AD:OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab").Access |
        Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" } |
        Format-List IdentityReference, ActiveDirectoryRights, ObjectType, InheritanceType
    ```

    Видишь `InheritanceType = None` вместо `All`/`Descendents` — вот причина.

2. Проверь, унаследовалось ли право на `petrova`:

    ```powershell
    (Get-ADUser petrova -Properties nTSecurityDescriptor).nTSecurityDescriptor.Access |
        Where-Object { $_.IdentityReference -eq "VEKTOR\GG-HR" }
    ```

    Пусто — право не дошло до пользователя.

3. Проверь, что `petrova` вообще в группе `GG-HR`:

    ```powershell
    Get-ADGroupMember GG-HR | Select-Object SamAccountName
    ```

    Если её там нет — другая причина, но в нашем сценарии она есть.

**Решение.** Верни наследование: в `dsa.msc` → OU `HR` → Security → Advanced → ACE `GG-HR` → Edit → **Apply to: Descendant User objects**. Apply. Проверь пунктом 4 раздела 4, что `InheritanceType` снова `All`/`Descendents`, и пунктом 5 — что право унаследовалось на `petrova`.

**Ответ пользователю:** «Мария, права на сброс паролей в OU HR восстановлены, попробуйте ещё раз — должно сработать. Причина была в настройке наследования прав, сейчас всё на месте. Если повторится — сразу пишите».

**Закрытие заявки:** категория «AD / Delegation», решение «восстановлено наследование ACE на OU HR», время — 15 минут. В `stand-log.md` — запись о том, что наследование было сломано и восстановлено.

### Что изменилось на стенде

- На OU `HR` (`OU=HR,OU=Company,DC=corp,DC=vektor,DC=lab`) добавлена ACE для группы `GG-HR` с правом Reset Password, наследование на descendant user objects.
- Группа `GG-HR` теперь имеет право сбрасывать пароли пользователям в OU `HR`.
- Создан файл `C:\Lab\vektor\docs\acl-hr-before.csv` (снимок ACL до изменений).
- Запись в `C:\Lab\vektor\stand-log.md`.
- Новых ВМ, ролей, учёток и адресов не появилось.

### Откат

В VMware Workstation на хосте:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-024
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC02\DC02.vmx" before-l2-024
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-024
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-024
```

После отката DC01 и DC02 вернутся к состоянию до делегирования. Если откатываешь только DC01 — на DC02 останется старая ACE, и после репликации она вернётся. Поэтому откатывай оба контроллера.

## 6. Ошибки новичков и безопасность

1. **Делегировать на корень домена, а не на OU.** → Право «протекает» на всё: пользователей, компьютеры, группы, включая админов. → Всегда делегируй на конкретную OU, а не на `DC=corp,DC=vektor,DC=lab`.

2. **Делегировать человеку, а не группе.** → При увольнении или переводе забываешь отозвать — права остаются. → Всегда через группу (`GG-HR`), состав меняешь, ACL не трогаешь.

3. **Не проверить `InheritanceType` после мастера.** → Мастер иногда создаёт ACE с `This object only`, и право не работает на пользователях. → Всегда проверяй пунктом 4 раздела 4.

4. **Дать «Reset Password» и «Create/Delete user» «на всякий случай».** → Пользователь может создать себе второго аккаунта или удалить чужой. → Выдавай ровно то право, которое просят, и не больше.

5. **Забыть про AdminSDHolder.** → Пытаешься делегировать права на `Domain Admins` — не работает, потому что наследование отключено. → Это защита, не баг. Для привилегированных учёток — отдельная модель (L2 №25).

6. **Не снять снимок ACL до изменений.** → Не можешь понять, что изменилось, и откатить точечно. → Всегда `Export-Csv` до правки.

7. **Откатить только DC01.** → После репликации старая ACE вернётся с DC02. → Откатывай все контроллеры домена.

8. **Проверять делегирование «на глазок» в GUI.** → Галочка стоит, а право не работает. → Проверяй реальной командой от имени пользователя (`Set-ADAccountPassword` под `petrova`).

### Безопасность

В боевой среде делегирование прав — это изменение модели безопасности. Нельзя: давать права на OU `IT` и `Серверы` не-ИТ-специалистам; делегировать `WriteProperty` на `userAccountControl` без понимания (можно разблокировать/заблокировать любого); оставлять права после увольнения сотрудника. На стенде пароли учебные, но привычка проверять ACL после каждого изменения — рабочая. В реальной конторе любое делегирование фиксируется в заявке, согласуется с ИБ и попадает в журнал изменений.

## 7. Вопросы на собеседовании

**Вопрос 1. «Как вы делегируете права в AD?»**

Ответ: «Через OU. Строю структуру так, чтобы каждая бизнес-единица была в своей OU, и делегирую права группе на конкретную OU, а не на домен. Использую мастер Delegation of Control для стандартных сценариев (сброс паролей, управление учётками) и вручную через ACL, когда нужно точное право на конкретный атрибут. После выдачи проверяю `InheritanceType` и реальной командой от имени пользователя».

*Что хочет услышать интервьюер:* что ты понимаешь наследование и не делегируешь на корень.

*Красный флаг:* «Даю Domain Admin, так проще».

**Вопрос 2. «Почему делегировать группе, а не пользователю?»**

Ответ: «Потому что состав группы меняется без правки ACL. Сотрудник ушёл — убрал из группы, права отозвались. Если делегировать человеку, при увольнении легко забыть отозвать, и права остаются. Плюс аудит проще: смотришь членство в группе, а не ACL на каждом объекте».

*Что хочет услышать:* понимание жизненного цикла учёток и аудита.

*Красный флаг:* «Мне так удобнее».

**Вопрос 3. «Что такое AdminSDHolder и почему на Domain Admins нельзя делегировать?»**

Ответ: «AdminSDHolder — это контейнер-шаблон, с которого раз в час (по умолчанию) задача `SDProp` копирует ACL на защищённые группы и их членов: Domain Admins, Enterprise Admins, Schema Admins и т.д. У них отключено наследование, поэтому права, выданные на OU, на них не действуют. Это защита от случайного расширения прав на админов. Для привилегированных учёток нужна отдельная модель — тиринг, отдельные леса, PAM-решения».

*Что хочет услышать:* что ты знаешь про защищённые группы и не пытаешься их «починить» через ACL.

*Красный флаг:* «Надо отключить AdminSDHolder, чтобы делегировать».

**Вопрос 4. «Как проверить, что делегирование сработало?»**

Ответ: «Двумя способами. Первый — посмотреть ACL на OU и на целевом объекте: `Get-Acl "AD:..."`, проверить `IdentityReference`, `ObjectType`, `InheritanceType`, `IsInherited`. Второй — реально выполнить операцию от имени пользователя: войти под ним и попробовать `Set-ADAccountPassword` или `New-ADUser`. GUI-галочка ничего не гарантирует, только реальная команда».

*Что хочет услышать:* что ты проверяешь результат, а не веришь мастеру.

*Красный флаг:* «Мастер сказал Finish — значит, работает».

**Вопрос 5. «Пользователь говорит "вчера работало, сегодня Access is denied". Ваши действия?»**

Ответ: «Сначала смотрю ACL на OU и на объекте: не сломано ли наследование, не убрана ли ACE, не изменился ли состав группы. Потом проверяю, не переместили ли пользователя в другую OU — при перемещении наследованные права пересчитываются. Дальше — журнал событий на DC (Event ID 4662 — доступ к объекту AD), смотрю, какая именно операция упала. И только потом что-то меняю».

*Что хочет услышать:* системный подход, а не «сразу перевыдам права».

*Красный флаг:* «Сразу дам Domain Admin, потом разберёмся».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com), раздел **Windows Server → Active Directory Domain Services → Delegation of administration** — статья «Delegate administration of Active Directory» [ПРОВЕРИТЬ точное название в текущей версии документации].
- **Microsoft Learn**, раздел **Windows Server → Active Directory → Security principals** — статья «AdminSDHolder and SDProp» [ПРОВЕРИТЬ].
- **Microsoft Learn**, справка по командлетам **Get-Acl**, **Set-Acl**, **Get-ADOrganizationalUnit**, **Get-ADUser** — поисковая фраза `Get-Acl Active Directory PowerShell`.
- **Microsoft Learn**, справка по **dsa.msc** и мастеру **Delegation of Control Wizard** — поисковая фраза `Delegation of Control Wizard Active Directory`.
- **Microsoft Learn**, справка по **repadmin** — поисковая фраза `repadmin replsummary`.
- **Microsoft Learn**, статья «Active Directory Security Best Practices» — поисковая фраза `Active Directory least privilege delegation best practices` [ПРОВЕРИТЬ, что статья актуальна для Windows Server 2022].
