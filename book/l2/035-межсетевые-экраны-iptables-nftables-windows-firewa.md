# Межсетевые экраны: iptables/nftables, Windows Firewall, правила, логирование

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:14, срочность «средняя»:

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02
> **Что написала:** «После вчерашнего обновления не открывается общая папка `\\FS01\HR` — пишет "Windows не удаётся получить доступ". У Иванова всё работает. Помогите, у меня отчёт сегодня».
> **Срочность:** средняя

Первое, что делает L1, — «попробуй ещё раз, перезагрузись». Второе, что делает L2, — идёт смотреть, что изменилось на пути пакета: сеть, DNS, права, а главное — **межсетевой экран**. В девяти случаях из десяти «вчера работало, сегодня нет» после обновления — это новое правило брандмауэра, которое кто-то (или сам Windows) включил и забыл.

Межсетевой экран (firewall) — это фильтр пакетов на границе машины или сети. В корпоративной среде он есть везде: на каждом Windows-клиенте (Windows Defender Firewall), на каждом Linux-сервере (nftables/iptables), на маршрутизаторе (в нашем стенде — на GW01, но он появится только в L2 №30, поэтому сегодня работаем на том, что есть). Умение читать правила, добавлять точечные разрешения и смотреть логи — это базовая гигиена L2. После этой главы ты будешь уметь: посмотреть текущие правила на Windows и Linux, добавить правило на порт, объяснить, почему «пинг идёт, а SMB нет», и найти в логах, кто именно блокирует трафик.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Межсетевой экран работает на уровне ядра ОС (Windows — `Windows Filtering Platform`, WFP; Linux — `Netfilter`). Приложение (например, проводник Windows) просит ядро открыть TCP-соединение на порт 445. Ядро прогоняет каждый пакет через цепочку правил. Правило говорит: «если совпало — принять (accept), отбросить (drop) или отклонить (reject)». Если ни одно правило не совпало — срабатывает политика по умолчанию (обычно drop для входящих).

Схема пути пакета на Linux (упрощённо):

```text
       ┌──────────────────────────────────────────────┐
       │                  Netfilter (ядро)            │
       │                                              │
  вх.  │  PREROUTING → [маршрутизация] → INPUT →     │  приложение
  пакет│                              FORWARD →     │
       │                              OUTPUT ←       │
       │  POSTROUTING ←                               │
       └──────────────────────────────────────────────┘
```

- **INPUT** — пакеты, адресованные этой машине.
- **FORWARD** — пакеты, которые машина пересылает дальше (роутер).
- **OUTPUT** — исходящие от самой машины.
- **PREROUTING / POSTROUTING** — до/после маршрутизации, для NAT.

На Windows архитектура похожа, но правила группируются по **профилям**: Domain (когда машина видит контроллер домена), Private (домашняя/доверенная сеть), Public (недоверенная). Одно и то же правило может быть разрешено в Private и запрещено в Public. Именно поэтому «у Иванова работает, у Петровой нет» — часто разные профили сети.

Два инструмента на Linux:

- **iptables** — старый интерфейс, до сих пор жив в куче дистрибутивов (Debian 12, Astra Linux). Команды `iptables -L`, `iptables -A INPUT ...`.
- **nftables** — современная замена (ядро 3.13+, Debian 10+, Ubuntu 20.04+). Команда `nft`. На Ubuntu Server 24.04 (наш UBU01) по умолчанию стоит именно nftables, а `iptables` — это шим поверх nft (`iptables-nft`). Синтаксис другой, но логика та же.

Порты, которые нас интересуют в этой главе: 22 (SSH), 80/443 (HTTP/HTTPS), 445 (SMB — общие папки), 3389 (RDP), 53 (DNS), 123 (NTP). Логирование: на Linux — через `journalctl -k` (kernel messages) или `/var/log/syslog`; на Windows — Event Viewer → `Microsoft-Windows-Windows Firewall With Advanced Security/Firewall` и `Security` (события 5156/5157 при включённом аудите).

## 3. Аналогия из жизни

Представь проходную на заводе. На входе — охранник (firewall). У него список (правила): «Иванов — пропускать всегда», «Петрова — только по пропуску из HR», «все остальные — стоп». Список читается сверху вниз, и срабатывает **первое** совпадение — как только охранник нашёл Иванова в списке, дальше он не смотрит. Если в конце списка нет строки «всех остальных — стоп», то по умолчанию пускают всех (политика ACCEPT). Логи — это журнал проходной: кто прошёл, кого остановили, во сколько.

