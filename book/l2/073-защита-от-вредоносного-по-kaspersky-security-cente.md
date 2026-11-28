# Защита от вредоносного ПО: Kaspersky Security Center, Dr.Web, Defender for Endpoint — централизованное управление

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, утро понедельника:

> **Пользователь:** Иванов, бухгалтерия
> **ВМ:** WIN11-CL01
> **Что написал:** «Открыл счёт из письма от контрагента, Excel не открылся, вместо него выскочило окно с просьбой включить макросы. Я нажал "Разрешить". Теперь компьютер тормозит, вентилятор шумит, а в браузере открылась какая-то страница с оплатой. Срочно, у меня закрытие месяца!»
> **Срочность:** Высокая

Это классика. Пользователь нажал «Разрешить макросы» — и на рабочей станции бухгалтера, где лежат зарплатные ведомости и платёжки, поселился макровирус. Вопрос не в том, «есть ли антивирус» (он есть, Defender встроен в Windows 11), а в том, **управляется ли он централизованно**: увидел ли кто-то этот инцидент до звонка, заблокировался ли файл, есть ли карантин, можно ли откатить, и не придётся ли обходить все 50 машин «Вектора» руками.

В реальной работе L2/сисадмин почти никогда не ставит антивирус по одному. Он управляет **парком** через центральную консоль: раздаёт политики, смотрит сводку заражений, разбирается с карантином, настраивает исключения, чтобы 1С и КриптоПро не падали от ложных срабатываний. В России это чаще всего Kaspersky Security Center (KSC) или Dr.Web Enterprise Security Suite; в международных компаниях — Microsoft Defender for Endpoint. Принципы у всех одинаковые: **агент на хосте + сервер управления + политики + события**.

После этой главы ты будешь понимать архитектуру централизованной антивирусной защиты, уметь настроить базовое управление на стенде «Вектора» (на встроенном Defender через GPO и PowerShell — это единственное, что реально работает без покупки лицензии), читать события заражений, разбирать карантин и грамотно отвечать на собеседовании про KSC и Dr.Web.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Любое корпоративное антивирусное решение — это **двухуровневая (иногда трёхуровневая) система**.

```text
        +----------------------+          +----------------------+
        |  Консоль админа      |          |  Сервер управления   |
        |  (MMC / веб / KSC)   |<-------->|  (KSC / Dr.Web ESS / |
        |                      |  TCP 13000|  Defender portal)   |
        +----------------------+          +----------+-----------+
                                                     |
                                    политики, задачи | события, телеметрия
                                                     | TCP 13000 / 443 / 80
              +------------------+-------------------+------------------+
              |                  |                                      |
        +-----v------+     +-----v------+                        +------v-----+
        | WIN11-CL01 |     | WIN10-CL02 |   ...                  |  DC01      |
        | агент      |     | агент      |                        | агент      |
        +------------+     +------------+                        +------------+
```

**Ключевые компоненты:**

- **Агент (endpoint agent)** — служба на каждой машине. Ловит файлы, процессы, поведение, сетевые соединения. У Kaspersky это «Kaspersky Endpoint Security for Windows» + «Network Agent», у Dr.Web — «Dr.Web Enterprise Agent», у Microsoft — встроенный Defender + «Defender for Endpoint onboarding».
- **Сервер управления** — хранит политики, задачи, карантин, события. У KSC это отдельный Windows-сервер с SQL-базой; у Dr.Web ESS — сервер на Windows/Linux; у Defender for Endpoint — облако Microsoft (никакого локального сервера).
- **Консоль** — MMC-оснастка (KSC), веб-интерфейс (Dr.Web, Defender portal) или PowerShell-модуль.
- **Политика** — набор правил: что сканировать, что делать при обнаружении (лечить/удалять/карантин), какие папки исключить, как часто обновлять базы.
- **Задача** — разовое или регулярное действие: «обновить базы», «просканировать всю машину», «отправить отчёт».

**Порты и протоколы (типичные, `[ПРОВЕРИТЬ]` в твоей версии):**

