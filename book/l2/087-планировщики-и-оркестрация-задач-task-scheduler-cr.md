# Планировщики и оркестрация задач: Task Scheduler, cron, Jenkins/GitLab CI для рутины

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, понедельник, 09:12, срочность «средняя»:

> **Пользователь:** Иван Иванов (бухгалтерия), ВМ WIN11-CL01.
> **Что написал:** «Каждую ночь у меня на рабочем столе появляется файл `backup-ivanov-YYYYMMDD.zip`, а сегодня ещё и второй, `backup-ivanov-YYYYMMDD_1.zip`. Диск C: уже почти полный. Кто это делает и зачем? Уберите, пожалуйста, а то 1С не сохраняет документы».
> **Срочность:** средняя (работает, но место кончается).

Классика. Кто-то когда-то «наколдовал» резервную копию через Планировщик задач Windows, забыл про ротацию, и теперь каждую ночь на клиентском диске оседает по архиву. Через неделю — инцидент «нет места на C:», через две — «1С не открывается». И это только один из сотни сценариев: бэкапы, чистка логов, выгрузки из 1С, синхронизация справочников, сбор инвентаря, отчёты по почте, ротация сертификатов. Всё это — регулярные задачи, и делать их руками — путь к выгоранию и ошибкам.

После этой главы ты будешь уметь: заводить задачи в Планировщике Windows и в cron на Linux, читать их логи, отлаживать «почему не сработало», понимать, когда хватит cron, а когда пора выносить рутину в CI-систему (Jenkins/GitLab CI), и почему «оркестрация» — это не страшное слово, а просто «кто-то запускает задачи по расписанию и следит за результатом».

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Планировщик — это служба, которая держит в памяти (или в файле) список «что и когда запускать» и по таймеру стартует процессы. Разница между инструментами — в том, кто их запускает, где хранится расписание и как узнать, что задача упала.

```text
   ┌─────────────────────────── Windows ───────────────────────────┐
   │  Task Scheduler (служба Schedule, RPC/TCP 135 + динамика)     │
   │    ├─ триггеры (время, вход, событие, загрузка)               │
   │    ├─ действия (exe, скрипт, PowerShell)                      │
   │    ├─ условия (сеть, питание, простой)                        │
   │    └─ учётка запуска (SYSTEM / пользователь / gMSA)           │
   │  Хранилище: %SystemRoot%\System32\Tasks + реестр              │
   │  Логи: Event Log → Microsoft-Windows-TaskScheduler/Operational│
   └───────────────────────────────────────────────────────────────┘

   ┌─────────────────────────── Linux ─────────────────────────────┐
   │  cron (демон crond)  ← crontab -e / /etc/cron.d / anacron     │
   │  systemd timers      ← *.timer + *.service (OnCalendar=)      │
   │  at                  ← разовый запуск                         │
   │  Логи: journalctl -u cron, /var/log/syslog (Ubuntu)           │
   └───────────────────────────────────────────────────────────────┘

   ┌─────────────────────── Оркестрация ───────────────────────────┐
   │  Jenkins / GitLab CI: сервер + агенты (runner)                │
   │  Задача = job/pipeline, триггер = cron-строка или webhook     │
   │  Плюс: история запусков, артефакты, уведомления, права        │
   └───────────────────────────────────────────────────────────────┘
```

Ключевые понятия, которые надо держать в голове:

- **Триггер** — что запускает задачу (расписание, событие, ручной запуск).
- **Действие** — что именно выполняется (команда, скрипт, exe).
- **Контекст запуска** — от чьего имени и с какими правами. На Windows это критично: задача от `SYSTEM` не видит сетевые диски пользователя, задача от пользователя не работает, если он не залогинен (если не включён «Выполнять вне зависимости от входа»).
- **Идемпотентность** — повторный запуск не должен ломать систему. Скрипт «удалить старые бэкапы старше 7 дней» идемпотентен, «дописать строку в файл» — нет.
- **Логирование** — без него задача «тихо падает» месяцами.

