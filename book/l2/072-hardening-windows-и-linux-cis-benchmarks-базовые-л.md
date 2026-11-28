# Hardening Windows и Linux: CIS Benchmarks, базовые линии безопасности

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, тема: «Аудит ИБ перед проверкой». От: Сидоров Алексей (склад, персонаж заявок, своей ВМ нет — пишет через почту/телефон). Текст: «Здравствуйте. К нам в конце месяца приезжает аудитор от платёжного партнёра. Прислали список требований: пароли не короче 12 символов, блокировка после 5 попыток, SMBv1 выключен, SSH без входа под root, гостевые учётки отключены. Проверьте, пожалуйста, что у нас на серверах и рабочих станциях всё так, и пришлите отчёт. Срочность: высокая, срок — неделя».

Это типичная ситуация: не инцидент, а требование соответствия. Аудитор не будет смотреть в каждый сервер — он попросит показать, что у вас есть **базовая линия безопасности** (baseline) и доказательства, что машины ей соответствуют. Без этого разговор идёт на уровне «мы стараемся», а с этим — на уровне «вот отчёт, вот отклонения, вот план устранения».

Hardening (усиление, «затягивание гаек») — это приведение системы к заранее описанному безопасному состоянию и удержание её в нём. В основе лежат публичные чек-листы, самый известный — **CIS Benchmarks** от Center for Internet Security: пошаговые рекомендации для Windows Server, Windows 11, Ubuntu, Debian и сотен других продуктов. Рядом стоят **STIG** (военный стандарт США) и российские требования (приказы ФСТЭК, ГОСТ Р 56939 — про безопасную разработку, для админа это скорее ориентир). В РФ 2026 года к этому добавляются требования по импортозамещению: аудитор спросит и про Astra Linux, и про то, как настроены Windows-серверы, которые ещё в работе.

После этой главы ты сможешь: прочитать чек-лист CIS и понять, что в нём написано; проверить ключевые настройки на Windows и Linux командами; применить их через GPO и конфиги; оформить отчёт «соответствует / отклонение / принятый риск»; и не сломать при этом работающий сервис.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Hardening — это не один инструмент, а процесс из четырёх слоёв.

```text
┌─────────────────────────────────────────────────────────────┐
│ 1. Политика (что считаем безопасным)                        │
│    CIS Benchmark / STIG / внутренний стандарт компании      │
├─────────────────────────────────────────────────────────────┤
│ 2. Применение (как накатить)                                │
│    Windows: GPO, Local Security Policy, реестр              │
│    Linux:   конфиги (/etc/ssh/sshd_config, sysctl, PAM)     │
├─────────────────────────────────────────────────────────────┤
│ 3. Проверка (как убедиться)                                 │
│    Windows: secedit, Get-*, аудит событий                   │
│    Linux:   sshd -T, sysctl -a, ss, last, passwd -S         │
├─────────────────────────────────────────────────────────────┤
│ 4. Отчёт и удержание                                        │
│    baseline-документ, отклонения, повторная проверка        │
└─────────────────────────────────────────────────────────────┘
```

**CIS Benchmark** устроен одинаково для всех продуктов. Каждая рекомендация имеет номер (например, `1.1.1`), уровень (Level 1 — базовый, ломает мало; Level 2 — жёсткий, может сломать совместимость), тип (Scored — оценивается, Not Scored — рекомендация) и профиль (L1 Workstation, L1 Server, L2 Server). Внутри — «Audit» (как проверить) и «Remediation» (как исправить). Читать чек-лист нужно именно так: сначала Audit, потом Remediation, и только потом решать, применять ли.

**Что реально проверяют на уровне L2** (это 80% всех замечаний аудита):

- **Учётные записи и пароли**: длина, сложность, срок действия, история, блокировка после N попыток, отключение гостевых и встроенных админских учёток с предсказуемыми именами.
- **Аутентификация**: запрет пустых паролей, запрет входа root по SSH, ограничение методов (только ключи или пароль+ключ), MFA там, где есть.
- **Сетевые сервисы**: выключить ненужное (SMBv1, Telnet, FTP, LLMNR, NetBIOS), ограничить SMB-подпись, отключить анонимный доступ.
- **Аудит и журналы**: включён аудит входа, изменения политик, доступа к объектам; журналы не перезаписываются бесконечно.
- **Обновления**: WSUS/автообновления включены, критичные патчи ставятся в срок.
- **Локальные администраторы**: минимум людей, LAPS для паролей локального админа.
- **Службы и автозапуск**: нет лишних служб, нет неизвестных задач в планировщике.
- **Файловая система**: права на системные каталоги, отсутствие world-writable в Linux.