| Компонент | Порт | Назначение |
|-----------|------|-----------|
| KSC Network Agent | TCP 13000 | агент ↔ сервер |
| KSC веб-консоль | TCP 443 / 8080 | админ ↔ сервер |
| Dr.Web ESS | TCP 443 / 2193 | агент ↔ сервер `[ПРОВЕРИТЬ]` |
| Defender for Endpoint | TCP 443 | агент ↔ облако Microsoft |
| Обновление баз | TCP 80/443 | к вендорскому серверу или KSC-реплике |

**Что важно понять про логику работы.** Антивирус — это не «файрвол от вирусов», а **конвейер решений**: файл попал на диск → проверка по сигнатурам → эвристика → поведенческий анализ (что процесс делает) → решение (allow / block / quarantine / delete). Централизация добавляет пятый этап: **событие уходит на сервер**, где админ видит его в сводке и может отреагировать. Без сервера ты узнаёшь о заражении только когда пользователь позвонит.

**Три модели развёртывания, которые надо различать:**

1. **Локальный сервер (KSC, Dr.Web ESS)** — полный контроль, работает в изолированной сети, но требует своей инфраструктуры и обслуживания.
2. **Облако (Defender for Endpoint, Kaspersky Endpoint Security Cloud)** — быстро, без сервера, но нужен интернет и данные уходят вендору. Для госструктур РФ часто неприемлемо.
3. **Встроенный + GPO (Defender + групповые политики)** — бесплатно, работает в любом домене, но управление ограничено тем, что умеет GPO. Именно это мы и сделаем на стенде.

## 3. Аналогия из жизни

Представь больницу. **Агент** — это санитар на каждом этаже: он первым видит, что кто-то чихает, и решает — изолировать или пропустить. **Сервер управления** — это главврач: он рассылает инструкции («всем отделениям с понедельника проверять температуру дважды в день»), собирает сводку по этажам и знает, где вспышка. **Политика** — это та самая инструкция. **Карантин** — изолятор: пациента не выгнали на улицу, но и в общий коридор не пускают, пока не разберутся. **Исключения** — список тех, кому по медицинским показаниям разрешено не измерять температуру (у нас это будут папки 1С и КриптоПро).

Аналогия ломается на одном: санитар может ошибиться и изолировать здорового (ложное срабатывание), а главврач — не заметить, что санитар спит (агент отключён). В реальной жизни именно эти две проблемы — ложные срабатывания и «молчащий» агент — съедают больше всего времени L2.

## 4. Практика и команды

На стенде «Вектора» платных KSC и Dr.Web нет (только evaluation, а KSC evaluation требует отдельного сервера, которого в хронологии нет). Поэтому **практикуемся на встроенном Microsoft Defender**, управляя им через PowerShell и GPO — это ровно тот же принцип «централизованное управление», только сервером выступает DC01 с групповыми политиками. KSC и Dr.Web разбираем в теории и на собеседовании.

### 4.1. Состояние Defender на клиенте (PowerShell, WIN11-CL01)

```powershell
Get-MpComputerStatus
```

Ключевые поля вывода (примерно):

```text
AMServiceEnabled                : True
AntivirusEnabled                : True
RealTimeProtectionEnabled       : True
AntivirusSignatureVersion       : 1.415.xxx.0
AntivirusSignatureLastUpdated   : 12.05.2026 08:14:22
QuickScanStartTime              : ...
FullScanStartTime               : ...
```

Смотрим: `RealTimeProtectionEnabled` (защита в реальном времени), `AntivirusSignatureVersion` и дату обновления баз. Если дата старая — базы не обновляются, это отдельная заявка.

### 4.2. Список угроз и история обнаружений

```powershell
Get-MpThreatDetection | Sort-Object InitialDetectionTime -Descending | Select-Object -First 10
Get-MpThreat
```

`Get-MpThreatDetection` — конкретные срабатывания (файл, время, действие), `Get-MpThreat` — сводка по угрозам. Это то, что ты смотришь первым делом по заявке «тормозит компьютер».

### 4.3. Карантин

