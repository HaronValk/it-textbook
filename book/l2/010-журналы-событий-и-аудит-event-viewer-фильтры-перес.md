# Журналы событий и аудит: Event Viewer, фильтры, пересылка событий, типовые Event ID

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:12, срочность «высокая»:

> **Пользователь:** Петрова (WIN10-CL02)
> **Что написала:** «С утра не могу войти в систему — пишет "Неверное имя пользователя или пароль", хотя пароль тот же, что вчера. Иван Иванов с WIN11-CL01 тоже жалуется, что его выкидывает. Помогите, у нас отчёт!»
> **Срочность:** Высокая

Пользователь говорит «ничего не менял», а факты надо где-то взять. Единственный источник правды на сервере и на клиенте — журналы событий Windows. Именно туда пишутся вход в систему, запуск служб, падения приложений, ошибки дисков, изменения политик. Инженер L2 отличается от L1 тем, что не перезагружает «на всякий случай», а идёт в Event Viewer, строит фильтр по нужному Event ID и времени, читает цепочку событий и находит корневую причину.

После этой главы ты будешь уметь: открывать и читать журналы Windows и приложений, строить XPath-фильтры и сохранять их как пользовательские представления, включать аудит через локальную политику, настраивать пересылку событий (Windows Event Forwarding, WEF) с клиента на сервер, узнавать наизусть десяток типовых Event ID и объяснять на собеседовании, чем журнал Security отличается от System и почему его нельзя просто «почистить».

## 2. Теория «под капотом»

Журналы событий Windows — это не текстовые файлы, а бинарные `.evtx`, которые ведёт служба **Windows Event Log** (`EventLog`, отображаемое имя «Журнал событий Windows»). Служба принимает события от провайдеров (provider) — каждый компонент ОС и приложение регистрирует свой провайдер с уникальным именем и GUID. Событие = провайдер + Event ID + уровень + время + канал + данные (XML).

Каналы (channels) делятся на:

- **Windows Logs** — классика: `System`, `Application`, `Security`, `Setup`, плюс `ForwardedEvents` (появляется, когда настроена пересылка).
- **Applications and Services Logs** — сотни каналов от конкретных компонентов: `Microsoft-Windows-TaskScheduler/Operational`, `Microsoft-Windows-TerminalServices-LocalSessionManager/Operational` и т.д.
- **Analytic/Debug** — выключены по умолчанию, включаются только для отладки, объём огромный.

Уровни: Critical (1), Error (2), Warning (3), Information (4), Verbose (5). В фильтрах это числа.

Схема потока событий:

```text
[Провайдер: LSA, Service Control Manager, приложение]
        │  пишет событие (Event ID, уровень, данные)
        ▼
[Служба EventLog] ──► файл C:\Windows\System32\winevt\Logs\System.evtx
        │              (ротация по размеру, по умолчанию 20 МБ для System)
        │
        ├─► Event Viewer (GUI, eventvwr.msc)
        ├─► wevtutil / Get-WinEvent (CLI)
        └─► Windows Event Forwarding (WEF): клиент → collector (по протоколу WS-Management, порт 5985 HTTP)
```

Ключевые понятия для L2:

- **Аудит (audit policy)** — включение записи в журнал `Security` определённых категорий: вход в систему, доступ к объектам, изменение политик. По умолчанию на клиентских Windows аудит входа включён частично, на сервере — тоже; детальный аудит включается через `auditpol` или локальную/групповую политику.
- **Пересылка событий (WEF)** — клиент по подписке отправляет выбранные события на коллектор. Работает через службу WinRM. Это бесплатная альтернатива SIEM для сбора логов с 50 машин.
- **Сохранение журнала** — `.evtx` можно выгрузить, отдать вендору, открыть на другой машине. Это стандарт при разборе инцидента.

## 3. Аналогия из жизни

Журнал событий — это как камеры наблюдения в торговом центре. `System` — камеры в подсобках и на инженерных узлах (сломался лифт, отключили свет). `Application` — камеры в магазинах (что делало конкретное приложение). `Security` — камеры у входа и сейфа: снимают только тогда, когда ты явно включил запись (аудит), и записи с них нельзя тереть, иначе приедет проверка. Event Viewer — это пульт охраны, где ты выбираешь, на какую камеру смотреть и за какой час. WEF — это когда все камеры со всех этажей пишут на один сервер в подсобке, чтобы не бегать по этажам. Аналогия перестаёт работать в одном: камеры пишут всё подряд, а Windows пишет только то, что провайдер счёл нужным, и без включённого аудита многих событий просто не будет.