Порты и протоколы, которые пригодятся: Task Scheduler управляется по RPC (TCP 135 + динамические порты), `schtasks` работает локально и удалённо через тот же RPC. cron — локальный демон, никаких портов. Jenkins по умолчанию слушает TCP 8080, GitLab CI — часть GitLab (HTTP/HTTPS 80/443). В нашем стенде Jenkins и GitLab CI пока не развёрнуты — это будет в L2 №98 и DevOps №17, поэтому в лабораторной мы работаем только с Task Scheduler и cron, а про CI говорим как про следующий шаг.

## 3. Аналогия из жизни

Представь диспетчерскую такси. У диспетчера есть журнал заказов (расписание), водители (действия) и правила («если клиент не вышел через 5 минут — звонить»). Диспетчер сам не водит — он только назначает. Если водитель не приехал, диспетчер фиксирует это в журнале (лог), но клиент всё равно ждёт. Планировщик — это диспетчер: он не выполняет работу, он её назначает и записывает результат. А оркестратор (Jenkins/GitLab CI) — это уже целая логистическая компания: у неё несколько диспетчеров, склад запчастей (артефакты), история всех поездок и телефон, по которому звонить, если что-то пошло не так.

Аналогия ломается на одном: диспетчер такси обычно не запускает водителя повторно, если тот упал, а планировщики умеют retry — и это иногда маскирует настоящую проблему.

## 4. Практика и команды

### 4.1. Task Scheduler через `schtasks` (Windows, CMD/PowerShell)

```cmd
schtasks /query /fo LIST /v /tn "\Vektor\NightlyBackup"
```

`/query` — показать, `/fo LIST /v` — подробный формат, `/tn` — имя задачи. Смотри поля **Status**, **Last Run Time**, **Last Result** (`0x0` — успех, `0x1` — ошибка, `0x41301` — задача выполняется). Вывод примерно такой:

```text
Folder: \Vektor
HostName:      WIN11-CL01
TaskName:      \Vektor\NightlyBackup
Status:        Ready
Last Run Time: 15.03.2026 02:00:00
Last Result:   0
```

### 4.2. Создать задачу из командной строки

```cmd
schtasks /create /tn "\Vektor\NightlyBackup" /tr "powershell.exe -NoProfile -File C:\Scripts\backup.ps1" /sc daily /st 02:00 /ru "SYSTEM" /rl HIGHEST /f
```

`/sc daily /st 02:00` — ежедневно в 02:00, `/ru "SYSTEM"` — от имени системы, `/rl HIGHEST` — с максимальными правами, `/f` — перезаписать если есть. В рабочей среде `SYSTEM` для бэкапа пользовательских данных — плохая идея: он не видит профиль `ivanov`. Правильнее — отдельная сервисная учётка с нужными правами.

### 4.3. Запустить и удалить задачу

```cmd
schtasks /run /tn "\Vektor\NightlyBackup"
schtasks /delete /tn "\Vektor\NightlyBackup" /f
```

`/run` — запустить немедленно (полезно для отладки), `/delete /f` — удалить без подтверждения.

### 4.4. PowerShell-эквиваленты (удобнее для сложных триггеров)

```powershell
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -File C:\Scripts\backup.ps1'
$trigger = New-ScheduledTaskTrigger -Daily -At 2:00am
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'NightlyBackup' -TaskPath '\Vektor\' -Action $action -Trigger $trigger -Principal $principal -Description 'Nightly backup of user profile'
```

`New-ScheduledTask*` — конструкторы объектов, `Register-ScheduledTask` — регистрирует. Так удобнее, когда триггеров несколько или нужны условия (`New-ScheduledTaskSettingsSet`).

### 4.5. Логи Task Scheduler

```powershell
Get-WinEvent -LogName 'Microsoft-Windows-TaskScheduler/Operational' -MaxEvents 50 |
  Where-Object { $_.Message -like '*NightlyBackup*' } |
  Select-Object TimeCreated, Id, LevelDisplayName, Message
```

Event ID 200 — «задача запущена», 201 — «действие запущено», 102 — «действие завершено с ошибкой», 203 — «действие завершено». Если журнал Operational отключён (по умолчанию он включён, но проверить стоит), включи через `wevtutil sl Microsoft-Windows-TaskScheduler/Operational /e:true`.

### 4.6. cron на UBU01

```bash
crontab -e
```

Открывает редактор для crontab текущего пользователя (`adm.student`). Строка формата `мин час день месяц день_недели команда`:

```text
# m h dom mon dow command
0 2 * * * /home/adm.student/scripts/backup.sh >> /var/log/vektor-backup.log 2>&1
```

`0 2 * * *` — каждый день в 02:00, `>>` — дописать в лог, `2>&1` — stderr туда же. Без `2>&1` ошибки уйдут в почту (которой на стенде нет) и ты их не увидишь.

### 4.7. Посмотреть, что в cron

```bash
crontab -l
sudo ls -l /etc/cron.d /etc/cron.daily
sudo systemctl status cron
```

`crontab -l` — список задач пользователя, `/etc/cron.d` — системные файлы задач, `systemctl status cron` — жив ли демон. Если демон `inactive` — ни одна задача не выполнится, и это первое, что надо проверить.

### 4.8. systemd timer (современная альтернатива cron)

```bash
sudo systemctl list-timers --all
```

Показывает все таймеры: когда следующий запуск, когда последний. Таймеры удобнее cron тем, что логи идут в journald (`journalctl -u mytask.service`) и есть зависимости от других юнитов. Подробнее — в L2 №54.

### 4.9. Проверить, что задача реально отработала

```bash
sudo journalctl -u cron --since "today" | tail -50
sudo grep CRON /var/log/syslog | tail -20
```

В Ubuntu 24.04 cron пишет в syslog (journald). Строки вида `(adm.student) CMD (/home/adm.student/scripts/backup.sh)` — задача запущена. Если строки есть, а скрипт «не сработал» — проблема внутри скрипта, а не в cron.

### 4.10. Оркестрация: что даёт Jenkins/GitLab CI

Пока на стенде их нет, но принцип важно понять заранее. Jenkins и GitLab CI — это те же планировщики, только с обвязкой: история запусков, артефакты (файлы результата), уведомления, права по проектам, параллельный запуск на нескольких агентах. Расписание задаётся cron-строкой (`H 2 * * *` в Jenkins, `schedule:` в `.gitlab-ci.yml`), а «действие» — это шаги пайплайна. Когда рутина перестаёт быть «один скрипт на одной машине» и становится «десять скриптов на десяти серверах с отчётом в чат» — пора смотреть в сторону CI. Подробнее — в L2 №98 и DevOps №17.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком, трек L2 пройден до №86 включительно.
- Домен `corp.vektor.lab` работает, DC01 и DC02 в домене, репликация в порядке.
- WIN11-CL01 и WIN10-CL02 в домене, вход доменными учётками.
- UBU01 доступен по SSH, `adm.student` с sudo.
- На WIN11-CL01 есть папка `C:\Scripts` (создай, если нет).
- Jenkins и GitLab CI на стенде **отсутствуют** — в лабораторной их не трогаем.

### Снапшот