**Ключевая идея**: hardening — это **управление изменениями**, а не разовый скрипт. Каждое изменение фиксируется, тестируется на стенде, откатывается при поломке. В рабочей среде это Change Request, окно изменений, согласование с владельцем сервиса. На стенде ты играешь все роли сразу, но привычку фиксировать изменения в `stand-log.md` надо вырабатывать сейчас.

**Где живут настройки**:

- Windows: локальная политика безопасности (`secpol.msc`), групповая (`gpedit.msc`), реестр (`HKLM\SYSTEM\CurrentControlSet\...`), `secedit.exe` для экспорта/импорта шаблона безопасности.
- Linux: `/etc/ssh/sshd_config`, `/etc/login.defs`, `/etc/security/pwquality.conf`, `/etc/pam.d/*`, `/etc/sysctl.d/*.conf`, `/etc/systemd/system/*.service`, права на файлы.

## 3. Аналогия из жизни

Представь, что ты сдаёшь квартиру в аренду, а управляющая компания присылает чек-лист пожарной безопасности: огнетушитель в коридоре, датчик дыма на кухне, замок на электрощитке, инструкция на стене. Ты не обязан делать всё сразу — но если что-то не сделано, ты либо делаешь, либо пишешь «не сделал, потому что вот причина, вот компенсирующая мера». Аудитор не ищет идеал, он ищет **осознанность**: ты знаешь, что у тебя не так, и что с этим делать.

CIS Benchmark — это тот самый чек-лист. GPO и конфиги — это твои руки, которыми ты вешаешь огнетушитель. `secedit` и `sshd -T` — это проверка, что огнетушитель висит и заряжен. А отчёт — это подпись в журнале, что ты проверил.

Аналогия перестаёт работать в одном месте: в квартире ты один, а в компании у каждого сервера есть владелец и бизнес-функция. Отключить SMBv1 на DC01 — легко, а отключить старый протокол на FS01, к которому ходит бухгалтерская программа 1С, — это разговор с владельцем сервиса, а не твоё единоличное решение.

## 4. Практика и команды

Ниже — минимум, который надо уметь на L2. Все команды проверены на стенде «Вектор» в его текущем состоянии (домен `corp.vektor.lab` есть, DC01 и DC02 — контроллеры, FS01 — файловый сервер, UBU01 — Ubuntu 24.04, ASTRA01 — Astra Linux CE).

### 4.1. Windows: посмотреть текущую политику паролей

```powershell
net accounts
```

Вывод примерно такой:

```text
Force user logoff how long after time expires?:       Never
Minimum password age (days):                          1
Maximum password age (days):                          42
Minimum password length:                              7
Length of history maintained:                         24
Lockout threshold:                                    Never
Lockout duration (minutes):                           Not applicable
Lockout observation window (minutes):                 Not applicable
```

Смотрим: `Minimum password length` (CIS требует 14 для L1, 12 — минимум по заявке), `Lockout threshold` (не `Never`), `Maximum password age` (не `Unlimited`). На DC01 это доменная политика, на клиенте — локальная, если домен не переопределяет.

### 4.2. Windows: экспорт и импорт шаблона безопасности

```cmd
secedit /export /cfg C:\Lab\vektor\docs\secpol-before.inf /areas SECURITYPOLICY
secedit /analyze /db C:\Lab\vektor\docs\secpol.sdb /cfg C:\Lab\vektor\docs\secpol-before.inf
```

`/export` выгружает текущую политику в текстовый `.inf`. `/analyze` сравнивает текущее состояние с шаблоном и пишет отчёт в `%windir%\security\logs\scesrv.log`. Это самый быстрый способ получить «слепок» политики для отчёта аудитору.

### 4.3. Windows: проверка SMBv1 и подписи SMB

```powershell
Get-SmbServerConfiguration | Select-Object EnableSMB1Protocol, RequireSecuritySignature, EnableSecuritySignature
Get-SmbClientConfiguration | Select-Object EnableSecuritySignature, RequireSecuritySignature
```

`EnableSMB1Protocol` должен быть `False` (CIS 2.3.1.1). `RequireSecuritySignature` на сервере — `True` (CIS 2.3.2.1). На клиенте `RequireSecuritySignature` — `True` для домена (CIS 2.3.3.1). Если SMBv1 включён — это первое, что найдёт аудитор.

### 4.4. Windows: проверка гостевой и встроенной учётки

```powershell
Get-LocalUser | Select-Object Name, Enabled, PasswordRequired, LastLogon
Get-ADUser -Filter 'Name -like "*Guest*" -or SamAccountName -eq "Administrator"' -Properties Enabled | Select-Object Name, SamAccountName, Enabled
```

`Guest` должен быть `Enabled=False`. Встроенный `Administrator` в домене — `Enabled=False` (CIS 2.3.1.5), вход только через именованные админские учётки. На стенде `adm.student` — доменный админ, это нормально для учебной среды, но в отчёте надо отметить как принятый риск.