## 4. Практика и команды

Все команды ниже выполняются на существующих ВМ стенда: DC01 (10.10.10.10, Windows Server 2022, рабочая группа, роли не установлены), WIN11-CL01 (10.10.10.51), WIN10-CL02 (10.10.10.52). Домена пока нет — работаем с локальными учётками `adm.student`, `ivanov`, `petrova`.

**1. Открыть Event Viewer через GUI.** `Win+R` → `eventvwr.msc` → Enter. Слева дерево: `Windows Logs` → `System`, `Application`, `Security`. На сервере — то же самое. Это базовый путь, который спросят на собеседовании.

**2. Посмотреть журнал System через PowerShell.**

```powershell
Get-WinEvent -LogName System -MaxEvents 20 | Format-Table TimeCreated, Id, LevelDisplayName, ProviderName -AutoSize
```

`-LogName` — имя канала, `-MaxEvents` — сколько последних взять. Вывод примерный:

```text
TimeCreated          Id LevelDisplayName ProviderName
-----------          -- ---------------- ------------
12.01.2026 9:14:02 7036 Information      Service Control Manager
12.01.2026 9:14:02 7040 Information      Service Control Manager
12.01.2026 9:13:55   12 Error            Microsoft-Windows-Time-Service
```

Смотрим: 7036 — служба сменила состояние, 7040 — сменился тип запуска, 12 от Time-Service — часто безобидное предупреждение о синхронизации.

**3. Найти все ошибки за последние сутки.**

```powershell
$yesterday = (Get-Date).AddDays(-1)
Get-WinEvent -FilterHashtable @{LogName='System'; Level=2; StartTime=$yesterday} |
    Format-Table TimeCreated, Id, ProviderName, Message -Wrap
```

`-FilterHashtable` фильтрует на стороне службы EventLog (быстро), в отличие от `Where-Object` (медленно, тянет всё в память). `Level=2` — Error. Уровни: 1 Critical, 2 Error, 3 Warning, 4 Information.

**4. Фильтр по конкретному Event ID и провайдеру.**

```powershell
Get-WinEvent -FilterHashtable @{LogName='System'; Id=7031,7034; StartTime=(Get-Date).AddDays(-7)}
```

7031 — служба завершилась неожиданно, 7034 — служба завершилась неожиданно N раз. Классика при разборе «почему упал сервис».

**5. XPath-фильтр — то же, что в GUI «Filter Current Log».**

```powershell
Get-WinEvent -LogName Security -FilterXPath "*[System[(EventID=4625) and TimeCreated[timediff(@SystemTime) <= 86400000]]]"
```

`timediff(@SystemTime) <= 86400000` — за последние 24 часа в миллисекундах. 4625 — неудачный вход в систему. В GUI: правый клик по журналу → `Filter Current Log...` → вкладка `XML` → галочка `Edit query manually` — там тот же XPath.

**6. Сохранить фильтр как пользовательское представление.** В Event Viewer после настройки фильтра: правый клик по `Custom Views` → `Create Custom View...` → задать условия → `OK` → имя, например `Vektor-Logon-Failures`. Представление сохраняется в профиле пользователя и открывается в один клик. Это то, что L2 делает для дежурной смены.

**7. Выгрузить журнал в файл для разбора.**

```powershell
wevtutil epl System C:\Lab\vektor\docs\System-DC01-2026-01-12.evtx
```

`epl` = export log. Файл открывается на любой Windows через `eventvwr.msc` → `Action` → `Open Saved Log...`. Так передают логи вендору и прикладывают к заявке.

**8. Включить аудит входа в систему через `auditpol`.**

```cmd
auditpol /get /category:*
auditpol /set /subcategory:"Logon" /success:enable /failure:enable
```

`/get /category:*` — показать текущее состояние всех категорий. `/set /subcategory:"Logon"` — включить успех и неудачу для подкатегории «Вход/выход из системы». После этого в `Security` появятся 4624 (успешный вход) и 4625 (неудачный). В рабочей среде это делается через GPO (`Computer Configuration → Policies → Windows Settings → Security Settings → Advanced Audit Policy Configuration`), но домена у нас пока нет — правим локально.

**9. Посмотреть события безопасности.**