```powershell
Get-MpThreatDetection | Where-Object {$_.ActionSuccess -eq $true} | Select-Object ThreatID, Resources
```

Восстановление из карантина (только если уверен, что это ложное срабатывание):

```powershell
# Восстановить файл по ThreatID (пример; ID берётся из Get-MpThreatDetection)
Restore-MpThreat -ThreatID <ID>
```

`[ПРОВЕРИТЬ]` синтаксис `Restore-MpThreat` в твоей версии Windows — в некоторых сборках параметр называется иначе. В GUI: **Безопасность Windows → Защита от вирусов и угроз → Журнал защиты**.

### 4.4. Ручной запуск сканирования

```powershell
Start-MpScan -ScanType QuickScan
Start-MpScan -ScanType FullScan
Start-MpScan -ScanType CustomScan -ScanPath "C:\Users\ivanov\Downloads"
```

`-ScanType` принимает `QuickScan`, `FullScan`, `CustomScan`. Быстрое сканирование — 5–15 минут, полное — часы, кастомное — по конкретной папке (идеально для разбора заявки).

### 4.5. Обновление баз

```powershell
Update-MpSignature
```

Если не обновляется — проверь доступ к `https://go.microsoft.com` (TCP 443) и настройки прокси. На стенде интернет через NAT VMnet8.

### 4.6. Исключения (то, что спасает 1С и КриптоПро)

```powershell
Add-MpPreference -ExclusionPath "C:\Program Files\1cv8"
Add-MpPreference -ExclusionPath "C:\Program Files\Crypto Pro"
Add-MpPreference -ExclusionProcess "1cv8.exe"
Get-MpPreference | Select-Object ExclusionPath, ExclusionProcess
```

`-ExclusionPath` — папка, `-ExclusionProcess` — процесс. **Осторожно:** исключения — это дыра в защите. В рабочей среде каждое исключение согласовывается и документируется, иначе через папку `C:\Temp` проедет любой вирус.

### 4.7. Настройка через GPO (централизованно, с DC01)

На DC01 в **Group Policy Management** создаём GPO `Defender-Policy` на OU `Company` (или на `Компьютеры`):

```text
Computer Configuration → Administrative Templates → Windows Components →
Microsoft Defender Antivirus → Real-time Protection
  → Turn off real-time protection = Disabled
  → Turn on behavior monitoring = Enabled

Microsoft Defender Antivirus → Scan
  → Specify the maximum percentage of CPU utilization during a scan = 50

Microsoft Defender Antivirus → Exclusions
  → Path Exclusions = C:\Program Files\1cv8
  → Process Exclusions = 1cv8.exe
```

На клиенте:

```powershell
gpupdate /force
gpresult /h C:\Support\Tickets\gpresult-defender.html
```

В отчёте `gpresult` ищем применённую политику `Defender-Policy`. Это и есть «централизованное управление» в чистом виде: один раз настроил на DC01 — применилось на всех машинах OU.

### 4.8. Проверка, что агент «жив» (Linux-аналог для сравнения)

На UBU01 (Linux) встроенного антивируса нет, но есть `clamav` — бесплатный сканер, ставится через `apt`:

```bash
sudo apt update && sudo apt install -y clamav
sudo freshclam
sudo clamscan -r /home/adm.student
```

`freshclam` обновляет базы, `clamscan -r` рекурсивно сканирует. Это не замена KSC, но показывает принцип «агент + базы + сканирование» на Linux. `[ПРОВЕРИТЬ]` доступность зеркал ClamAV из РФ — при недоступности используй локальное зеркало или официальный репозиторий Ubuntu.

### 4.9. События в журнале Windows

```powershell
Get-WinEvent -LogName "Microsoft-Windows-Windows Defender/Operational" -MaxEvents 20 |
  Where-Object {$_.Id -in 1116,1117,1118,1119} |
  Select-Object TimeCreated, Id, Message
```

ID `1116` — обнаружена угроза, `1117` — действие выполнено, `1118` — не удалось выполнить, `1119` — критическая ошибка. Это то, что ты смотришь при разборе инцидента.