### 4.5. Windows: аудит входа и изменений политик

```powershell
auditpol /get /category:*
auditpol /get /subcategory:"Logon"
auditpol /get /subcategory:"Audit Policy Change"
```

`Logon` должен быть `Success and Failure`, `Audit Policy Change` — `Success`. Это CIS 17.x. Проверяется через `auditpol`, а не через GUI — быстрее и попадает в отчёт.

### 4.6. Linux: проверка SSH

```bash
sudo sshd -T | grep -Ei 'permitrootlogin|passwordauthentication|maxauthtries|x11forwarding|protocol'
```

`sshd -T` выводит **действующую** конфигурацию (после всех `Include`), а не только то, что написано в `sshd_config`. Смотрим: `permitrootlogin no` (CIS 5.2.8), `passwordauthentication no` (если ключи настроены, CIS 5.2.10), `maxauthtries 4` или меньше (CIS 5.2.7), `x11forwarding no` (CIS 5.2.6).

### 4.7. Linux: проверка парольной политики

```bash
sudo grep -E '^(PASS_MAX_DAYS|PASS_MIN_DAYS|PASS_MIN_LEN|PASS_WARN_AGE)' /etc/login.defs
sudo cat /etc/security/pwquality.conf 2>/dev/null | grep -v '^#'
sudo passwd -S adm.student
```

`PASS_MAX_DAYS` ≤ 365 (CIS 5.4.1.1), `PASS_MIN_DAYS` ≥ 1, `PASS_MIN_LEN` ≥ 14 (CIS 5.4.1.3). `pwquality.conf` — если установлен `libpam-pwquality`, там `minlen`, `minclass`, `maxrepeat`. `passwd -S` показывает статус учётки: `P` — пароль есть, `L` — заблокирована, `NP` — пустой пароль (это провал).

### 4.8. Linux: проверка sysctl (сетевые параметры)

```bash
sudo sysctl -a 2>/dev/null | grep -E 'net.ipv4.(ip_forward|conf.all.accept_redirects|conf.all.send_redirects|tcp_syncookies)'
```

Ожидаемо: `ip_forward = 0` (если машина не роутер), `accept_redirects = 0`, `send_redirects = 0`, `tcp_syncookies = 1`. На GW01 (Debian, роутер) `ip_forward` будет `1` — это нормально, но в отчёте надо отметить как исключение.

### 4.9. Linux: проверка прав на файлы и world-writable

```bash
sudo find / -xdev -type f -perm -0002 -not -path '/proc/*' -not -path '/sys/*' 2>/dev/null
sudo find / -xdev -type f -perm -4000 -not -path '/proc/*' -not -path '/sys/*' 2>/dev/null
```

Первая команда ищет файлы, доступные на запись всем (CIS 6.1.2). Вторая — SUID-бинарники (CIS 6.1.13). Список SUID в норме небольшой: `su`, `sudo`, `passwd`, `mount`, `umount`, `ping`, `chsh`, `newgrp`, `gpasswd`. Всё остальное — повод разобраться.

### 4.10. Linux: проверка служб и открытых портов

```bash
sudo ss -tulpn
sudo systemctl list-unit-files --state=enabled
```

`ss -tulpn` показывает, что слушает и кто. `systemctl list-unit-files --state=enabled` — что стартует при загрузке. CIS требует выключить ненужное (CIS 2.1.x). На UBU01 в норме: `ssh`, `systemd-*`, `cron`, `rsyslog`. Если видишь `telnet`, `rsh`, `tftp` — выключай.

### 4.11. Linux: проверка пустых паролей и заблокированных учёток

```bash
sudo awk -F: '($2 == "" || $2 == "!") {print $1}' /etc/shadow
sudo awk -F: '($3 >= 1000) {print $1, $3, $7}' /etc/passwd
```

Первая — учётки с пустым или заблокированным паролем (CIS 6.2.1). Вторая — обычные пользователи с UID ≥ 1000 и их shell. Если у системной учётки shell `/bin/bash` — это подозрительно, должно быть `/usr/sbin/nologin` или `/bin/false`.

### 4.12. Сводка: как это выглядит в отчёте

```text
CIS 1.1.1  Password history 24         СООТВЕТСТВУЕТ
CIS 1.1.4  Min password length 14      ОТКЛОНЕНИЕ (сейчас 7)  → GPO
CIS 1.1.6  Lockout threshold 5         ОТКЛОНЕНИЕ (сейчас Never) → GPO
CIS 2.3.1.1 SMBv1 disabled             СООТВЕТСТВУЕТ
CIS 5.2.8  SSH PermitRootLogin no      ОТКЛОНЕНИЕ (сейчас yes) → sshd_config
CIS 5.4.1.3 PASS_MIN_LEN 14            ОТКЛОНЕНИЕ (сейчас 5)  → login.defs
```