```powershell
Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4624,4625; StartTime=(Get-Date).AddHours(-2)} |
    Select-Object TimeCreated, Id, @{n='User';e={$_.Properties[5].Value}} |
    Format-Table -AutoSize
```

`Properties[5]` у 4624/4625 — имя учётной записи (индексация зависит от версии, `[ПРОВЕРИТЬ]` на конкретной сборке). Если пусто — смотри `Message` или `$_.Properties | Format-List`.

**10. Настроить пересылку событий (WEF) — теория + минимум практики.** На коллекторе (DC01) выполнить:

```powershell
wecutil qc /q
```

`wecutil qc` — quick config: включает службу Windows Event Collector и настраивает WinRM на приём подписок. Затем в Event Viewer на DC01: `Subscriptions` → `Create Subscription...` → тип `Collector initiated` → выбрать события (например, `Application`, `System`, критичные и ошибки) → `Add Computer...` → добавить `WIN11-CL01` и `WIN10-CL02` (по именам, разрешаются через локальный hosts или по IP `[ПРОВЕРИТЬ]`, домена и DNS-зоны пока нет) → учётка для подключения `adm.student` с паролем стенда. События начнут падать в `ForwardedEvents`. В рабочей среде это делается через GPO `Configure target Subscription Manager` — подробнее в уроке 21.

**11. Быстрая проверка, что служба EventLog жива.**

```powershell
Get-Service EventLog | Format-Table Name, Status, StartType
```

Если служба остановлена — Event Viewer пуст, и это первая причина «у меня нет логов».

**12. Типовые Event ID, которые надо знать наизусть** (запомни таблицу):

| ID | Канал | Что значит |
|----|-------|-----------|
| 4624 | Security | Успешный вход |
| 4625 | Security | Неудачный вход |
| 4634 | Security | Выход из системы |
| 4648 | Security | Вход с явным указанием учётки (runas) |
| 4672 | Security | Вход с привилегиями администратора |
| 4720 | Security | Создана учётная запись |
| 4740 | Security | Учётная запись заблокирована |
| 4767 | Security | Учётная запись разблокирована |
| 6005/6006 | System | Служба EventLog стартовала/остановилась (≈ загрузка/выключение) |
| 6008 | System | Неожиданное завершение работы |
| 7031/7034 | System | Служба упала |
| 7036 | System | Служба сменила состояние |
| 7040 | System | Сменился тип запуска службы |
| 41 | System | Kernel-Power: система перезагрузилась без корректного завершения |
| 1000 | Application | Падение приложения (Application Error) |
| 1001 | Application | Windows Error Reporting (bugcheck/отчёт) |
| 10016 | System | DCOM: доступ запрещён (часто безобидно, но шумит) |
| 5719 | System | Netlogon: не удалось найти контроллер домена (актуально после появления домена) |

## 5. Лабораторная работа

### Предусловия

Стенд в состоянии перед L2 №10: пройден весь L1, в L2 пройдены уроки 1–9. Конкретно:

- DC01 (10.10.10.10, Windows Server 2022, рабочая группа WORKGROUP, роли не установлены, локальный `adm.student` — админ).
- WIN11-CL01 (10.10.10.51, Windows 11, локальные `ivanov` и `adm.student`).
- WIN10-CL02 (10.10.10.52, Windows 10 LTSC, локальные `petrova` и `adm.student`).
- Домена `corp.vektor.lab` ещё нет, AD нет, DNS-зоны нет. Клиенты в WORKGROUP.
- На хосте есть `C:\Lab\vektor\docs` и `C:\Lab\vektor\stand-log.md`.

### Снапшот