В VMware Workstation на хосте: для **WIN11-CL01** и **UBU01** сделай снапшот с именем `before-l2-087`. Через GUI: правый клик по ВМ → Snapshot → Take Snapshot. Через `vmrun`:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-087
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-087
```

[ПРОВЕРИТЬ] точный синтаксис `vmrun snapshot` в твоей версии VMware Workstation — параметры могут отличаться.

### Шаги

1. **WIN11-CL01, PowerShell от `adm.student`.** Создай папку и тестовый скрипт:

    ```powershell
    New-Item -ItemType Directory -Path C:\Scripts -Force | Out-Null
    @'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $out = "C:\Scripts\logs\run-$stamp.log"
    New-Item -ItemType Directory -Path C:\Scripts\logs -Force | Out-Null
    "Started at $(Get-Date)" | Out-File $out
    "User: $env:USERNAME" | Out-File $out -Append
    "Computer: $env:COMPUTERNAME" | Out-File $out -Append
    "Done at $(Get-Date)" | Out-File $out -Append
    '@ | Out-File C:\Scripts\hello.ps1 -Encoding UTF8
    ```

    Ожидаемо: файл `C:\Scripts\hello.ps1` создан.

2. **WIN11-CL01.** Зарегистрируй задачу через `schtasks`:

    ```cmd
    schtasks /create /tn "\Vektor\Hello" /tr "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Scripts\hello.ps1" /sc daily /st 03:00 /ru "SYSTEM" /rl HIGHEST /f
    ```

    Ожидаемо: `SUCCESS: The scheduled task "\Vektor\Hello" has successfully been created.` (примерно).

3. **WIN11-CL01.** Запусти задачу немедленно и проверь результат:

    ```cmd
    schtasks /run /tn "\Vektor\Hello"
    schtasks /query /tn "\Vektor\Hello" /fo LIST /v
    ```

    Ожидаемо: `Status: Ready` или `Running`, `Last Result: 0` через несколько секунд, в `C:\Scripts\logs` появился файл `run-*.log`.

4. **WIN11-CL01.** Посмотри журнал Task Scheduler:

    ```powershell
    Get-WinEvent -LogName 'Microsoft-Windows-TaskScheduler/Operational' -MaxEvents 30 |
      Where-Object { $_.Message -like '*Hello*' } |
      Select-Object TimeCreated, Id, LevelDisplayName
    ```

    Ожидаемо: события 200 (запуск) и 102/203 (завершение). Если журнал пуст — включи его через `wevtutil sl Microsoft-Windows-TaskScheduler/Operational /e:true` и повтори.

5. **UBU01, SSH от `adm.student`.** Создай скрипт и лог-папку:

    ```bash
    mkdir -p ~/scripts ~/logs
    cat > ~/scripts/hello.sh <<'EOF'
    #!/bin/bash
    echo "Started at $(date)" >> ~/logs/hello.log
    echo "User: $(whoami)" >> ~/logs/hello.log
    echo "Host: $(hostname)" >> ~/logs/hello.log
    echo "Done at $(date)" >> ~/logs/hello.log
    EOF
    chmod +x ~/scripts/hello.sh
    ```

    Ожидаемо: скрипт исполняемый, `~/logs` создана.

6. **UBU01.** Добавь задачу в cron:

    ```bash
    ( crontab -l 2>/dev/null; echo "*/5 * * * * /home/adm.student/scripts/hello.sh >> /home/adm.student/logs/cron.out 2>&1" ) | crontab -
    crontab -l
    ```

    Ожидаемо: в выводе `crontab -l` строка `*/5 * * * * /home/adm.student/scripts/hello.sh ...`. Задача будет запускаться каждые 5 минут.

7. **UBU01.** Проверь, что cron жив и задача отработала:

    ```bash
    systemctl status cron --no-pager
    sudo journalctl -u cron --since "10 min ago" | tail -20
    tail -5 ~/logs/hello.log
    ```

    Ожидаемо: `cron` в состоянии `active (running)`, в journald строки `(adm.student) CMD (...)`, в `hello.log` — записи с интервалом 5 минут (подожди 5–10 минут).

8. **UBU01.** Проверь systemd timers (для сравнения):

    ```bash
    systemctl list-timers --all --no-pager | head -20
    ```

    Ожидаемо: список таймеров системы (apt-daily, logrotate и т.п.). Наши задачи там не появятся — мы их завели в cron.

9. **WIN11-CL01.** Запиши в журнал `C:\Lab\vektor\stand-log.md`:

    ```markdown
    ## L2 №87 — Планировщики
    - WIN11-CL01: создана задача `\Vektor\Hello` (SYSTEM, daily 03:00), скрипт `C:\Scripts\hello.ps1`, логи в `C:\Scripts\logs`
    - UBU01: cron-задача `*/5 * * * *` для `~/scripts/hello.sh`, логи в `~/logs/hello.log`
    - Jenkins/GitLab CI на стенде нет (будут в L2 №98 / DevOps №17)
    ```

    Ожидаемо: журнал обновлён, изменения зафиксированы.

### Проверка

- [ ] На WIN11-CL01 задача `\Vektor\Hello` видна в `schtasks /query /tn "\Vektor\Hello"`.
- [ ] `Last Result` = `0`, в `C:\Scripts\logs` есть хотя бы один `run-*.log`.
- [ ] В журнале `Microsoft-Windows-TaskScheduler/Operational` есть события по задаче.
- [ ] На UBU01 `crontab -l` содержит строку с `hello.sh`.
- [ ] `systemctl status cron` — `active (running)`.
- [ ] В `~/logs/hello.log` есть записи с интервалом ~5 минут.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия), ВМ WIN11-CL01.
> **Что написал:** «Ночью на рабочем столе опять появился `backup-ivanov-20260315.zip`, а вчера был `backup-ivanov-20260314.zip`. Диск C: забит, 1С ругается на нехватку места. Уберите это».
> **Срочность:** высокая.

**Как воспроизвести поломку** (на WIN11-CL01, от `adm.student`):

1. Создай скрипт, который делает «бэкап» в профиль пользователя и не чистит старое:

    ```powershell
    @'
    $stamp = Get-Date -Format 'yyyyMMdd'
    $src = "C:\Users\ivanov\Documents"
    $dst = "C:\Users\ivanov\Desktop\backup-ivanov-$stamp.zip"
    if (Test-Path $src) {
        Compress-Archive -Path "$src\*" -DestinationPath $dst -Force
    }
    '@ | Out-File C:\Scripts\bad-backup.ps1 -Encoding UTF8
    ```

2. Зарегистрируй задачу от имени `ivanov` (чтобы она видела его профиль):

    ```cmd
    schtasks /create /tn "\Vektor\IvanovBackup" /tr "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Scripts\bad-backup.ps1" /sc daily /st 02:00 /ru "VEKTOR\ivanov" /rp "Lab#2026-vektor" /f
    ```

    [ПРОВЕРИТЬ] что у `ivanov` есть право «Log on as batch job» — по умолчанию доменные пользователи его имеют, но в некоторых политиках оно отключено.

3. Запусти задачу вручную: `schtasks /run /tn "\Vektor\IvanovBackup"`. На рабочем столе `ivanov` появится `backup-ivanov-YYYYMMDD.zip`.

**Диагностика:**

1. На WIN11-CL01 под `adm.student`:

    ```powershell
    schtasks /query /fo LIST /v | Select-String -Pattern 'TaskName|Task To Run|Run As User|Last Run|Last Result' -Context 0,0
    ```

    Ищем задачи, которые пишут в профиль `ivanov` или запускаются от его имени. Находим `\Vektor\IvanovBackup`.

2. Смотрим, что именно делает задача:

    ```powershell
    (Get-ScheduledTask -TaskPath '\Vektor\' -TaskName 'IvanovBackup').Actions | Format-List *
    Get-Content C:\Scripts\bad-backup.ps1
    ```

    Видим: `Compress-Archive` без удаления старых архивов.

3. Проверяем, сколько места занимают архивы:

    ```powershell
    Get-ChildItem C:\Users\ivanov\Desktop\backup-ivanov-*.zip | Measure-Object Length -Sum
    ```

**Решение:**

1. Останавливаем и удаляем задачу:

    ```cmd
    schtasks /end /tn "\Vektor\IvanovBackup"
    schtasks /delete /tn "\Vektor\IvanovBackup" /f
    ```

2. Удаляем старые архивы (согласовав с пользователем — это его данные):

    ```powershell
    Get-ChildItem C:\Users\ivanov\Desktop\backup-ivanov-*.zip | Remove-Item -Force
    ```

3. Правильное решение: бэкап пользовательских данных должен делаться **на сервере** (FS01, DC01 — там уже настроен Windows Server Backup из L1 №48), а не на клиенте. Если нужен локальный — с ротацией:

    ```powershell
    Get-ChildItem C:\Backups\ivanov\*.zip |
      Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-7) } |
      Remove-Item -Force
    ```

**Ответ пользователю:**

> Иван, добрый день. Нашли причину: на вашем компьютере была настроена задача, которая каждую ночь делала архив документов на рабочий стол и не удаляла старые. Задачу отключили, старые архивы удалили. Резервные копии ваших документов делаются на сервере FS01 — там всё в порядке. Если понадобится восстановить что-то из старых версий — напишите, поможем.

**Закрытие заявки:** категория «Планировщик задач», решение «удалена некорректная задача, старые архивы удалены, бэкап перенесён на серверную инфраструктуру», привязка к базе знаний (статья «Планировщик задач: как найти и отключить задачу пользователя»).

### Что изменилось на стенде

- **WIN11-CL01:** создана задача `\Vektor\Hello` (SYSTEM, daily 03:00), скрипт `C:\Scripts\hello.ps1`, папка `C:\Scripts\logs`. В ходе «сломай и почини» создавалась и удалена задача `\Vektor\IvanovBackup`, скрипт `C:\Scripts\bad-backup.ps1` остался (можно удалить).
- **UBU01:** в crontab пользователя `adm.student` добавлена задача `*/5 * * * *` для `~/scripts/hello.sh`, логи в `~/logs/hello.log` и `~/logs/cron.out`.
- **DC01, DC02, FS01, WIN10-CL02, остальные ВМ:** без изменений.
- **Домен, учётки, адреса, папки:** без изменений.
- **Jenkins, GitLab CI:** не разворачивались (будут в L2 №98 / DevOps №17).

### Откат

В VMware Workstation: правый клик по WIN11-CL01 → Snapshot Manager → выбери `before-l2-087` → Revert. То же для UBU01. Через `vmrun`:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-087
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-087
```