Это и есть базовая линия: список пунктов, статус, действие, ответственный, срок.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 пройден полностью, L2 — по урок 71 включительно.
- DC01 (10.10.10.10) — контроллер домена `corp.vektor.lab`, DNS, DHCP. DC02 (10.10.10.11) — второй контроллер, репликация работает.
- WIN11-CL01 (DHCP, домен), WIN10-CL02 (DHCP, домен), FS01 (10.10.10.20, домен), UBU01 (10.10.10.30, статический, SSH), ASTRA01 (10.10.10.31, статический, SSH).
- Доменные учётки: `ivanov`, `petrova`, `sidorov`, `adm.student` (доменный админ).
- На DC01 есть GPO на домене и OU (уроки 21–22), LAPS и FGPP (урок 23).
- На UBU01 установлены `openssh-server`, `sudo`, `libpam-pwquality` (если нет — поставим в шаге 6).
- Папка `C:\Lab\vektor\docs` существует, `stand-log.md` ведётся.

### Снапшот

В VMware Workstation на каждой затрагиваемой ВМ (DC01, WIN11-CL01, UBU01, ASTRA01) сделай снапшот с именем `before-l2-072`. Через GUI: правый клик по ВМ → Snapshot → Take Snapshot. Через `vmrun`:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-072
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-072
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-072
vmrun -T ws snapshot "C:\Lab\vektor\VMs\ASTRA01\ASTRA01.vmx" before-l2-072
```

[ПРОВЕРИТЬ] синтаксис `-vp` для зашифрованной ВМ в твоей версии VMware Workstation.

### Шаги

1. **Снять «слепок» текущей политики на DC01.** На DC01 под `adm.student` (доменный админ) открой PowerShell от администратора:

    ```cmd
    secedit /export /cfg C:\Lab\vektor\docs\dc01-secpol-before.inf /areas SECURITYPOLICY
    ```

    Ожидаемо: файл создан, в нём строки `MinimumPasswordLength`, `LockoutBadCount`, `PasswordHistorySize`. Это твоя точка «до».

2. **Посмотреть текущие значения.** На DC01:

    ```powershell
    net accounts
    Get-SmbServerConfiguration | Select-Object EnableSMB1Protocol, RequireSecuritySignature
    Get-LocalUser | Select-Object Name, Enabled
    ```

    Ожидаемо: `Minimum password length` = 7 (значение по умолчанию, если GPO не менял), `Lockout threshold` = `Never`, `EnableSMB1Protocol` = `False` (в Windows Server 2022 SMBv1 по умолчанию выключен), `Guest` = `False`. Запиши фактические значения в `stand-log.md`.

3. **Создать GPO базовой линии паролей.** На DC01: `gpmc.msc` → домен `corp.vektor.lab` → правый клик → Create a GPO in this domain → имя `SEC-Baseline-Password`. Правый клик → Edit → Computer Configuration → Policies → Windows Settings → Security Settings → Account Policies → Password Policy. Установи:

    - Enforce password history: `24`
    - Maximum password age: `60`
    - Minimum password age: `1`
    - Minimum password length: `14`
    - Password must meet complexity requirements: `Enabled`
    - Store passwords using reversible encryption: `Disabled`

    Затем Account Lockout Policy: `Account lockout threshold` = `5`, `Account lockout duration` = `15` минут, `Reset account lockout counter after` = `15` минут.

    Ожидаемо: GPO создана, но пока не привязана к OU — на домен её не вешай, иначе рискуешь заблокировать всех разом. Привяжи к OU `Company` → `IT` для теста (или к `Компьютеры`, если хочешь применить ко всем клиентам; на стенде допустимо, в бою — только после пилота).

4. **Проверить применение GPO на клиенте.** На WIN11-CL01 (домен, `ivanov` или `adm.student`):

    ```cmd
    gpupdate /force
    gpresult /r /scope:computer
    net accounts
    ```

    Ожидаемо: в `gpresult` в разделе Applied Group Policy Objects появится `SEC-Baseline-Password`, `net accounts` покажет `Minimum password length: 14` и `Lockout threshold: 5`. Если GPO не применилась — проверь привязку и `gpresult /h C:\Lab\vektor\docs\gpresult-win11.html`.

5. **Проверить SMB и гостевую учётку на FS01.** На FS01:

    ```powershell
    Get-SmbServerConfiguration | Select-Object EnableSMB1Protocol, RequireSecuritySignature
    Get-LocalUser | Where-Object Name -eq 'Guest' | Select-Object Name, Enabled
    ```

    Ожидаемо: `EnableSMB1Protocol` = `False`, `RequireSecuritySignature` = `False` (по умолчанию). Второе — отклонение от CIS 2.3.2.1. Включать подпись на FS01 в этой лабораторной **не будем** — это может сломать доступ к общим папкам `\\FS01\Obshchee` у старых клиентов, а у нас в стенде таких нет, но правило «сначала пилот» важнее. Зафиксируй как «отклонение, план — включить после проверки совместимости».

6. **Проверить SSH на UBU01.** Зайди по SSH с WIN11-CL01 (`ssh adm.student@10.10.10.30`). На UBU01:

    ```bash
    sudo sshd -T | grep -Ei 'permitrootlogin|passwordauthentication|maxauthtries|x11forwarding'
    sudo grep -E '^(PASS_MAX_DAYS|PASS_MIN_DAYS|PASS_MIN_LEN)' /etc/login.defs
    sudo passwd -S adm.student
    ```

    Ожидаемо: `permitrootlogin` = `prohibit-password` (значение по умолчанию в Ubuntu 24.04 — root по паролю нельзя, по ключу можно; CIS 5.2.8 требует `no`), `passwordauthentication` = `yes`, `maxauthtries` = `6`, `x11forwarding` = `yes`. `PASS_MAX_DAYS` = `99999`, `PASS_MIN_DAYS` = `0`, `PASS_MIN_LEN` = `5`. `passwd -S` покажет `P` (пароль есть). Все эти значения — отклонения от CIS.

7. **Привести UBU01 к базовой линии.** На UBU01 открой `/etc/ssh/sshd_config` через `sudo nano` (или `sudo vi`). Найди и приведи к виду:

    ```text
    PermitRootLogin no
    MaxAuthTries 4
    X11Forwarding no
    ```

    `PasswordAuthentication` пока оставь `yes` — иначе рискуешь потерять доступ, если ключи не настроены. В `/etc/login.defs`:

    ```text
    PASS_MAX_DAYS   365
    PASS_MIN_DAYS   1
    PASS_MIN_LEN    14
    PASS_WARN_AGE   7
    ```

    Проверь синтаксис и перезапусти SSH:

    ```bash
    sudo sshd -t
    sudo systemctl restart ssh
    sudo sshd -T | grep -Ei 'permitrootlogin|maxauthtries|x11forwarding'
    ```

    Ожидаемо: `sshd -t` молчит (значит, конфиг валиден), после рестарта `permitrootlogin no`, `maxauthtries 4`, `x11forwarding no`. **Не закрывай текущую SSH-сессию**, пока не проверишь новую в отдельном окне — это классическая ошибка.

8. **Проверить sysctl и world-writable на UBU01.**

    ```bash
    sudo sysctl -a 2>/dev/null | grep -E 'net.ipv4.(ip_forward|conf.all.accept_redirects|conf.all.send_redirects|tcp_syncookies)'
    sudo find / -xdev -type f -perm -0002 -not -path '/proc/*' -not -path '/sys/*' 2>/dev/null
    ```

    Ожидаемо: `ip_forward = 0`, `accept_redirects = 0`, `send_redirects = 0`, `tcp_syncookies = 1` — это дефолты Ubuntu 24.04, отклонений нет. World-writable файлов в норме нет; если найдутся — запиши путь и разберись, откуда он.

9. **Проверить ASTRA01.** По SSH с WIN11-CL01 (`ssh adm.student@10.10.10.31`):

    ```bash
    sudo sshd -T | grep -Ei 'permitrootlogin|maxauthtries'
    sudo grep -E '^(PASS_MAX_DAYS|PASS_MIN_LEN)' /etc/login.defs
    sudo systemctl list-unit-files --state=enabled | head -30
    ```

    Ожидаемо: значения похожи на Ubuntu, но конкретные дефолты Astra Linux CE [ПРОВЕРИТЬ в твоей версии]. Зафиксируй фактические значения в отчёте — это и есть «слепок» для аудитора.

10. **Собрать отчёт.** В `C:\Lab\vektor\docs\hardening-report-2026.md` оформи таблицу по образцу из раздела 4.12: пункт CIS, текущее значение, статус, действие, ответственный, срок. Для каждого отклонения — либо «план: GPO/конфиг, срок», либо «принятый риск: причина». Пример принятого риска: «`PasswordAuthentication yes` на UBU01 — ключи настроены только у `adm.student`, остальные пользователи ходят по паролю; план — перевести всех на ключи до конца квартала».

11. **Записать в `stand-log.md`.** Строки: «Создана GPO `SEC-Baseline-Password`, привязана к OU `IT`; на WIN11-CL01 применена, `net accounts` показывает 14/5. На UBU01 изменены `sshd_config` (PermitRootLogin no, MaxAuthTries 4, X11Forwarding no) и `login.defs` (365/1/14/7). Отчёт: `docs\hardening-report-2026.md`. Отклонения: подпись SMB на FS01, парольный вход SSH на UBU01».

### Проверка

- [ ] На DC01 `secedit /export` создал `dc01-secpol-before.inf`.
- [ ] GPO `SEC-Baseline-Password` существует и привязана к OU.
- [ ] На WIN11-CL01 `gpresult /r` показывает применённую GPO, `net accounts` — 14 и 5.
- [ ] На FS01 `EnableSMB1Protocol` = `False`, отклонение по подписи зафиксировано.
- [ ] На UBU01 `sshd -T` показывает `permitrootlogin no`, `maxauthtries 4`, `x11forwarding no`.
- [ ] На UBU01 `login.defs` содержит 365/1/14/7.
- [ ] На UBU01 нет world-writable файлов (или они объяснены).
- [ ] На ASTRA01 снят «слепок» и записан в отчёт.
- [ ] Отчёт `hardening-report-2026.md` создан, у каждого отклонения есть действие или причина.
- [ ] `stand-log.md` обновлён.

### Сломай и почини

**Заявка.** Пользователь: Иванов Иван (бухгалтерия). ВМ: WIN11-CL01. Что написал: «После обеда не могу войти в систему. Пишет "The referenced account is currently locked out and may not be logged on to". Пароль я не менял, вводил правильно. Срочно, у меня закрытие месяца». Срочность: высокая.

**Как воспроизвести поломку.** На WIN11-CL01 (или на WIN10-CL02) под учёткой `ivanov` пять раз подряд введи неверный пароль. После пятой попытки учётка блокируется на 15 минут (это ровно то, что настроила GPO `SEC-Baseline-Password` в шаге 3). Симптом в заявке совпадает: `ivanov` реально заблокирован, войти не может.

**Диагностика.**

1. На DC01 проверь статус учётки:

    ```powershell
    Get-ADUser ivanov -Properties LockedOut, LockoutTime, BadLogonCount, LastBadPasswordAttempt | Select-Object Name, LockedOut, LockoutTime, BadLogonCount, LastBadPasswordAttempt
    ```

    Ожидаемо: `LockedOut = True`, `BadLogonCount = 5`, `LastBadPasswordAttempt` — только что. Это подтверждает блокировку политикой, а не проблему с паролем.

2. Посмотри журнал безопасности на DC01 (или на клиенте, если блокировка локальная — но у нас домен, блокировка на DC):

    ```powershell
    Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4740} -MaxEvents 5 | Format-List TimeCreated, Message
    ```

    Событие 4740 — «A user account was locked out». В сообщении будет `ivanov` и имя компьютера, с которого шли попытки. Если это WIN11-CL01 — пользователь сам набрал пароль пять раз; если другая машина — возможно, сохранённый пароль в службе или в планировщике.

3. Проверь, не идёт ли блокировка повторно: `Get-WinEvent` по 4625 (failed logon) за последние 15 минут. Если попытки продолжаются с той же машины — там что-то хранит старый пароль (служба, задача, mapped drive).

**Решение.**

1. Разблокируй учётку (это разрешено политикой, не нарушает baseline):

    ```powershell
    Unlock-ADAccount -Identity ivanov
    ```

2. Если `BadLogonCount` не сбрасывается — `Set-ADUser ivanov -Replace @{LockoutTime=0}` [ПРОВЕРИТЬ, что в твоей версии AD это работает без побочных эффектов; штатно `Unlock-ADAccount` достаточно].

3. Попроси пользователя войти. Если снова блокируется — ищи источник повторных попыток (шаг 3 диагностики).

**Ответ пользователю.** «Иван, ваша учётка была заблокирована политикой безопасности после 5 неверных попыток входа — так настроено намеренно, чтобы защитить аккаунт. Я разблокировал, попробуйте войти. Если снова заблокируется — напишите, посмотрим, не сохранён ли старый пароль в каком-нибудь приложении».

**Закрытие заявки.** Категория: «Учётные записи → Блокировка». Решение: разблокировано через `Unlock-ADAccount`, причина — 5 неверных попыток, источник — WIN11-CL01. Профилактика: напомнить пользователям, что после смены пароля надо обновить его в сохранённых подключениях. Запись в `stand-log.md`.

### Что изменилось на стенде

- DC01: создана GPO `SEC-Baseline-Password` (политика паролей 14/24/60/1, блокировка 5/15/15), привязана к OU `IT` (или `Компьютеры` — по факту твоего шага 3).
- WIN11-CL01: применена GPO `SEC-Baseline-Password`, `net accounts` показывает новые значения.
- UBU01: изменены `/etc/ssh/sshd_config` (`PermitRootLogin no`, `MaxAuthTries 4`, `X11Forwarding no`) и `/etc/login.defs` (`PASS_MAX_DAYS 365`, `PASS_MIN_DAYS 1`, `PASS_MIN_LEN 14`, `PASS_WARN_AGE 7`); SSH перезапущен.
- ASTRA01: изменений нет, только снят «слепок» конфигурации.
- FS01: изменений нет, зафиксировано отклонение по подписи SMB.
- Хост: создан `C:\Lab\vektor\docs\hardening-report-2026.md`, обновлён `stand-log.md`.
- Новых ВМ, ролей, учёток и адресов не появилось.

### Откат

1. На DC01 удали GPO `SEC-Baseline-Password` (или отвяжи её от OU): `gpmc.msc` → найди GPO → Delete (или в свойствах OU → Linked Group Policy Objects → снять галочку). Затем на клиентах `gpupdate /force`.
2. На UBU01 верни `/etc/ssh/sshd_config` и `/etc/login.defs` к прежним значениям (или восстанови из снапшота) и перезапусти SSH: `sudo systemctl restart ssh`.
3. Если что-то пошло не так на уровне ВМ — восстанови снапшот `before-l2-072` через VMware Workstation (правый клик → Snapshot Manager → Restore) или `vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-072`.
4. Запиши откат в `stand-log.md`.

## 6. Ошибки новичков и безопасность

1. **Применить GPO парольной политики сразу на весь домен.** К чему приводит: все пользователи, у которых пароль короче 14 символов, не смогут его сменить; блокировка после 5 попыток выключит половину офиса в первый же день. Как правильно: пилот на OU `IT`, неделя наблюдения, потом раскатка.

2. **Поставить `PermitRootLogin no` и закрыть текущую SSH-сессию.** К чему приводит: если ключи не настроены и root был единственным входом — потеря доступа к серверу. Как правильно: сначала проверить новую сессию в отдельном окне, потом закрывать старую.

3. **Отключить `PasswordAuthentication` на Linux, не настроив ключи.** К чему приводит: никто не войдёт, включая тебя. Как правильно: сначала ключи для всех пользователей, потом отключение пароля.

4. **Включить `RequireSecuritySignature` на FS01 без проверки клиентов.** К чему приводит: старые клиенты (Windows XP/2003, некоторые NAS) теряют доступ к `\\FS01\Obshchee`. Как правильно: инвентаризация клиентов, пилот, потом включение.

5. **Слепо скопировать весь CIS Benchmark Level 2.** К чему приводит: ломается совместимость (например, отключение NTLM рвёт старые приложения, отключение LLMNR ломает разрешение имён в одноранговой сети). Как правильно: Level 1 — база, Level 2 — точечно, с обоснованием.

6. **Не фиксировать отклонения.** К чему приводит: аудитор находит то же самое через полгода, а ты не помнишь, почему так оставил. Как правильно: каждое отклонение — в отчёте, с причиной и сроком.

7. **Менять настройки на проде без снапшота и Change Request.** К чему приводит: откат невозможен, инцидент. Как правильно: снапшот/бэкап, окно изменений, план отката.

8. **Считать, что «hardening = безопасность».** К чему приводит: затянутые гайки без мониторинга и обновлений не спасают от эксплойта. Как правильно: hardening + патчи + мониторинг + резервные копии — только вместе.

### Безопасность

В боевой среде нельзя: применять GPO парольной политики без согласования с бизнесом (это блокирует работу), отключать сервисы «на всякий случай» без инвентаризации зависимостей, хранить пароли от локальных админов в открытом виде (для этого есть LAPS — урок 23), отключать аудит ради «чистых журналов» (аудит — это доказательство для аудитора и для разбора инцидентов). На стенде пароли учебные (`Lab#2026-vektor`), но привычку «пароль — только в менеджере секретов» вырабатывай сейчас; в рабочей среде это обязательное требование.