В VMware Workstation на хосте, при выключенных (или приостановленных) ВМ, сделать снапшот с именем `before-l2-010` на **DC01**, **WIN11-CL01** и **WIN10-CL02**. Через GUI: правый клик по ВМ → `Snapshot` → `Take Snapshot...`. Через CLI:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-010
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-010
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-010
```

Пути к `.vmx` — примерные, сверь с реальными в `C:\Lab\vektor\VMs\<имя ВМ>` `[ПРОВЕРИТЬ]`. WIN11-CL01 зашифрована из-за vTPM, поэтому `-vp`.

### Шаги

1. **На DC01** войти как `adm.student`. Открыть PowerShell от администратора. Проверить службу журнала:

    ```powershell
    Get-Service EventLog | Format-Table Name, Status, StartType
    ```

    Ожидаемо: `Running`, `Automatic`. Если нет — `Start-Service EventLog`.

2. **На DC01** посмотреть последние 20 событий System:

    ```powershell
    Get-WinEvent -LogName System -MaxEvents 20 | Format-Table TimeCreated, Id, LevelDisplayName, ProviderName -AutoSize
    ```

    Ожидаемо: список событий, среди них 7036, 7040, возможно 6005/6006 (старт/стоп службы EventLog). Записать 2–3 ID в блокнот — они пригодятся в журнале.

3. **На DC01** построить фильтр «все ошибки за 7 дней»:

    ```powershell
    Get-WinEvent -FilterHashtable @{LogName='System'; Level=2; StartTime=(Get-Date).AddDays(-7)} |
        Format-Table TimeCreated, Id, ProviderName -AutoSize
    ```

    Ожидаемо: пусто или 1–2 события (свежий стенд). Если пусто — это нормально, стенд не «болел».

4. **На DC01** включить аудит входа:

    ```cmd
    auditpol /get /category:*
    auditpol /set /subcategory:"Logon" /success:enable /failure:enable
    auditpol /get /subcategory:"Logon"
    ```

    Ожидаемо: в выводе `Logon` — `Success and Failure`. Если `auditpol` ругается на права — PowerShell запущен не от админа.

5. **На DC01** сгенерировать неудачный вход: `Win+L`, ввести `adm.student` и заведомо неверный пароль (например, `Wrong#1`), Enter. Затем войти нормально. В PowerShell:

    ```powershell
    Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4625; StartTime=(Get-Date).AddMinutes(-5)} |
        Format-List TimeCreated, Id, Message
    ```

    Ожидаемо: одно событие 4625 с именем учётки в `Message`. Это и есть «след» неудачного входа.

6. **На DC01** создать пользовательское представление в GUI: `eventvwr.msc` → правый клик `Custom Views` → `Create Custom View...` → `By log`: `Windows Logs / Security`, `Event level`: `Warning` и `Error`, `Event IDs`: `4625,4740` → `OK` → имя `Vektor-Security-Alerts`. Ожидаемо: представление появилось в дереве и показывает наш 4625.

7. **На DC01** выгрузить журнал System в файл:

    ```powershell
    wevtutil epl System C:\Lab\vektor\docs\System-DC01-before-l2-010.evtx
    Get-Item C:\Lab\vektor\docs\System-DC01-before-l2-010.evtx | Select-Object Name, Length
    ```

    Ожидаемо: файл создан, размер — сотни КБ. Открыть его через `eventvwr.msc` → `Action` → `Open Saved Log...` и убедиться, что события читаются.

8. **На DC01** включить коллектор событий:

    ```powershell
    wecutil qc /q
    Get-Service Wecsvc | Format-Table Name, Status, StartType
    ```

    Ожидаемо: `Wecsvc` — `Running`, `Automatic`. `wecutil qc` также настраивает WinRM; проверить `winrm quickconfig` `[ПРОВЕРИТЬ]` — на свежем сервере WinRM может быть не настроен, `wecutil qc` его поднимет.

9. **На WIN11-CL01** (вход `adm.student`) сгенерировать событие для пересылки: открыть `eventvwr.msc`, посмотреть `Windows Logs → System`, найти любое событие 7036. Затем в PowerShell:

    ```powershell
    Get-WinEvent -LogName System -MaxEvents 5 | Format-Table TimeCreated, Id, ProviderName -AutoSize
    ```

    Ожидаемо: список, среди них 7036. Это будущий «груз» для WEF.

10. **На DC01** создать подписку: `eventvwr.msc` → `Subscriptions` → `Create Subscription...` → `Subscription type`: `Collector initiated` → `Source computers`: `Add Computer...` → ввести `WIN11-CL01` (если не разрешается по имени — вписать `10.10.10.51` `[ПРОВЕРИТЬ]`) → `Events to collect`: `System`, `Critical` + `Error` → `Advanced` → `User credentials`: `adm.student` / `Lab#2026-vektor` → `OK`. Ожидаемо: подписка в статусе `Active`, через 1–2 минуты в `ForwardedEvents` появятся события с WIN11-CL01. Если статус `Error` — смотреть `Runtime Status` и журнал `Microsoft-Windows-EventCollector/Operational` на DC01.