Аналогия ломается на NAT и маршрутизации: охранник на проходной не умеет подменять адрес отправителя и не решает, куда внутри завода идти — это уже работа диспетчера (маршрутизатора).

## 4. Практика и команды

### Windows: посмотреть правила

```powershell
Get-NetFirewallProfile | Select-Object Name, Enabled, DefaultInboundAction, DefaultOutboundAction
```

Показывает три профиля (Domain, Private, Public), включены ли они и что по умолчанию для входящих/исходящих. Ожидаемо на WIN11-CL01: все три `Enabled = True`, `DefaultInboundAction = Block`, `DefaultOutboundAction = Allow`.

```powershell
Get-NetFirewallRule -Direction Inbound -Enabled True |
    Where-Object Action -eq 'Allow' |
    Select-Object DisplayName, Profile, LocalPort |
    Sort-Object DisplayName | Format-Table -AutoSize
```

Список всех включённых разрешающих входящих правил. Смотрим `Profile` — если правило только `Private`, а сеть сейчас `Public`, оно не сработает.

```powershell
Get-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)' |
    Get-NetFirewallPortFilter
```

Показывает порт и протокол конкретного правила. У SMB — TCP 445.

### Windows: добавить правило

```powershell
New-NetFirewallRule -DisplayName 'VEKTOR-SMB-In-Test' `
    -Direction Inbound -Protocol TCP -LocalPort 445 `
    -Action Allow -Profile Domain,Private
```

Ключи: `-Direction Inbound` — входящее, `-Protocol TCP`, `-LocalPort 445`, `-Action Allow`, `-Profile` — на каких профилях. Правило сразу активно. В GUI: `wf.msc` → «Правила для входящих подключений» → «Создать правило…».

### Windows: удалить правило

```powershell
Remove-NetFirewallRule -DisplayName 'VEKTOR-SMB-In-Test'
```

Удаляет по имени. Осторожно: имя должно совпадать точно, иначе ошибка «No MSFT_NetFirewallRule objects found».

### Windows: логирование

```powershell
Set-NetFirewallProfile -Profile Domain,Private,Public `
    -LogAllowed True -LogBlocked True `
    -LogFileName '%systemroot%\system32\LogFiles\Firewall\pfirewall.log' `
    -LogMaxSizeKilobytes 4096
```

Включает запись разрешённых и заблокированных пакетов в файл. По умолчанию логирование выключено. Читать:

```powershell
Get-Content "$env:windir\System32\LogFiles\Firewall\pfirewall.log" -Tail 30
```

Формат строки примерно такой: `2026-01-15 09:14:22 DROP TCP 10.10.10.52 10.10.10.20 49812 445 ...`. Поля: дата, действие, протокол, src, dst, sport, dport.

### Linux: nftables

```bash
sudo nft list ruleset
```

Показывает все таблицы, цепочки и правила. На чистом UBU01 (без настройки) вывод может быть пустым или содержать только таблицу `inet filter` с политикой accept — зависит от того, ставили ли что-то. `[ПРОВЕРИТЬ]` на конкретной установке.

```bash
sudo nft add table inet filter
sudo nft add chain inet filter input '{ type filter hook input priority 0 ; policy accept ; }'
sudo nft add rule inet filter input tcp dport 22 accept
sudo nft add rule inet filter input tcp dport 445 drop
```

Создаём таблицу `inet filter`, цепочку `input` с хуком `input` и политикой `accept`, затем правило «порт 22 — принять», «порт 445 — отбросить». Порядок важен: правила проверяются сверху вниз.

```bash
sudo nft list chain inet filter input
```

Показывает только цепочку `input` — удобно для проверки.

### Linux: iptables (для сравнения, на Debian/Astra)

```bash
sudo iptables -L -n -v --line-numbers
```

`-L` — список, `-n` — не резолвить имена (быстрее), `-v` — счётчики пакетов, `--line-numbers` — номера строк (нужны для удаления по номеру). Пример вывода (примерно):

```text
Chain INPUT (policy ACCEPT 0 packets, 0 bytes)
num   pkts bytes target     prot opt in     out     source               destination
1       12   960 ACCEPT     tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            tcp dpt:22
```

```bash
sudo iptables -A INPUT -p tcp --dport 445 -j DROP
sudo iptables -D INPUT -p tcp --dport 445 -j DROP
```

`-A` — добавить в конец, `-D` — удалить по точному совпадению правила. `-j DROP` — молча отбросить (клиент получит таймаут), `-j REJECT` — отклонить с ICMP (клиент получит «connection refused»).

### Linux: логирование

```bash
sudo nft add rule inet filter input tcp dport 445 log prefix "VEKTOR-DROP-SMB: " drop
sudo journalctl -k -f | grep VEKTOR-DROP-SMB
```

Правило `log` пишет в kernel log с префиксом, потом `drop`. `journalctl -k -f` — следить за kernel-сообщениями в реальном времени. В `/var/log/syslog` (Ubuntu) строки тоже будут.

### Linux: посмотреть, что слушает

```bash
sudo ss -tlnp
```

`-t` — TCP, `-l` — слушающие, `-n` — без резолва, `-p` — с процессом. Показывает, какие порты реально открыты приложением. Если порт не слушается — firewall ни при чём, проблема в сервисе.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- WIN11-CL01 (10.10.10.51, DHCP с L1 №33), WIN10-CL02 (10.10.10.52, DHCP), UBU01 (10.10.10.30, статический), DC01 (10.10.10.10, AD DS, DNS), FS01 (10.10.10.20, общие папки `\\FS01\HR`, `\\FS01\Buh`, `\\FS01\Obshchee`).
- Домен `corp.vektor.lab` работает, клиенты введены (L1 №44), GPO применяются (L1 №45).
- На FS01 общая папка `\\FS01\HR` доступна группе `GG-HR`, Петрова в неё входит.
- На всех Windows-ВМ разрешён ICMPv4 Echo Request In (по описанию стенда).
- GW01 ещё нет (появится в L2 №30), маршрутизацию между подсетями не трогаем.

### Снапшот

На хосте, в PowerShell:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" "before-l2-035"
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" "before-l2-035"
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" "before-l2-035"
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" "before-l2-035"
```