### 4.10. Отключение Defender (только для теста, не в бою!)

```powershell
Set-MpPreference -DisableRealtimeMonitoring $true
```

**Никогда не делай так в рабочей среде.** На стенде — только чтобы воспроизвести поломку в разделе 5. Обратно:

```powershell
Set-MpPreference -DisableRealtimeMonitoring $false
```

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком, L2 пройден до урока 72 включительно.
- DC01 (10.10.10.10) — контроллер домена `corp.vektor.lab`, роли AD DS, DNS, DHCP, GPO работают.
- WIN11-CL01 (DHCP, домен) — рабочая станция ivanov, доменная учётка.
- WIN10-CL02 (DHCP, домен) — рабочая станция petrova.
- UBU01 (10.10.10.30) — Ubuntu Server, SSH, `adm.student`.
- На DC01 есть OU `Company` с подразделениями `Бухгалтерия`, `HR`, `Склад`, `IT` и OU `Компьютеры`.
- На WIN11-CL01 установлены учебная 1С (файловый режим) и КриптоПро CSP (демо) — из L1 №52–61.

### Снапшот

В VMware Workstation на каждой затрагиваемой ВМ (**DC01, WIN11-CL01, WIN10-CL02, UBU01**) сделай снапшот с именем `before-l2-073`. Через GUI: **VM → Snapshot → Take Snapshot**. Через `vmrun`:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-073
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-073
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-073
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-073
```

`[ПРОВЕРИТЬ]` точные имена `.vmx` в твоей папке `C:\Lab\vektor\VMs\<имя ВМ>`.

### Шаги

1. **WIN11-CL01, PowerShell от adm.student.** Смотрим текущее состояние Defender:

    ```powershell
    Get-MpComputerStatus | Select-Object AMServiceEnabled, RealTimeProtectionEnabled, AntivirusSignatureVersion, AntivirusSignatureLastUpdated
    ```

    Ожидаемо: `AMServiceEnabled = True`, `RealTimeProtectionEnabled = True`, версия баз и дата обновления не старше пары дней (если старше — выполни `Update-MpSignature`).

2. **WIN11-CL01.** Смотрим историю обнаружений (скорее всего пусто):

    ```powershell
    Get-MpThreatDetection
    Get-MpThreat
    ```

    Ожидаемо: пустой вывод или одна-две старые записи от учебных срабатываний.

3. **WIN11-CL01.** Проверяем, что Defender не отключён политикой:

    ```powershell
    Get-MpPreference | Select-Object DisableRealtimeMonitoring, ExclusionPath, ExclusionProcess
    ```

    Ожидаемо: `DisableRealtimeMonitoring = False`, исключений нет.

4. **DC01, Group Policy Management.** Создаём GPO `Defender-Policy` и линкуем на OU `Компьютеры`. Внутри настраиваем:
    - `Computer Configuration → Administrative Templates → Windows Components → Microsoft Defender Antivirus → Real-time Protection → Turn off real-time protection = Disabled`
    - `Microsoft Defender Antivirus → Scan → Specify the maximum percentage of CPU utilization during a scan = 50`
    - `Microsoft Defender Antivirus → Exclusions → Path Exclusions = C:\Program Files\1cv8`
    - `Microsoft Defender Antivirus → Exclusions → Process Exclusions = 1cv8.exe`

    Ожидаемо: GPO создан, прилинкован, в `Security Filtering` — `Authenticated Users`.

5. **WIN11-CL01.** Применяем политику и проверяем:

    ```powershell
    gpupdate /force
    gpresult /h C:\Support\Tickets\gpresult-defender.html
    Get-MpPreference | Select-Object ExclusionPath, ExclusionProcess, ScanAvgCPULoadFactor
    ```

    Ожидаемо: в `gpresult` появилась `Defender-Policy`, в `Get-MpPreference` — `ExclusionPath = C:\Program Files\1cv8`, `ExclusionProcess = 1cv8.exe`, `ScanAvgCPULoadFactor = 50`.

6. **WIN10-CL02.** Повторяем проверку — политика должна приехать и сюда (OU `Компьютеры`):

    ```powershell
    gpupdate /force
    Get-MpPreference | Select-Object ExclusionPath, ExclusionProcess
    ```

    Ожидаемо: те же исключения. Это и есть централизованное управление: одна настройка — два клиента.

7. **WIN11-CL01.** Проверяем журнал событий Defender:

    ```powershell
    Get-WinEvent -LogName "Microsoft-Windows-Windows Defender/Operational" -MaxEvents 10 |
      Select-Object TimeCreated, Id, LevelDisplayName
    ```

    Ожидаемо: события с ID `1150` (обновление баз), `2000`/`2001` (обновление платформы), возможно `5007` (изменение конфигурации после GPO).

8. **UBU01.** Ставим `clamav` и проверяем принцип «агент + базы» на Linux:

    ```bash
    sudo apt update && sudo apt install -y clamav
    sudo freshclam
    sudo clamscan -r /home/adm.student
    ```

    Ожидаемо: `freshclam` скачивает базы (или сообщает, что они актуальны), `clamscan` завершается с `Infected files: 0`.

9. **WIN11-CL01.** Проверяем, что учебная 1С не падает от сканирования (исключение работает):

    ```powershell
    Start-MpScan -ScanType CustomScan -ScanPath "C:\Program Files\1cv8"
    ```

    Ожидаемо: сканирование завершается быстро, событий `1116` по файлам 1С нет.

10. **Запись в `stand-log.md`** на хосте `C:\Lab\vektor\stand-log.md`: что создали GPO `Defender-Policy`, какие исключения добавили, что поставили `clamav` на UBU01.

### Проверка

- [ ] На WIN11-CL01 и WIN10-CL02 `Get-MpComputerStatus` показывает `RealTimeProtectionEnabled = True`.
- [ ] GPO `Defender-Policy` создан на DC01 и прилинкован к OU `Компьютеры`.
- [ ] На обоих клиентах `Get-MpPreference` показывает исключения `C:\Program Files\1cv8` и `1cv8.exe`.
- [ ] `ScanAvgCPULoadFactor = 50` на обоих клиентах.
- [ ] В журнале `Microsoft-Windows-Windows Defender/Operational` есть события обновления баз.
- [ ] На UBU01 `clamscan` завершился без заражений.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иванов, бухгалтерия
> **ВМ:** WIN11-CL01
> **Что написал:** «После обеда компьютер стал жутко тормозить, вентилятор не замолкает. Открыл диспетчер задач — какой-то процесс грузит диск на 100%. И ещё: в трее значок щита стал красным с крестиком. Раньше такого не было. Закрытие месяца, помогите!»
> **Срочность:** Высокая

**Как воспроизвести поломку (на WIN11-CL01, PowerShell от adm.student):**

```powershell
Set-MpPreference -DisableRealtimeProtection $true
Set-MpPreference -DisableRealtimeMonitoring $true
```

`[ПРОВЕРИТЬ]` — в разных версиях Windows 11 параметр называется `-DisableRealtimeMonitoring` или `-DisableRealtimeProtection`; используй тот, который принимает твоя сборка. После этого значок щита в трее становится красным с крестиком, а защита в реальном времени выключена. Дополнительно запусти тяжёлую операцию, чтобы воспроизвести «100% диска»:

```powershell
# Только для воспроизведения нагрузки, не для реальной работы
1..3 | ForEach-Object { Start-Job { Get-ChildItem C:\ -Recurse -ErrorAction SilentlyContinue | Out-Null } }
```

**Диагностика (по шагам):**

1. На WIN11-CL01 проверяем состояние:

    ```powershell
    Get-MpComputerStatus | Select-Object RealTimeProtectionEnabled, AMServiceEnabled
    Get-MpPreference | Select-Object DisableRealtimeMonitoring, DisableRealtimeProtection
    ```

    Видим `RealTimeProtectionEnabled = False` — защита выключена.

2. Смотрим, не пришло ли это из GPO (частая причина — кривая политика):

    ```powershell
    gpresult /h C:\Support\Tickets\gpresult-check.html
    ```

    Открываем HTML, ищем `Defender-Policy`. Если в политике стоит `Turn off real-time protection = Enabled` — вот причина. У нас в лабораторной стоит `Disabled`, значит GPO ни при чём.

3. Смотрим журнал событий — кто и когда выключил:

    ```powershell
    Get-WinEvent -LogName "Microsoft-Windows-Windows Defender/Operational" -MaxEvents 50 |
      Where-Object {$_.Id -in 5001,5007,5010,5012} |
      Select-Object TimeCreated, Id, Message
    ```

    ID `5001` — защита в реальном времени выключена, `5007` — изменение конфигурации. В `Message` будет указано, что изменение сделано локально (не через GPO).

4. Проверяем, не запущен ли «тяжёлый» процесс:

    ```powershell
    Get-Process | Sort-Object CPU -Descending | Select-Object -First 5 Name, CPU, WS
    Get-Job | Stop-Job; Get-Job | Remove-Job
    ```

    Убираем учебную нагрузку.

5. Включаем защиту обратно:

    ```powershell
    Set-MpPreference -DisableRealtimeMonitoring $false
    Set-MpPreference -DisableRealtimeProtection $false
    Get-MpComputerStatus | Select-Object RealTimeProtectionEnabled
    ```

    Ожидаемо: `RealTimeProtectionEnabled = True`, значок щита в трее снова зелёный.

6. Запускаем быструю проверку, чтобы убедиться, что за время «слепоты» ничего не приехало:

    ```powershell
    Update-MpSignature
    Start-MpScan -ScanType QuickScan
    Get-MpThreatDetection
    ```

    Ожидаемо: сканирование завершено, обнаружений нет.

**Решение:** защита была выключена локально (в учебном сценарии — командой PowerShell; в реальной жизни так делают либо «оптимизаторы» из интернета, либо вредонос, либо админ, забывший включить обратно). Включаем обратно, проверяем, что GPO не переопределяет, фиксируем в журнале.

**Ответ пользователю:**

> Иван, добрый день. Защита в реальном времени на вашей машине была отключена — сейчас включена обратно, значок щита зелёный. Быстрое сканирование заражений не нашло. Нагрузка на диск была от служебной задачи, сейчас её нет. Пожалуйста, не запускайте сторонние «оптимизаторы» и не отключайте защиту самостоятельно — если что-то мешает работе, пишите в поддержку, разберёмся. Если снова увидите красный щит — сразу звоните.

**Закрытие заявки:** категория «Антивирус / защита», решение «включена защита в реальном времени, проверено сканирование», время — 20 минут.

### Что изменилось на стенде

- **DC01:** создан и прилинкован к OU `Компьютеры` GPO `Defender-Policy` (настройки Defender: защита в реальном времени, лимит CPU 50%, исключения `C:\Program Files\1cv8` и `1cv8.exe`).
- **WIN11-CL01:** применена политика `Defender-Policy`, появились исключения, `ScanAvgCPULoadFactor = 50`.
- **WIN10-CL02:** применена политика `Defender-Policy`, те же исключения.
- **UBU01:** установлен пакет `clamav`, обновлены базы через `freshclam`.
- **Хост:** запись в `C:\Lab\vektor\stand-log.md`, отчёт `gpresult-defender.html` в `C:\Support\Tickets`.
- **Новых ВМ, учёток, адресов нет.**

### Откат

В VMware Workstation: **VM → Snapshot → Snapshot Manager → before-l2-073 → Revert** на DC01, WIN11-CL01, WIN10-CL02, UBU01. Через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-073
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-073
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-073
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-073
```