## 7. Вопросы на собеседовании

**Вопрос 1.** «Что такое hardening и зачем он нужен?»
Как задают: «Расскажи, что ты понимаешь под hardening серверов».
Ответ: «Это приведение системы к заранее описанному безопасному состоянию и удержание её в нём. Опирается на публичные чек-листы — CIS Benchmark, STIG, внутренний стандарт. Включает парольную политику, отключение ненужных сервисов, аудит, ограничение прав, обновления. Ключевое — это управление изменениями: каждое изменение фиксируется, тестируется, откатывается. На стенде я делал это через GPO для Windows и через `sshd_config` и `login.defs` для Linux, с отчётом по каждому пункту CIS».
Что хочет услышать: понимание, что это процесс, а не скрипт; знание CIS; упоминание отката и отчёта.
Красный флаг: «нужно просто отключить всё лишнее» без понимания зависимостей.

**Вопрос 2.** «Как проверить, что парольная политика соответствует требованиям?»
Как задают: «Аудитор просит доказать, что пароли не короче 14 символов. Что покажешь?»
Ответ: «На Windows — `net accounts` для быстрой проверки и `secedit /export` для выгрузки полного шаблона безопасности; на домене — `Get-ADDefaultDomainPasswordPolicy`. На Linux — `grep` по `/etc/login.defs` и `pwquality.conf`, плюс `passwd -S` для статуса конкретной учётки. В отчёте — таблица: пункт CIS, текущее значение, статус, действие. Если политика задана GPO — покажу `gpresult /r` на клиенте, что она реально применилась».
Что хочет услышать: знание конкретных команд, понимание разницы между «настроено» и «применено».
Красный флаг: «посмотрю в GUI» без команды.