WIN11-CL01 зашифрована (vTPM), поэтому для неё ключ `-vp`. Для остальных — без него. `[ПРОВЕРИТЬ]` синтаксис `-vp` в твоей версии VMware Workstation.

### Шаги

1. **WIN10-CL02, PowerShell от adm.student.** Проверяем текущее состояние брандмауэра:

    ```powershell
    Get-NetFirewallProfile | Select-Object Name, Enabled, DefaultInboundAction
    ```

    Ожидаемо: три профиля, все `Enabled = True`, `DefaultInboundAction = Block`.

2. **WIN10-CL02.** Проверяем, что доступ к `\\FS01\HR` работает:

    ```powershell
    Test-Path '\\FS01\HR'
    ```

    Ожидаемо: `True`.

3. **WIN10-CL02.** Смотрим правило SMB:

    ```powershell
    Get-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)' |
        Select-Object DisplayName, Enabled, Profile, Action
    ```

    Ожидаемо: `Enabled = True`, `Profile` включает `Domain, Private`, `Action = Allow`.

4. **WIN10-CL02.** Ломаем доступ: отключаем это правило.

    ```powershell
    Disable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)'
    ```

    Ожидаемо: команда отработает без ошибок. Правило станет `Enabled = False`.

5. **WIN10-CL02.** Проверяем, что доступ пропал:

    ```powershell
    Test-Path '\\FS01\HR'
    ```

    Ожидаемо: `False` (или ошибка доступа). Это и есть наша «поломка» для раздела ниже.

6. **WIN10-CL02.** Включаем логирование заблокированных пакетов:

    ```powershell
    Set-NetFirewallProfile -Profile Domain,Private,Public `
        -LogBlocked True `
        -LogFileName '%systemroot%\system32\LogFiles\Firewall\pfirewall.log'
    ```

    Ожидаемо: без ошибок. Файл появится после первой попытки соединения.

7. **WIN10-CL02.** Пробуем ещё раз открыть `\\FS01\HR` (через проводник или `Test-Path`), затем читаем лог:

    ```powershell
    Get-Content "$env:windir\System32\LogFiles\Firewall\pfirewall.log" -Tail 10
    ```

    Ожидаемо: строки с `DROP TCP ... 445` — видно, что именно порт 445 блокируется. `[ПРОВЕРИТЬ]` точный формат строки в твоей сборке Windows 10 LTSC.

8. **WIN10-CL02.** Возвращаем правило:

    ```powershell
    Enable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)'
    Test-Path '\\FS01\HR'
    ```

    Ожидаемо: `True`. Доступ восстановлен.

9. **UBU01, SSH от adm.student.** Смотрим текущий ruleset:

    ```bash
    sudo nft list ruleset
    ```

    Ожидаемо: либо пусто, либо таблица `inet filter` с политикой accept. `[ПРОВЕРИТЬ]` на конкретной установке.