[ПРОВЕРИТЬ] синтаксис `revertToSnapshot` в твоей версии VMware. После отката не забудь откатить и запись в `stand-log.md` (или пометь её как «откатано»).

## 6. Ошибки новичков и безопасность

1. **Задача от `SYSTEM` для пользовательских данных.** → `SYSTEM` не видит профиль `ivanov`, скрипт молча падает или пишет в `C:\Windows\System32`. → Для пользовательских данных — сервисная учётка с нужными правами или запуск от имени пользователя с «Выполнять вне зависимости от входа».
2. **Нет логирования.** → Задача «тихо падает» месяцами, узнаёшь от пользователя. → Всегда `>> log 2>&1` в cron и `Start-Transcript`/`Out-File` в PowerShell-скриптах.
3. **Нет ротации.** → Диск забивается, как в заявке Ивана. → В каждом скрипте бэкапа — блок удаления старых файлов по возрасту или количеству.
4. **Задача от пользователя без «Выполнять вне зависимости от входа».** → Пока пользователь не залогинен, задача не работает. → В свойствах задачи на вкладке «Общие» включи соответствующую опцию (в `schtasks` — `/ru` + `/rp` + настройки через PowerShell `New-ScheduledTaskSettingsSet`).
5. **cron без полного пути.** → `backup.sh: command not found`, потому что PATH у cron минимальный. → Всегда полные пути: `/home/adm.student/scripts/backup.sh`, `/usr/bin/python3`.
6. **cron без `2>&1`.** → Ошибки уходят в почту, которой нет, и ты их не видишь. → Всегда перенаправляй stderr в лог.
7. **Задача сработала дважды.** → Дубликаты бэкапов, конфликты. → Проверяй, что задача не запускается параллельно (`MultipleInstances` в Task Scheduler, `flock` в cron).
8. **Правишь задачу «на живую» без теста.** → Сломал ночной бэкап, узнал через неделю. → Сначала `schtasks /run` вручную, смотришь лог, потом оставляешь.