**Вопрос 3.** «Как отключить SMBv1 и что при этом может сломаться?»
Как задают: «Аудитор требует выключить SMBv1. Твои действия?»
Ответ: «Сначала проверю, включён ли он: `Get-SmbServerConfiguration | Select EnableSMB1Protocol`. В Windows Server 2022 он по умолчанию выключен, в старых — может быть включён. Если включён — выясню, кто его использует: старые NAS, Windows XP/2003, некоторые принтеры, 1С на старых клиентах. Отключение — через `Set-SmbServerConfiguration -EnableSMB1Protocol $false` или через GPO. Сломаться может доступ к старым сетевым ресурсам; поэтому — инвентаризация, пилот, потом раскатка. В отчёте фиксирую, что проверил».
Что хочет услышать: понимание риска совместимости, а не «просто выключу».
Красный флаг: «выключу и всё» без проверки зависимостей.

**Вопрос 4.** «Чем CIS Level 1 отличается от Level 2?»
Как задают: «Какой профиль CIS ты бы применил на файловом сервере?»
Ответ: «Level 1 — базовый, ломает мало, применим почти везде. Level 2 — жёсткий, может сломать совместимость, применяется точечно, с обоснованием. На файловом сервере я бы взял Level 1 как базу, а из Level 2 — только те пункты, которые не конфликтуют с бизнес-приложениями. Каждое отклонение — в отчёте с причиной. Плюс профили: L1 Workstation, L1 Server, L2 Server — для сервера беру Server-профиль».
Что хочет услышать: понимание градации и того, что выбор обосновывается.
Красный флаг: «применю всё, что есть».