10. **UBU01.** Создаём таблицу и цепочку, разрешаем SSH, блокируем SMB:

    ```bash
    sudo nft add table inet filter
    sudo nft add chain inet filter input '{ type filter hook input priority 0 ; policy accept ; }'
    sudo nft add rule inet filter input tcp dport 22 accept
    sudo nft add rule inet filter input tcp dport 445 log prefix "VEKTOR-DROP-SMB: " drop
    sudo nft list chain inet filter input
    ```

    Ожидаемо: в цепочке два правила, порядок — 22 accept, 445 log+drop.

11. **WIN11-CL01, PowerShell.** Проверяем, что SSH на UBU01 работает (правило 22 accept):

    ```powershell
    Test-NetConnection 10.10.10.30 -Port 22
    ```

    Ожидаемо: `TcpTestSucceeded : True`.

12. **WIN11-CL01.** Проверяем, что SMB на UBU01 блокируется (правило 445 drop):

    ```powershell
    Test-NetConnection 10.10.10.30 -Port 445
    ```

    Ожидаемо: `TcpTestSucceeded : False` (таймаут, потому что `drop`, а не `reject`).

13. **UBU01.** Смотрим лог блокировки:

    ```bash
    sudo journalctl -k --since "5 min ago" | grep VEKTOR-DROP-SMB
    ```

    Ожидаемо: строки с префиксом `VEKTOR-DROP-SMB:` и адресом 10.10.10.51. `[ПРОВЕРИТЬ]` точный формат строки nftables в journald.

14. **UBU01.** Убираем правило блокировки SMB (оно нам больше не нужно):

    ```bash
    sudo nft -a list chain inet filter input
    sudo nft delete rule inet filter input handle <handle>
    ```

    `-a` показывает handle (числовой идентификатор) каждого правила. `delete rule ... handle N` удаляет по нему. `[ПРОВЕРИТЬ]` синтаксис в твоей версии nft.

15. **WIN11-CL01.** Записываем в `C:\Lab\vektor\stand-log.md`:

    ```text
    ## L2 №35 — Межсетевые экраны
    - WIN10-CL02: правило 'File and Printer Sharing (SMB-In)' отключалось и включалось обратно; включено логирование pfirewall.log.
    - UBU01: создана таблица inet filter, цепочка input; правило 22 accept, 445 log+drop; правило 445 удалено после проверки.
    - Снапшот before-l2-035 на WIN11-CL01, WIN10-CL02, UBU01, FS01.
    ```

### Проверка

- [ ] На WIN10-CL02 `Get-NetFirewallProfile` показывает три профиля Enabled.
- [ ] До отключения правила `Test-Path '\\FS01\HR'` = True.
- [ ] После `Disable-NetFirewallRule` доступ пропадает.
- [ ] В `pfirewall.log` есть строки с `DROP ... 445`.
- [ ] После `Enable-NetFirewallRule` доступ возвращается.
- [ ] На UBU01 `nft list chain inet filter input` показывает два правила.
- [ ] С WIN11-CL01 порт 22 на UBU01 открыт, порт 445 — нет.
- [ ] В `journalctl -k` есть строки с префиксом `VEKTOR-DROP-SMB:`.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Петрова Мария (HR), ВМ WIN10-CL02
> **Что написала:** «Не открывается `\\FS01\HR`, пишет "Windows не удаётся получить доступ". У Иванова всё работает. Отчёт сдавать через час».
> **Срочность:** высокая

**Как воспроизвести:** на WIN10-CL02 от adm.student выполнить `Disable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)'`. После этого `Test-Path '\\FS01\HR'` вернёт `False`.

**Диагностика:**

1. Проверить, что FS01 пингуется с WIN10-CL02: `Test-NetConnection 10.10.10.20 -InformationLevel Quiet` → `True`. Значит, сеть в порядке.
2. Проверить, что порт 445 на FS01 открыт с WIN10-CL02: `Test-NetConnection 10.10.10.20 -Port 445` → `TcpTestSucceeded : False`. Значит, блокируется где-то по пути.
3. Проверить, что FS01 вообще слушает 445: с WIN11-CL01 `Test-NetConnection 10.10.10.20 -Port 445` → `True`. Значит, FS01 в порядке, проблема на стороне клиента.
4. На WIN10-CL02 проверить правила SMB: `Get-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)' | Select Enabled, Profile, Action` → `Enabled = False`. Нашли.
5. Проверить лог: `Get-Content "$env:windir\System32\LogFiles\Firewall\pfirewall.log" -Tail 20` → строки `DROP ... 445`. Подтверждение.