11. **На DC01** проверить `ForwardedEvents`:

    ```powershell
    Get-WinEvent -LogName ForwardedEvents -MaxEvents 10 | Format-Table TimeCreated, Id, ProviderName, MachineName -AutoSize
    ```

    Ожидаемо: события с `MachineName = WIN11-CL01`. Если пусто — подождать 2–3 минуты, WEF не мгновенный.

12. **На WIN10-CL02** (вход `petrova`) открыть `eventvwr.msc` и посмотреть `Application` — убедиться, что журнал читается и без прав администратора (журнал Application доступен на чтение обычному пользователю). Это важно: L1 часто говорит «нет доступа», а на самом деле не тот канал.

13. **Записать в `C:\Lab\vektor\stand-log.md`** строку: «L2 №10: на DC01 включён аудит Logon, создано представление Vektor-Security-Alerts, выгружен System-DC01-before-l2-010.evtx, настроен WEC и подписка на WIN11-CL01; на WIN10-CL02 проверено чтение Application под petrova».

### Проверка

- [ ] `Get-Service EventLog` на DC01 — `Running`.
- [ ] `auditpol /get /subcategory:"Logon"` показывает `Success and Failure`.
- [ ] В `Security` на DC01 есть событие 4625 после намеренно неверного пароля.
- [ ] В `Custom Views` на DC01 есть `Vektor-Security-Alerts`.
- [ ] Файл `C:\Lab\vektor\docs\System-DC01-before-l2-010.evtx` существует и открывается.
- [ ] `Wecsvc` на DC01 — `Running`.
- [ ] Подписка на DC01 в статусе `Active`, в `ForwardedEvents` есть события с `WIN11-CL01`.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов (WIN11-CL01)
> **Что написал:** «Не могу зайти под своей учёткой ivanov — пишет "Учётная запись заблокирована". Пароль точно верный, вчера работал. Срочно, у меня платёжка!»
> **Срочность:** Высокая

**Как воспроизвести поломку.** На WIN11-CL01 под `adm.student` открыть `lusrmgr.msc` → `Users` → правый клик по `ivanov` → `Set Password...` — нет, это не то. Правильный способ: на WIN11-CL01 под `adm.student` выполнить в PowerShell от админа:

```powershell
net user ivanov /active:no
```

Это не блокировка по неудачным входам, а отключение учётки — но пользователю Windows покажет похожее сообщение «Учётная запись отключена» `[ПРОВЕРИТЬ формулировку на русской локали]`. Чтобы получить именно «заблокирована», нужно намеренно ввести неверный пароль N раз (по умолчанию порог блокировки на локальной политике — 0, то есть блокировка выключена; включать её на стенде не будем, чтобы не плодить лишних настроек). Поэтому воспроизводим через `/active:no` и в заявке считаем, что пользователь не различил «отключена» и «заблокирована» — это типично.

**Диагностика.**

1. На DC01 (коллектор) смотрим `ForwardedEvents` по учётке `ivanov`:

    ```powershell
    Get-WinEvent -LogName ForwardedEvents -MaxEvents 200 |
        Where-Object { $_.Message -match 'ivanov' } |
        Format-Table TimeCreated, Id, MachineName, Message -Wrap
    ```

    Ожидаемо: события 4625 (неудачные входы) с WIN11-CL01, если пользователь реально ошибался паролем, — или ничего, если учётка просто отключена.

2. На WIN11-CL01 под `adm.student` смотрим `Security`:

    ```powershell
    Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4625,4740; StartTime=(Get-Date).AddHours(-4)} |
        Format-Table TimeCreated, Id, Message -Wrap
    ```

    Ожидаемо: 4740 (учётка заблокирована) отсутствует, потому что мы её отключили, а не заблокировали. Зато в `System` может быть 7036 от службы, но это не наше.

3. Проверяем состояние учётки:

    ```powershell
    net user ivanov
    ```

    Ожидаемо: строка `Account active    No`. Вот и корень.

**Решение.** Включить учётку обратно:

```powershell
net user ivanov /active:yes
```

Проверить: `net user ivanov` → `Account active Yes`. Попросить пользователя войти. Если бы это была настоящая блокировка (4740), разблокировали бы через `lusrmgr.msc` → `ivanov` → снять галочку `Account is locked out` или через `net user ivanov /active:yes` (для локальной учётки) `[ПРОВЕРИТЬ поведение на конкретной сборке]`.