### Безопасность

- **Не храни пароли в скриптах и в аргументах задач.** В `schtasks /create /rp` пароль виден в истории команд и в логах. В рабочей среде — gMSA (group Managed Service Account) для задач Windows и секреты в vault (L2 №76).
- **Не давай задачам `Highest` без необходимости.** Задача от `SYSTEM` с максимальными правами — это вектор атаки: если скрипт в `C:\Scripts` доступен на запись обычному пользователю, он подменит его и получит SYSTEM.
- **Права на папку со скриптами.** `C:\Scripts` должна быть доступна на запись только админам. На стенде это не критично, в бою — критично.
- **cron от `root` — только когда действительно нужно.** Задача от `adm.student` с sudo внутри скрипта — плохая практика; лучше отдельный systemd-юнит с нужными правами.
- **Не запускай скачанные скрипты «просто попробовать».** Даже на стенде — привычка плохая.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем Task Scheduler отличается от cron и когда что использовать?»**

Ответ: «Task Scheduler — служба Windows, умеет триггеры по времени, событиям, входу пользователя, условиям (сеть, питание), запуск от разных учёток, интеграцию с Event Log. cron — демон Linux, простой формат расписания, минимум условий, логи в syslog/journald. Использую по среде: на Windows — Task Scheduler, на Linux — cron или systemd timers. systemd timers предпочтительнее, когда нужны зависимости от других юнитов и логи в journald».

*Что хочет услышать интервьюер:* что ты не путаешь инструменты и понимаешь их сильные стороны.
*Красный флаг:* «cron везде, на Windows через WSL» — непонимание среды.