**Решение:** `Enable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)'`. Проверить `Test-Path '\\FS01\HR'` → `True`.

**Ответ пользователю:** «Мария, проблема была в правиле брандмауэра на вашем компьютере — оно блокировало доступ к общим папкам. Правило включено обратно, доступ восстановлен. Проверьте, пожалуйста, `\\FS01\HR`».

**Закрытие заявки:** категория «Сеть / Firewall», решение «Включено правило File and Printer Sharing (SMB-In)», корневая причина «Правило было отключено (вероятно, сторонним ПО или обновлением)». Запись в `stand-log.md`.

### Что изменилось на стенде

- WIN10-CL02: правило `File and Printer Sharing (SMB-In)` отключалось и включалось обратно (итоговое состояние — включено). Включено логирование брандмауэра в `pfirewall.log` (остаётся включённым).
- UBU01: создана таблица `inet filter`, цепочка `input` с хуком `input` и политикой `accept`. Правило `tcp dport 22 accept` осталось. Правило `tcp dport 445 log prefix "VEKTOR-DROP-SMB: " drop` создано и удалено после проверки.
- WIN11-CL01, FS01: без изменений (только снапшоты).
- Снапшоты `before-l2-035` на WIN11-CL01, WIN10-CL02, UBU01, FS01.

### Откат

```powershell
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" "before-l2-035"
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" "before-l2-035"
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" "before-l2-035"
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" "before-l2-035"
```

После отката ВМ должны быть выключены или запущены заново — `revertToSnapshot` работает и на выключенной, и на запущенной ВМ, но надёжнее выключить. `[ПРОВЕРИТЬ]` поведение на зашифрованной WIN11-CL01 в твоей версии.

## 6. Ошибки новичков и безопасность

1. **Отключить брандмауэр целиком «чтобы проверить».** Приводит к тому, что машина открыта всем портам в сети. Правильно: отключать конкретное правило или добавлять точечное разрешение.
2. **Правило только на профиле Private, а сеть — Public.** Правило не сработает, потому что профиль не совпал. Правильно: проверять `Get-NetConnectionProfile` и добавлять правило на все нужные профили.
3. **`iptables -A INPUT -j DROP` без предварительного разрешения SSH.** Мгновенно теряешь доступ к серверу по SSH. Правильно: сначала разрешить 22, потом блокировать остальное, и делать это через консоль VMware, а не по SSH.
4. **`DROP` вместо `REJECT` без понимания разницы.** `DROP` даёт клиенту таймаут (долго ждать), `REJECT` — быстрый отказ. Для диагностики часто удобнее `REJECT`, для безопасности — `DROP`.
5. **Забыть сохранить правила nftables/iptables.** После перезагрузки всё пропадает. На Ubuntu nftables сохраняется через `nft list ruleset > /etc/nftables.conf` и `systemctl enable nftables` `[ПРОВЕРИТЬ]` в твоей версии. На Debian — `iptables-save > /etc/iptables/rules.v4` и пакет `iptables-persistent`.
6. **Логирование включено, но никто не читает.** Лог растёт, диск заполняется. Правильно: ограничивать размер (`-LogMaxSizeKilobytes`) и настроить ротацию.
7. **Правило добавлено, но не проверено с другой машины.** Локально `Test-NetConnection` на свой же адрес может пройти в обход правил. Правильно: проверять с другой ВМ.

### Безопасность

В боевой среде нельзя:

- отключать брандмауэр на сервере «на минуту» — за эту минуту его найдут сканеры;
- открывать порт на `0.0.0.0/0`, если нужен только один адрес — используй `-RemoteAddress` в Windows и `ip saddr` в nftables;
- хранить правила только в памяти — после перезагрузки сервер окажется открытым или, наоборот, недоступным;
- логировать всё подряд без ротации — диск заполнится, и сервер упадёт.