**Ответ пользователю:** «Иван, учётная запись была отключена (не заблокирована — это разные вещи). Включил обратно, заходи. Если повторится — скажи, посмотрим, кто и зачем её отключает: в журнале безопасности такие действия фиксируются».

**Закрытие заявки.** Категория «Учётные записи», решение «Включение отключённой учётной записи», корневая причина «Учётка отключена вручную (пользователь или админ)», в комментарии — ссылка на событие в `Security`/`ForwardedEvents` и время.

### Что изменилось на стенде

- **DC01:** включён аудит подкатегории `Logon` (success + failure) через `auditpol`; создано пользовательское представление `Vektor-Security-Alerts`; выгружен файл `C:\Lab\vektor\docs\System-DC01-before-l2-010.evtx`; запущена служба `Wecsvc`, выполнена `wecutil qc`; создана подписка WEF на `WIN11-CL01` (System, Critical+Error), события идут в `ForwardedEvents`.
- **WIN11-CL01:** источник событий для WEF; в ходе «Сломай и почини» учётка `ivanov` была отключена и включена обратно (итоговое состояние — активна).
- **WIN10-CL02:** без изменений, проверено чтение журнала `Application` под `petrova`.
- **Хост:** снапшоты `before-l2-010` на трёх ВМ; запись в `stand-log.md`.
- Домен, AD, DNS-зона, DHCP — не менялись.

### Откат