**Вопрос 2. «Задача в Task Scheduler не выполняется. Как диагностировать?»**

Ответ: «Смотрю `schtasks /query /tn ... /fo LIST /v` — Last Run Time, Last Result. Если Last Result не 0 — расшифровываю код. Дальше журнал `Microsoft-Windows-TaskScheduler/Operational` — события 200/201/102/203. Проверяю учётку запуска: есть ли право Log on as batch job, видит ли она нужные пути. Проверяю условия задачи: сеть, питание, простой. Запускаю вручную `schtasks /run` и смотрю, что происходит. Если вручную работает, а по расписанию нет — почти всегда контекст (учётка, профиль, сетевой диск)».

*Что хочет услышать интервьюер:* системный подход, а не «перезагрузил и заработало».
*Красный флаг:* «удалил и создал заново» без диагностики.

**Вопрос 3. «Почему cron-задача работает вручную, но не по расписанию?»**

Ответ: «Самое частое — окружение. У cron минимальный PATH, нет переменных профиля, другой HOME. Скрипт, который в интерактивной сессии находит `python3` или `aws`, в cron его не найдёт. Решение: полные пути в скрипте, явное указание PATH в crontab, логирование stderr. Второе — права: cron работает от пользователя, у которого может не быть доступа к файлу. Третье — демон cron не запущен (`systemctl status cron`)».

*Что хочет услышать интервьюер:* понимание разницы между интерактивной сессией и cron-контекстом.
*Красный флаг:* «cron глючит» — без конкретики.

**Вопрос 4. «Когда пора выносить рутину из cron/Task Scheduler в Jenkins или GitLab CI?»**

Ответ: «Когда задач становится много и они связаны: нужна история запусков, артефакты, уведомления, права по проектам, параллельный запуск на нескольких агентах, версионирование скриптов вместе с пайплайном. Одиночный скрипт на одной машине — cron/Task Scheduler. Десять скриптов на десяти серверах с отчётом в чат — CI. Плюс CI даёт единую точку аудита: кто, когда, что запускал».

*Что хочет услышать интервьюер:* понимание границы «простое расписание» vs «оркестрация».
*Красный флаг:* «всё в Jenkins» или «всё в cron» без аргументов.

**Вопрос 5. «Как сделать задачу идемпотентной и безопасной?»**

Ответ: «Идемпотентность — повторный запуск не ломает систему: удаление старых файлов по возрасту, а не дописывание в файл; проверка «уже сделано?» перед действием. Безопасность — минимальные права (не SYSTEM, если хватит сервисной учётки), секреты не в скрипте (gMSA, vault), папка со скриптами доступна на запись только админам, логирование каждого шага, ротация логов».

*Что хочет услышать интервьюер:* что ты думаешь о повторных запусках и о правах, а не только «чтобы работало».
*Красный флаг:* «пароль в скрипте, зато работает».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com): раздел «Task Scheduler» → «Task Scheduler Reference», статьи «schtasks commands», «Register-ScheduledTask». Поиск: `schtasks create task scheduler windows server`.
- **Microsoft Learn**: «Microsoft-Windows-TaskScheduler/Operational» — список Event ID. Поиск: `task scheduler operational log event ids`.
- **Ubuntu Documentation** (documentation.ubuntu.com): раздел «Server» → «Cron» / «Scheduled tasks». Поиск: `ubuntu server cron scheduled tasks`.
- **man-страницы** (`man 5 crontab`, `man 8 cron`, `man systemd.timer`) — на UBU01 доступны локально, самый точный источник по формату.
- **freedesktop.org** (www.freedesktop.org): «systemd.timer» — официальная документация по таймерам. Поиск: `systemd timer OnCalendar`.
- **Jenkins** (www.jenkins.io): «Pipeline Syntax» → «Triggers» (cron-синтаксис). Поиск: `jenkins pipeline cron trigger`. [ПРОВЕРИТЬ] актуальность раздела в текущей версии.
- **GitLab Docs** (docs.gitlab.com): «CI/CD pipelines» → «Pipeline schedules». Поиск: `gitlab ci pipeline schedules`. [ПРОВЕРИТЬ] актуальность раздела в текущей версии.