После отката GPO `Defender-Policy` исчезнет, `clamav` на UBU01 — тоже. Запись в `stand-log.md` на хосте останется (хост не откатывается) — отметь в ней, что стенд откачен.

## 6. Ошибки новичков и безопасность

1. **Отключить Defender «чтобы не мешал» и забыть.** → Машина остаётся без защиты, а пользователь этого не видит. → Правильно: если Defender мешает (например, 1С), добавляй **исключение**, а не отключай защиту целиком.

2. **Добавить в исключения всю папку `C:\` или `C:\Temp`.** → Через неё проедет любой вирус, и ты об этом не узнаешь. → Правильно: исключения — только конкретные папки программ и конкретные процессы, каждое документируется.

3. **Не проверить, что GPO применилась.** → Думаешь, что защита настроена, а на половине машин — нет. → Правильно: после настройки GPO всегда `gpupdate /force` + `gpresult /h` на клиенте и проверка `Get-MpPreference`.

4. **Восстановить файл из карантина «на всякий случай».** → Если это был вирус, ты его только что выпустил обратно. → Правильно: восстанавливать только после проверки на VirusTotal (внешний сервис, `[ПРОВЕРИТЬ]` доступность из РФ) или после консультации с ИБ.

5. **Игнорировать события `1116`/`1117` в журнале.** → Пропускаешь реальное заражение, узнаёшь о нём через неделю от бухгалтерии. → Правильно: настроить регулярный просмотр или (в будущем, L2 №89) мониторинг через Zabbix.

6. **Ставить KSC/Dr.Web «на глазок» без плана.** → Сервер управления требует SQL, места, бэкапа, отдельной учётки. → Правильно: сначала план развёртывания, потом установка.

7. **Считать, что «антивирус = безопасность».** → Антивирус ловит известное и подозрительное, но не заменяет патчи, права, сегментацию. → Правильно: антивирус — один слой из многих (L2 №72 — hardening, L2 №74 — уязвимости).

### Безопасность

- **Не отключай защиту на серверах ради производительности.** В рабочей среде это делается только через согласованное исключение и с записью в change-request.
- **Не храни пароль от KSC/Dr.Web в скриптах и заметках.** Для этого есть менеджеры секретов (тема L2 №76).
- **Не запускай `Set-MpPreference -DisableRealtimeMonitoring $true` на боевой машине.** Это учебная команда для стенда; в продакшене — инцидент.
- **Помни про 152-ФЗ и требования ФСТЭК:** для госструктур и обработки персональных данных часто нужны сертифицированные средства защиты (Kaspersky, Dr.Web имеют сертификаты ФСТЭК `[ПРОВЕРИТЬ]` актуальность), а Defender for Endpoint — облачный, данные уходят за рубеж, что для многих организаций неприемлемо.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем отличается антивирус «на каждой машине» от централизованного управления через KSC/Dr.Web?**

Ответ: локальный антивирус видит только свою машину, события копятся в локальном журнале, настройки у всех разные. Централизованное решение добавляет сервер управления: единые политики на весь парк, сводка событий в одной консоли, карантин в одном месте, задачи (обновление, сканирование) по расписанию, отчёты. Плюс — можно увидеть, что агент на машине «молчит» (не выходит на сервер), и это отдельный сигнал.

*Что хочет услышать интервьюер:* что ты понимаешь разницу между «антивирусом» и «системой управления», и что централизация — это про масштаб и контроль, а не про «поставить галочку».

*Красный флаг:* «KSC — это просто антивирус, только дороже».

**Вопрос 2. Пользователь жалуется, что 1С стала тормозить после установки антивируса. Твои действия?**

Ответ: сначала проверяю, что именно тормозит — `Get-MpComputerStatus`, журнал Defender, `Get-MpThreatDetection`. Если это сканирование файлов 1С в реальном времени — добавляю исключение на папку `C:\Program Files\1cv8` и процесс `1cv8.exe` через GPO (централизованно, а не на одной машине). Проверяю, что исключение применилось (`gpupdate /force`, `Get-MpPreference`). Если не помогло — смотрю нагрузку CPU/диска, возможно, дело не в антивирусе.

*Что хочет услышать интервьюер:* что ты не отключаешь защиту целиком, а делаешь точечное исключение, и делаешь его централизованно.

*Красный флаг:* «Отключу антивирус, пусть работает».

**Вопрос 3. Что такое карантин и чем он отличается от удаления?**

Ответ: карантин — это изолированное хранилище, куда антивирус перемещает подозрительный файл, не удаляя его. Файл не может запуститься, но его можно восстановить, если срабатывание ложное. Удаление — файл уничтожен безвозвратно. Карантин даёт возможность разобраться: проверить хеш, посмотреть на VirusTotal, посоветоваться с ИБ, и только потом решить — удалить или восстановить.

*Что хочет услышать интервьюер:* что ты понимаешь ценность карантина как «страховки» от ложных срабатываний.

*Красный флаг:* «Карантин — это то же самое, что удаление, только в другой папке».

**Вопрос 4. Как ты узнаешь, что на машине отключён антивирус?**

Ответ: несколько путей. На клиенте — `Get-MpComputerStatus` (`RealTimeProtectionEnabled`), значок в трее, журнал `Microsoft-Windows-Windows Defender/Operational` (события `5001`, `5007`). Централизованно — в KSC/Dr.Web видно, что агент не выходит на сервер или политика не применилась. В идеале — мониторинг (Zabbix, тема L2 №89) с алертом на «защита выключена». На стенде мы это проверяли через `Get-MpPreference` и `gpresult`.

*Что хочет услышать интервьюер:* что ты знаешь несколько независимых способов проверки и не полагаешься на один.

*Красный флаг:* «Пользователь позвонит, если что».

**Вопрос 5. Kaspersky Security Center vs Dr.Web Enterprise Security Suite vs Defender for Endpoint — что выбрать для компании на 50 человек в России?**

Ответ: зависит от требований. KSC — зрелое решение с богатой функциональностью, сертификаты ФСТЭК, локальный сервер, хорошо знакомо рынку. Dr.Web — тоже сертифицирован, часто выбирают за более простую лицензионную политику и меньшую нагрузку. Defender for Endpoint — облачный, без локального сервера, но данные уходят в Microsoft, что для многих российских организаций неприемлемо, и требует лицензий E5 или Defender for Endpoint Plan. Для 50 человек в РФ я бы смотрел на KSC или Dr.Web, а Defender оставил как встроенный базовый слой. Финальный выбор — за ИБ и закупкой, я как L2 готовлю сравнение и разворачиваю.

*Что хочет услышать интервьюер:* что ты знаешь все три варианта, понимаешь ограничения облака в РФ и не выбираешь «по привычке».

*Красный флаг:* «Defender бесплатный, его и поставим» — без учёта требований.

## 8. Источники (официальная документация)

- **Microsoft Learn** (`learn.microsoft.com`) — раздел «Microsoft Defender Antivirus documentation», статьи «Get-MpComputerStatus», «Get-MpThreatDetection», «Set-MpPreference», «Configure Microsoft Defender Antivirus with Group Policy». Поиск: `Microsoft Defender Antivirus PowerShell reference`.
- **Microsoft Learn** — «Microsoft Defender for Endpoint documentation», раздел «Deployment». Поиск: `Defender for Endpoint onboarding`.
- **Kaspersky** (`support.kaspersky.com`, `docs.kaspersky.com`) — «Kaspersky Security Center Help», разделы «Administration Server», «Network Agent», «Policies and tasks». Поиск: `Kaspersky Security Center administrator guide`.
- **Dr.Web** (`download.drweb.com`, `docs.drweb.com`) — «Dr.Web Enterprise Security Suite documentation», раздел «Server and agent installation». Поиск: `Dr.Web Enterprise Security Suite administrator guide`. `[ПРОВЕРИТЬ]` актуальный адрес документации.
- **Cisco ClamAV** (`docs.clamav.net`) — «ClamAV documentation», разделы «Installation», «freshclam», «clamscan». Поиск: `ClamAV documentation freshclam clamscan`.
- **ФСТЭК России** (`fstec.ru`) — реестр сертифицированных средств защиты информации. Поиск: `ФСТЭК реестр сертифицированных СЗИ`. `[ПРОВЕРИТЬ]` актуальность сертификатов Kaspersky и Dr.Web на 2026 год.