В VMware Workstation на хосте: правый клик по ВМ → `Snapshot` → `Snapshot Manager` → выбрать `before-l2-010` → `Go to`. Через CLI:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-010
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-010
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-010
```

После отката удалить из `stand-log.md` запись про L2 №10 (или пометить «откатано»).

## 6. Ошибки новичков и безопасность

1. **Ошибка:** фильтровать через `Get-WinEvent | Where-Object { $_.Id -eq 4625 }` на большом журнале. **К чему приводит:** команда тянет весь журнал в память, на сервере с 100k событий это минуты и сотни мегабайт. **Как правильно:** `-FilterHashtable` или `-FilterXPath` — фильтрация на стороне службы EventLog.

2. **Ошибка:** искать причину только в `Application`. **К чему приводит:** падение службы видно в `System` (7031/7034), а в `Application` пусто. **Как правильно:** смотреть `System` + `Application` + при необходимости канал компонента (`Microsoft-Windows-.../Operational`).

3. **Ошибка:** «почистить журнал, чтобы не мешал». **К чему приводит:** потеря доказательств при инциденте; в рабочей среде — нарушение политики и потенциальные вопросы от ИБ. **Как правильно:** архивировать (`wevtutil epl`), увеличивать размер журнала, настраивать пересылку, но не очищать.

4. **Ошибка:** включить аудит «всего» (`auditpol /set /category:* /success:enable /failure:enable`). **К чему приводит:** журнал `Security` растёт гигабайтами, сервер тормозит, старое вытесняется новым. **Как правильно:** включать только нужные подкатегории (Logon, Account Logon, Account Management, Policy Change), размер журнала Security — 512 МБ и больше.

5. **Ошибка:** настраивать WEF без проверки WinRM. **К чему приводит:** подписка в статусе `Error`, события не идут. **Как правильно:** сначала `winrm quickconfig` и `wecutil qc` на коллекторе, потом подписка; проверять `Microsoft-Windows-EventCollector/Operational`.

6. **Ошибка:** считать, что 10016 (DCOM) — всегда проблема. **К чему приводит:** часы на «починку» безобидного шума. **Как правильно:** смотреть, какой компонент и какая учётка; часто это норма для системных служб.

7. **Ошибка:** давать пользователю права читать `Security`. **К чему приводит:** утечка данных аудита. **Как правильно:** `Security` читают только админы; для дежурной смены — пересылка нужных событий в отдельный канал/подписку.

**Безопасность.** В боевой среде нельзя: очищать `Security` (это фиксируется событием 1102 — «журнал аудита очищен», и приедет ИБ); отключать аудит ради производительности без согласования; хранить журналы только локально (при компрометации их сотрут — поэтому WEF/SIEM); открывать WinRM (5985) в интернет. На стенде мы включаем аудит и WEF «как есть», в рабочей среде это делается через GPO и с согласованием ИБ.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем журнал Security отличается от System и Application?**
Как задают: «Какие журналы в Event Viewer знаете, в чём разница?»
Ответ: «System — события ОС и драйверов: службы, питание, диск, время. Application — события приложений. Security — события аудита: входы, доступ к объектам, изменения учёток и политик. Security пишется только когда включён аудит через `auditpol` или GPO, и его нельзя очистить незаметно — очистка фиксируется событием 1102. На стенде я включал аудит Logon через `auditpol` и ловил 4624/4625».
Что хочет услышать: понимание, что Security — не «ещё один журнал», а результат настройки аудита.
Красный флаг: «Security — это про антивирус».

**Вопрос 2. Как найти причину падения службы?**
Как задают: «Служба на сервере периодически падает, ваши действия?»
Ответ: «Иду в System, фильтр по 7031/7034 за нужный период, смотрю имя службы и время. Дальше — канал компонента (`Microsoft-Windows-<компонент>/Operational`), Application на 1000/1001, и коррелирую с 6008/41 (некорректное завершение). Если есть WEF — смотрю на коллекторе в ForwardedEvents, чтобы видеть все машины сразу».
Что хочет услышать: системный подход, а не «перезапустить».
Красный флаг: «Перезагружу сервер».

**Вопрос 3. Что такое пересылка событий и зачем она нужна?**
Как задают: «Как собирать логи с 50 машин?»
Ответ: «Windows Event Forwarding: на коллекторе `wecutil qc`, создаётся подписка `Collector initiated`, клиенты шлют события по WinRM в канал ForwardedEvents. Бесплатно, встроено, не требует агентов. На стенде я поднял WEC на DC01 и подписал WIN11-CL01 — события появились в ForwardedEvents. Для больших объёмов и корреляции — SIEM, но WEF закрывает базовую потребность».
Что хочет услышать: знание, что WEF — штатный механизм, а не «поставить агент».
Красный флаг: «Настроить syslog на Windows» (без пояснений).

**Вопрос 4. Что такое Event ID 4625 и чем он отличается от 4624?**
Как задают: «Пользователь жалуется, что его выкидывает — куда смотреть?»
Ответ: «4624 — успешный вход, 4625 — неудачный. По 4625 видно учётку, тип входа, источник. Если 4625 идут пачкой с одной машины — либо пользователь забыл пароль, либо подбор. Если после 4625 идёт 4740 — учётка заблокирована политикой. На стенде я генерировал 4625 намеренно неверным паролем и находил его фильтром по Security».
Что хочет услышать: связку 4625 → 4740 и понимание, что это аудит, а не «магия».
Красный флаг: «4625 — это ошибка приложения».

**Вопрос 5. Как вы храните и передаёте журналы при разборе инцидента?**
Как задают: «Вендор просит логи, что отдадите?»
Ответ: «Выгружаю нужный канал в `.evtx` через `wevtutil epl`, прикладываю к заявке, указываю машину, период и что искали. Файл открывается на любой Windows через Open Saved Log. Если настроен WEF — дополнительно выгружаю ForwardedEvents с коллектора. В рабочей среде — с согласованием ИБ, потому что в логах могут быть персональные данные».
Что хочет услышать: аккуратность и понимание, что логи — доказательство.
Красный флаг: «Скину скриншот».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com), раздел «Windows Event Log» и «Windows Event Forwarding» — поиск: `Windows Event Forwarding site:learn.microsoft.com`, `Event Viewer custom views XPath`.
- **Microsoft Learn**, статья «Advanced security audit policy settings» — поиск: `advanced audit policy settings site:learn.microsoft.com`.
- **Microsoft Learn**, справка по командлету `Get-WinEvent` — поиск: `Get-WinEvent site:learn.microsoft.com`.
- **Microsoft Learn**, справка по `wevtutil` и `wecutil` — поиск: `wevtutil commands site:learn.microsoft.com`, `wecutil qc site:learn.microsoft.com`.
- **Microsoft Learn**, «Audit logon events» и «Audit account management» — поиск: `audit logon events site:learn.microsoft.com`.
- **Microsoft Learn**, «Windows security event IDs» (справочник по 4624/4625/4740 и др.) — поиск: `Windows security event IDs 4624 4625 site:learn.microsoft.com` `[ПРОВЕРИТЬ актуальный URL справочника]`.
- **Microsoft Learn**, «Event ID 1102 — The audit log was cleared» — поиск: `event 1102 audit log cleared site:learn.microsoft.com`.