На стенде мы делаем небезопасные вещи (например, `policy accept` в цепочке input на UBU01) ради простоты. В рабочей среде политика по умолчанию для входящих — `drop`, а разрешения — точечные.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем отличаются iptables и nftables?**
Как задают: «У нас на серверах и iptables, и nftables. В чём разница, что выбрать?»
Ответ: iptables — старый интерфейс к Netfilter, работает через отдельные утилиты для IPv4/IPv6 (`iptables`, `ip6tables`). nftables — современная замена, единый синтаксис для IPv4/IPv6, атомарное применение правил (всё или ничего), лучше производительность на больших ruleset. На новых дистрибутивах (Ubuntu 22.04+, Debian 11+) по умолчанию nftables, а `iptables` — шим поверх него. Выбор: если ОС свежая — nftables; если legacy — iptables.
Что хочет услышать: понимание, что это два интерфейса к одному ядру, и что nftables — будущее.
Красный флаг: «nftables — это отдельный firewall, не связанный с iptables».

**Вопрос 2. Пользователь говорит «не открывается общая папка». Как диагностируешь?**
Как задают: «Пришла заявка, SMB не работает. С чего начнёшь?»
Ответ: сначала проверю сеть — пинг до сервера, `Test-NetConnection -Port 445`. Если порт закрыт — смотрю правила брандмауэра на клиенте и на сервере, профиль сети (`Get-NetConnectionProfile`), логи (`pfirewall.log`). Если порт открыт — смотрю права NTFS и шары, DNS-имя. Если проблема только у одного пользователя — сравниваю с тем, у кого работает.
Что хочет услышать: системный подход, а не «перезагрузи».
Красный флаг: «Сразу отключу брандмауэр».

**Вопрос 3. Что такое профили Windows Firewall и почему это важно?**
Как задают: «Почему правило есть, а трафик блокируется?»
Ответ: Windows Firewall имеет три профиля — Domain, Private, Public. Правило применяется только к тем профилям, на которых оно включено. Если машина видит контроллер домена — активен Domain, если нет — Private или Public. Правило, разрешённое только на Private, не сработает, когда сеть определилась как Public. Проверяется через `Get-NetConnectionProfile` и `Get-NetFirewallRule | Select Profile`.
Что хочет услышать: понимание, что «правило есть» ≠ «правило работает».
Красный флаг: «Профили — это для красоты».

**Вопрос 4. Как логировать заблокированные пакеты на Windows и Linux?**
Как задают: «Нужно понять, что именно блокируется. Как включишь логи?»
Ответ: на Windows — `Set-NetFirewallProfile -LogBlocked True -LogFileName ...`, читать `pfirewall.log`. На Linux nftables — правило `log prefix "..." drop` в цепочке, читать `journalctl -k` или `/var/log/syslog`. На iptables — `-j LOG --log-prefix "..."` перед `-j DROP`. Важно: логирование включать точечно (только нужный порт/адрес), иначе лог быстро растёт.
Что хочет услышать: знание конкретных команд и понимание, что логирование — не бесплатно.
Красный флаг: «Логи смотрю в Event Viewer» без уточнения, где именно.

**Вопрос 5. DROP vs REJECT — в чём разница и когда что использовать?**
Как задают: «У тебя правило блокирует трафик. Что поставишь — DROP или REJECT?»
Ответ: DROP молча отбрасывает пакет, клиент ждёт таймаут (долго). REJECT отправляет ICMP port unreachable или TCP RST, клиент сразу получает отказ. Для безопасности обычно DROP (не даём информации о том, что порт закрыт), для диагностики и внутренних сетей — REJECT (быстрее понять, что не так). В nftables — `drop` и `reject`, в iptables — `-j DROP` и `-j REJECT`.
Что хочет услышать: понимание разницы в поведении клиента и в информационной безопасности.
Красный флаг: «Это одно и то же».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com). Раздел «Windows Defender Firewall with Advanced Security» → «Deploy Windows Firewall». Поиск: `windows defender firewall netsh advfirewall powershell New-NetFirewallRule`.
- **Microsoft Learn**. Статья «NetFirewallRule cmdlets» (модуль NetSecurity). Поиск: `Get-NetFirewallRule Set-NetFirewallProfile LogBlocked`.
- **nftables wiki** (wiki.nftables.org). Раздел «Quick reference» и «Configuring tables». Поиск: `nftables quick reference add rule log prefix`.
- **Netfilter project** (netfilter.org). Раздел «iptables» → «Man page». Поиск: `iptables man page LOG target REJECT DROP`.
- **Ubuntu Server Guide** (ubuntu.com/server/docs). Раздел «Firewall». Поиск: `ubuntu server firewall nftables ufw`. `[ПРОВЕРИТЬ]` актуальность раздела для 24.04.
- **Debian Administrator's Handbook** (debian-handbook.info). Раздел «Network Firewall». Поиск: `debian handbook nftables iptables persistent`.