**Вопрос 5.** «Что делать, если после hardening что-то сломалось?»
Как задают: «Ты включил подпись SMB, и бухгалтерия потеряла доступ к папке. Что делаешь?»
Ответ: «Сначала — откат: снимаю настройку (или восстанавливаю снапшот/бэкап), возвращаю доступ. Потом — разбор: кто именно потерял доступ, какой клиент, какая версия. Дальше — либо обновляю клиента, либо оставляю настройку выключенной и фиксирую как принятый риск с компенсирующей мерой. В отчёт — инцидент, причина, решение. В следующий раз — пилот на одной машине перед раскаткой».
Что хочет услышать: приоритет восстановления сервиса над «правильностью», потом разбор, фиксация.
Красный флаг: «буду искать причину, пока не найду» без отката.

## 8. Источники (официальная документация)

- **Center for Internet Security** — домен `cisecurity.org`. Раздел «CIS Benchmarks». Поиск: `CIS Benchmark Windows Server 2022`, `CIS Benchmark Ubuntu 24.04`.
- **Microsoft Learn** — домен `learn.microsoft.com`. Статьи «Security baselines» (Windows Server), «Security policy settings», «SMB security enhancements», «AuditPol». Поиск: `Windows Server security baseline Microsoft`, `secedit export security policy`.
- **Microsoft Learn** — домен `learn.microsoft.com`. Статья «Group Policy overview» и «Security baselines guide». Поиск: `GPO security baseline deploy`.
- **Ubuntu Documentation** — домен `ubuntu.com/server/docs`. Раздел «OpenSSH server», «Security». Поиск: `Ubuntu OpenSSH server configuration`.
- **OpenSSH manual pages** — домен `man.openbsd.org`. Страница `sshd_config(5)`. Поиск: `sshd_config man page`.
- **Debian Administrator's Handbook** — домен `debian-handbook.info`. Раздел про безопасность и PAM. Поиск: `Debian handbook security PAM`.
- **NIST** — домен `nist.gov`. Публикации SP 800-53, SP 800-123 (Guide to General Server Security). Поиск: `NIST SP 800-123 server security`.
- **ФСТЭК России** — домен `fstec.ru`. Приказы №17 и №21 (требования к защите информации). Поиск: `ФСТЭК приказ 17 меры защиты`. [ПРОВЕРИТЬ актуальность редакции на 2026 год]
- **Astra Linux** — домен `astralinux.ru`. Документация по настройке безопасности, руководство администратора. Поиск: `Astra Linux руководство администратора безопасность`. [ПРОВЕРИТЬ актуальный раздел]
