# Безопасность Linux: SSH-hardening, fail2ban, firewalld/ufw, SELinux/AppArmor

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:12, срочность «высокая»:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Не могу зайти на UBU01 по SSH под `adm.student` — пишет `Permission denied (publickey)`. Вчера всё работало, я ничего не менял. Срочно, надо выгрузить отчёт с сервера».
> **Срочность:** Высокая

Ты открываешь UBU01, смотришь `journalctl -u ssh` и видишь: за ночь с адреса 10.10.10.51 прилетело несколько тысяч попыток входа, все — с паролем, все — неудачные. Кто-то (или что-то) брутфорсит SSH. А ещё вчера ты «на минутку» разрешил вход по паролю и не вернул обратно. Классика.

Тема безопасности Linux — это не «дополнительная глава для параноиков». Это то, с чего начинается любой сервер, который смотрит в сеть. В «Векторе» UBU01 — единственная Linux-машина, и именно её чаще всего пытаются «пощупать» изнутри сети. После этой главы ты будешь уметь: закрыть SSH так, чтобы брутфорс не проходил, настроить автоматическую блокировку атакующих, разобраться с локальным файрволом и понять, зачем нужны SELinux и AppArmor — и почему на Ubuntu их «нет» в привычном виде.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Безопасность Linux-сервера — это слоёный пирог. Каждый слой закрывает свою дыру, и убирать любой из них «потому что неудобно» — плохая идея.

```text
   Клиент (WIN11-CL01, ssh.exe)
        │  TCP/22
        ▼
 ┌─────────────────────────────────────────────┐
 │ 1. Сетевой фильтр (ufw / nftables)          │  ← кто вообще может стучаться на :22
 ├─────────────────────────────────────────────┤
 │ 2. sshd (демон OpenSSH)                     │  ← аутентификация: ключ или пароль
 │    ├─ PasswordAuthentication / PubkeyAuth   │
 │    ├─ AllowUsers / PermitRootLogin          │
 │    └─ MaxAuthTries, LoginGraceTime          │
 ├─────────────────────────────────────────────┤
 │ 3. fail2ban (читает логи sshd)              │  ← банит IP после N неудач
 ├─────────────────────────────────────────────┤
 │ 4. MAC (SELinux / AppArmor)                 │  ← что процессу РАЗРЕШЕНО делать
 ├─────────────────────────────────────────────┤
 │ 5. Права файлов, sudo, PAM                  │  ← кто чем владеет
 └─────────────────────────────────────────────┘
```

**SSH (Secure Shell)** — протокол удалённого доступа, TCP/22. Аутентификация бывает по паролю и по ключу (Ed25519/RSA). Ключ — это пара файлов: приватный (у клиента, никому) и публичный (на сервере в `~/.ssh/authorized_keys`). Hardening SSH — это набор директив в `/etc/ssh/sshd_config`: запретить root, запретить пароли, ограничить пользователей, уменьшить число попыток.

**fail2ban** — демон на Python, который читает лог-файлы (по умолчанию `/var/log/auth.log` на Debian/Ubuntu), ищет в них паттерны неудачных входов и через локальный файрвол (по умолчанию — `iptables`, на новых системах — `nftables`) блокирует IP на заданное время. Важно: fail2ban **не заменяет** hardening SSH, он его дополняет.

**Локальный файрвол.** В Ubuntu Server 24.04 по умолчанию стоит `nftables` (ядро), а `ufw` (Uncomplicated Firewall) — это удобная обёртка над ним. `firewalld` — аналог из мира RHEL/Fedora, на Ubuntu не ставится по умолчанию. На нашем стенде используем `ufw`.

**MAC (Mandatory Access Control)** — обязательный контроль доступа. В отличие от обычных прав (DAC, discretionary), MAC задаёт политику на уровне ядра: даже root не может сделать то, что политика запрещает. Два популярных движка: **SELinux** (RHEL, Fedora, Astra Linux в режиме `selinux`) и **AppArmor** (Ubuntu, Debian, SUSE). На Ubuntu Server 24.04 по умолчанию работает **AppArmor**; SELinux не установлен. Это важно помнить, чтобы не искать `sestatus` там, где его нет.

## 3. Аналогия из жизни

Представь офисное здание. **Файрвол** — это охрана на входе: пропускает только тех, у кого есть пропуск на нужный этаж. **SSH-hardening** — это правила внутри: «в серверную пускаем только по именному пропуску с фотографией, без пропуска — никак, и не больше трёх попыток приложить палец к сканеру». **fail2ban** — это вахтёр, который после пятой неудачной попытки записывает человека в чёрный список на сутки и больше не пускает. **AppArmor/SELinux** — это внутренние инструкции для сотрудников: «уборщице разрешено мыть полы, но запрещено открывать сейф, даже если у неё есть ключ от кабинета». Аналогия ломается на одном: в реальном здании вахтёр может ошибиться и не пустить своего, а fail2ban именно так и делает — банит по IP, и если за NAT сидят десять человек, забанят всех.

## 4. Практика и команды

Все команды — на UBU01 (10.10.10.30), под `adm.student` с `sudo`. Напоминание: SSH включён, вход по ключу уже настроен в L1 №24–29, `adm.student` — sudo-пользователь.

**1. Посмотреть текущий конфиг sshd и что реально применяется.**

```bash
sudo sshd -T | grep -Ei 'passwordauth|permitroot|pubkeyauth|allowusers|maxauthtries'
```

`sshd -T` выводит **эффективную** конфигурацию (с учётом всех `Include` и дефолтов). `grep -Ei` — регистронезависимый поиск. Пример вывода (примерный):

```text
passwordauthentication yes
permitrootlogin prohibit-password
pubkeyauthentication yes
maxauthtries 6
```

Смотреть: `passwordauthentication` должно быть `no` после hardening.

**2. Проверить, кто и откуда стучался.**

```bash
sudo journalctl -u ssh --since "24 hours ago" | grep -Ei 'failed|invalid' | tail -20
```

`journalctl -u ssh` — логи юнита sshd (в systemd-мире это основной источник, `/var/log/auth.log` на 24.04 тоже есть, но journal надёжнее). `--since` — окно. `grep` — фильтр. Примерный вывод:

```text
... sshd[1234]: Failed password for invalid user admin from 10.10.10.51 port 51234 ssh2
... sshd[1235]: Invalid user test from 10.10.10.51 port 51235 ssh2
```

Смотреть: с каких IP идут неудачи. Если это ваш же WIN11-CL01 — возможно, у пользователя сохранён старый пароль в PuTTY.

**3. Установить ufw и разрешить только SSH.**

```bash
sudo apt update
sudo apt install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw enable
sudo ufw status verbose
```

`default deny incoming` — политика по умолчанию «запрещено всё входящее». `allow 22/tcp` — исключение для SSH. `enable` включает файрвол (при первом запуске спросит подтверждение — отвечаем `y`). `status verbose` показывает правила. Примерный вывод:

```text
Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
To                         Action      From
--                         ------      ----
22/tcp                     ALLOW IN    Anywhere
```

**4. Установить fail2ban и включить jail для SSH.**

```bash
sudo apt install -y fail2ban
sudo systemctl enable --now fail2ban
sudo fail2ban-client status
sudo fail2ban-client status sshd
```

`fail2ban-client status` — список активных jail'ов (по умолчанию `sshd`). `status sshd` — детали: сколько сейчас забанено, сколько всего. Примерный вывод:

```text
Status for the jail: sshd
|- Filter
|  |- Currently failed: 3
|  |- Total failed:     47
|  `- File list:        /var/log/auth.log
`- Actions
   |- Currently banned: 1
   |- Total banned:     1
   `- Banned IP list:   10.10.10.51
```

**5. Создать локальный конфиг fail2ban (не трогая пакетный).**

```bash
sudo tee /etc/fail2ban/jail.local >/dev/null <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
port    = ssh
logpath = %(sshd_log)s
backend = systemd
EOF
sudo systemctl restart fail2ban
```

`jail.local` перекрывает `jail.conf` (пакетный файл не редактируем — его перезапишет apt). `bantime` — на сколько банить, `findtime` — окно, `maxretry` — сколько неудач. `backend = systemd` — читать journal, а не файл (на 24.04 это надёжнее).

**6. Разбанить IP вручную.**

```bash
sudo fail2ban-client set sshd unbanip 10.10.10.51
```

`set sshd unbanip <IP>` — снять бан с конкретного адреса. Пригодится, когда забанен свой.

**7. Hardening sshd — правки в drop-in файле.**

```bash
sudo tee /etc/ssh/sshd_config.d/99-hardening.conf >/dev/null <<'EOF'
PasswordAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
MaxAuthTries 3
LoginGraceTime 30
AllowUsers adm.student
EOF
sudo sshd -t
sudo systemctl reload ssh
```

`sshd -t` — проверка синтаксиса **до** перезапуска (иначе можно потерять доступ). `reload` — мягкая перезагрузка без разрыва существующих сессий. `AllowUsers adm.student` — только этот пользователь может логиниться. `PermitRootLogin no` — root по SSH не входит вообще.

**8. Проверить статус AppArmor.**

```bash
sudo aa-status
```

`aa-status` — сводка AppArmor: сколько профилей в enforce/complain. Примерный вывод:

```text
apparmor module is loaded.
12 profiles are loaded.
12 profiles are in enforce mode.
0 profiles are in complain mode.
```

Смотреть: `enforce mode` — профили работают, `complain` — только логируют. На Ubuntu Server 24.04 по умолчанию enforce.

**9. Посмотреть, что делает конкретный профиль.**

```bash
ls /etc/apparmor.d/
sudo aa-status --verbose | head -30
```

`/etc/apparmor.d/` — текстовые профили. `--verbose` — подробнее. Пример: профиль `/usr/sbin/named` (если бы был bind) ограничивает, к каким файлам может обращаться named.

**10. Проверить, есть ли SELinux (на Ubuntu его нет).**

```bash
which sestatus || echo "SELinux не установлен"
getenforce 2>/dev/null || echo "getenforce отсутствует"
```

На Ubuntu Server 24.04 обе команды отсутствуют — это норма. SELinux — это RHEL-мир (и Astra Linux в режиме `selinux`, но Astra01 у нас в L1 №30 ставилась с AppArmor-подобным `astra-safed` [ПРОВЕРИТЬ в вашей сборке]). Не путай: если видишь инструкцию «поставьте SELinux в enforcing» на Ubuntu — она не про эту систему.

**11. Проверить, что ufw и fail2ban не конфликтуют.**

```bash
sudo ufw status numbered
sudo nft list ruleset | head -40
```

`ufw status numbered` — правила с номерами (удобно удалять: `ufw delete <N>`). `nft list ruleset` — что реально в ядре. fail2ban добавляет свои правила в отдельную цепочку (`f2b-sshd`), ufw — в свою. Они сосуществуют, но если fail2ban настроен на `iptables-legacy`, а ufw — на `nftables`, баны не применятся. На 24.04 по умолчанию оба на nftables — ок.

**12. Проверить, что hardening не сломал вход по ключу.**

С WIN11-CL01 (там уже настроен ключ из L1):

```powershell
ssh adm.student@10.10.10.30 "whoami; hostname"
```

Ожидаемо: `adm.student` и `UBU01`. Если просит пароль — ключ не подхватился, смотри `~/.ssh/authorized_keys` на UBU01 и права (`chmod 600`, `chmod 700 ~/.ssh`).

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- UBU01 (10.10.10.30, Ubuntu Server 24.04, `adm.student`, SSH по ключу с WIN11-CL01 — настроено в L1 №24–29).
- WIN11-CL01 (10.10.10.51, Windows 11, клиент `ssh.exe` из OpenSSH-клиента Windows).
- DC01, FS01, WIN10-CL02, ASTRA01 — не трогаем.
- Домен `corp.vektor.lab` существует (L1 №42), но для этой лабораторной он не нужен — работаем с локальными учётками Linux.

### Снапшот

В VMware Workstation на UBU01 и WIN11-CL01: **VM → Snapshot → Take Snapshot**, имя `before-l2-055`. Через `vmrun` с хоста:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-055
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-055
```

### Шаги

1. **На UBU01 — фиксируем исходное состояние.** Под `adm.student`:
    ```bash
    sudo sshd -T | grep -Ei 'passwordauth|permitroot|maxauthtries'
    sudo systemctl status ssh --no-pager | head -5
    ```
    Ожидаемо: `passwordauthentication yes` (по умолчанию), `permitrootlogin prohibit-password`, `maxauthtries 6`. Служба `ssh` активна.

2. **На UBU01 — ставим ufw и закрываем всё, кроме SSH.**
    ```bash
    sudo apt update && sudo apt install -y ufw
    sudo ufw default deny incoming
    sudo ufw default allow outgoing
    sudo ufw allow 22/tcp
    sudo ufw enable
    sudo ufw status verbose
    ```
    Ожидаемо: `Status: active`, правило `22/tcp ALLOW IN Anywhere`. **Не закрывай SSH раньше, чем разрешишь 22** — иначе потеряешь доступ.

3. **На WIN11-CL01 — проверяем, что SSH ещё работает.**
    ```powershell
    ssh adm.student@10.10.10.30 "hostname; uptime"
    ```
    Ожидаемо: `UBU01` и строка uptime. Если висит — ufw что-то не пустил, смотри `sudo ufw status`.

4. **На UBU01 — ставим fail2ban.**
    ```bash
    sudo apt install -y fail2ban
    sudo systemctl enable --now fail2ban
    sudo fail2ban-client status
    ```
    Ожидаемо: в списке jail'ов есть `sshd`.

5. **На UBU01 — создаём `jail.local`** (команда из раздела 4, п.5). После `restart` проверяем:
    ```bash
    sudo fail2ban-client status sshd
    ```
    Ожидаемо: `Currently failed: 0`, `Currently banned: 0`, `File list` или `backend: systemd`.

6. **На WIN11-CL01 — имитируем брутфорс (учебный).** В PowerShell:
    ```powershell
    for ($i=1; $i -le 7; $i++) {
      ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no adm.student@10.10.10.30 "echo test"
    }
    ```
    Каждый раз вводим **неверный** пароль (например, `wrong`). Ожидаемо: после 5-й попытки fail2ban банит IP 10.10.10.51.

7. **На UBU01 — проверяем бан.**
    ```bash
    sudo fail2ban-client status sshd
    sudo nft list ruleset | grep -A2 f2b
    ```
    Ожидаемо: `Currently banned: 1`, `Banned IP list: 10.10.10.51`. В nftables — цепочка `f2b-sshd` с правилом drop для этого IP.

8. **На WIN11-CL01 — убеждаемся, что нас забанили.**
    ```powershell
    ssh adm.student@10.10.10.30 "hostname"
    ```
    Ожидаемо: соединение висит и отваливается по таймауту (пакеты дропаются). Это и есть работа fail2ban.

9. **На UBU01 — разбаниваем себя.**
    ```bash
    sudo fail2ban-client set sshd unbanip 10.10.10.51
    sudo fail2ban-client status sshd
    ```
    Ожидаемо: `Currently banned: 0`. С WIN11-CL01 SSH снова работает.

10. **На UBU01 — hardening sshd.** Создаём `/etc/ssh/sshd_config.d/99-hardening.conf` (команда из раздела 4, п.7), проверяем `sudo sshd -t`, затем `sudo systemctl reload ssh`.

11. **На WIN11-CL01 — проверяем, что ключ работает, а пароль — нет.**
    ```powershell
    ssh adm.student@10.10.10.30 "whoami"
    ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no adm.student@10.10.10.30 "whoami"
    ```
    Ожидаемо: первая команда — `adm.student`; вторая — `Permission denied (publickey)`.

12. **На UBU01 — смотрим AppArmor.**
    ```bash
    sudo aa-status
    ls /etc/apparmor.d/ | head
    ```
    Ожидаемо: `apparmor module is loaded`, профили в `enforce mode`. В каталоге — файлы профилей (например, `usr.sbin.sshd` [ПРОВЕРИТЬ наличие в вашей сборке]).

13. **На UBU01 — фиксируем изменения в журнале.** В `C:\Lab\vektor\stand-log.md` на хосте добавляем запись: дата, «L2 №55: ufw включён, fail2ban с jail.local, sshd hardening (PasswordAuthentication no, PermitRootLogin no, AllowUsers adm.student), AppArmor enforce».

### Проверка

- [ ] `sudo ufw status verbose` на UBU01 показывает `active` и правило `22/tcp`.
- [ ] `sudo fail2ban-client status sshd` показывает активный jail.
- [ ] После 5 неверных паролей с WIN11-CL01 IP 10.10.10.51 в `Banned IP list`.
- [ ] После `unbanip` SSH с WIN11-CL01 по ключу работает.
- [ ] `sudo sshd -T | grep passwordauth` показывает `no`.
- [ ] Вход по паролю с WIN11-CL01 даёт `Permission denied (publickey)`.
- [ ] `sudo aa-status` показывает профили в `enforce mode`.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Не могу зайти на UBU01 по SSH под `adm.student` — соединение висит и отваливается. Вчера работало. Мне срочно нужен отчёт».
> **Срочность:** Высокая

**Как воспроизвести.** На WIN11-CL01 выполнить 6–7 попыток SSH с неверным паролем (как в шаге 6). fail2ban забанит 10.10.10.51 на час (по `jail.local`).

**Диагностика.**

1. На UBU01: `sudo fail2ban-client status sshd` — видим `Banned IP list: 10.10.10.51`.
2. `sudo journalctl -u ssh --since "1 hour ago" | grep 10.10.10.51 | tail` — видим серию `Failed password` с этого IP.
3. `sudo nft list ruleset | grep -A2 f2b` — правило drop для 10.10.10.51.
4. Вывод: пользователь сам себя забанил серией неверных паролей (возможно, старый пароль в PuTTY или скрипт).

**Решение.**

```bash
sudo fail2ban-client set sshd unbanip 10.10.10.51
```

Проверить, что SSH с WIN11-CL01 снова работает. Если пользователь снова попадёт — разобраться, откуда берутся неверные пароли (сохранённый пароль в клиенте, скрипт, чужой процесс на машине).

**Ответ пользователю:** «Иван, ваш IP был временно заблокирован системой защиты от подбора паролей — за ночь с вашей машины прошла серия неудачных попыток входа. Я снял блокировку, сейчас SSH работает. Проверьте, не сохранён ли у вас старый пароль в PuTTY — если да, удалите его и используйте ключ, как настроено».

**Закрытие заявки:** категория «Доступ / SSH», решение «снят бан fail2ban», корневая причина «серия неудачных попыток входа с IP пользователя», профилактика «проверить клиент на сохранённые пароли, напомнить про ключи».

### Что изменилось на стенде

- UBU01: установлен и включён `ufw` (default deny incoming, allow 22/tcp).
- UBU01: установлен `fail2ban`, создан `/etc/fail2ban/jail.local` (bantime 1h, findtime 10m, maxretry 5, backend systemd).
- UBU01: создан `/etc/ssh/sshd_config.d/99-hardening.conf` (PasswordAuthentication no, PermitRootLogin no, PubkeyAuthentication yes, MaxAuthTries 3, LoginGraceTime 30, AllowUsers adm.student), sshd перезагружен.
- UBU01: AppArmor в enforce mode (по умолчанию, не меняли).
- WIN11-CL01: без изменений в конфигурации (только тестовые SSH-подключения).
- `stand-log.md`: запись о выполнении L2 №55.

### Откат

В VMware Workstation: **VM → Snapshot → Snapshot Manager**, выбрать `before-l2-055`, **Go to**. Через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-055
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-055
```

После отката UBU01 вернётся к состоянию «до ufw/fail2ban/hardening», SSH по ключу с WIN11-CL01 снова работает.

## 6. Ошибки новичков и безопасность

1. **Включить `ufw enable` до `ufw allow 22/tcp`.** → Потеря SSH-доступа, придётся идти в консоль VMware. → Сначала разрешить 22, потом включать.
2. **Править `/etc/ssh/sshd_config` напрямую и перезапускать без `sshd -t`.** → Синтаксическая ошибка = sshd не стартует = нет доступа. → Всегда `sudo sshd -t` перед `reload`, правки — в `sshd_config.d/99-*.conf`.
3. **Ставить `PasswordAuthentication no`, не проверив, что ключ работает.** → Себя же и заблокировал. → Сначала проверить вход по ключу в отдельной сессии, потом отключать пароль.
4. **Редактировать `/etc/fail2ban/jail.conf`.** → При обновлении пакета apt перезапишет файл, настройки потеряются. → Только `jail.local` или файлы в `jail.d/`.
5. **Искать `sestatus`/`getenforce` на Ubuntu.** → Их нет, начинающий думает, что «SELinux сломан». → На Ubuntu — AppArmor (`aa-status`), SELinux — RHEL-мир.
6. **Отключать AppArmor «потому что что-то не работает».** → Снимается целый слой защиты, часто маскирует настоящую проблему (неверные права, не тот путь). → Сначала `aa-status --verbose`, `journalctl -k | grep -i apparmor`, разобраться, какой профиль и что блокирует.
7. **Игнорировать `fail2ban` после hardening.** → Брутфорс по ключу тоже возможен (перебор ключей медленный, но реален), а логи никто не смотрит. → fail2ban + регулярный просмотр `journalctl -u ssh`.
8. **Банить по IP, не думая про NAT.** → За NAT один IP — десять сотрудников, бан одного = бан всех. → В `jail.local` учитывать `ignoreip` для доверенных подсетей (например, `10.10.10.0/24` в учебном стенде — но в бою так нельзя).

**Безопасность.** В боевой среде нельзя: отключать файрвол «на минутку» и забывать; разрешать `PermitRootLogin yes`; хранить приватные ключи без пароля на общих машинах; ставить `bantime = -1` (вечный бан) без процедуры разбана; отключать AppArmor/SELinux ради «удобства». Всё это — типовые причины инцидентов. На стенде мы делаем небезопасно только там, где это явно помечено (учебный пароль `Lab#2026-vektor`, `ignoreip` для своей подсети), и всегда пишем, как это выглядит в проде.

## 7. Вопросы на собеседовании

**Вопрос 1. «Как вы защищаете SSH-сервер, который смотрит в сеть?»**

Ответ: «Базовый набор: отключаю вход по паролю (`PasswordAuthentication no`), запрещаю root (`PermitRootLogin no`), ограничиваю пользователей (`AllowUsers`), уменьшаю `MaxAuthTries` и `LoginGraceTime`. Правки — в drop-in файле `sshd_config.d/99-hardening.conf`, проверка `sshd -t` перед `reload`. Сверху — fail2ban с `jail.local` и локальный файрвол (ufw или firewalld), разрешающий только 22/tcp. Плюс регулярный просмотр `journalctl -u ssh`».

*Что хочет услышать интервьюер:* что вы понимаете слоистость защиты и не полагаетесь на один инструмент.

*Красный флаг:* «поставил fail2ban — и всё».

**Вопрос 2. «Чем SELinux отличается от AppArmor и что у вас на Ubuntu?»**

Ответ: «Оба — MAC, обязательный контроль доступа. SELinux — на основе меток (labels), политика централизованная, сложнее, RHEL-мир. AppArmor — на основе путей к файлам, проще, Ubuntu/Debian/SUSE. На Ubuntu Server 24.04 по умолчанию AppArmor, `aa-status` показывает профили в enforce. SELinux на Ubuntu не установлен — `sestatus`/`getenforce` отсутствуют, это норма».

*Что хочет услышать интервьюер:* что вы не путаете движки и знаете, что стоит на вашей системе.

*Красный флаг:* «SELinux и AppArmor — одно и то же».

**Вопрос 3. «Пользователь жалуется, что не может зайти по SSH. Ваши действия?»**

Ответ: «Сначала смотрю, что видит пользователь: таймаут, `Permission denied`, `Connection refused` — это разные причины. Таймаут — часто файрвол или fail2ban. `Permission denied (publickey)` — ключ не подхватился или отключён пароль. `Connection refused` — sshd не слушает. Дальше на сервере: `systemctl status ssh`, `journalctl -u ssh --since "1 hour ago"`, `fail2ban-client status sshd`, `ufw status`. По логам видно, с какого IP и что происходило».

*Что хочет услышать интервьюер:* системный подход, а не «перезагрузил — заработало».

*Красный флаг:* «сразу перезапустил sshd».

**Вопрос 4. «Зачем нужен fail2ban, если у вас уже отключён вход по паролю?»**

Ответ: «Брутфорс по ключу медленный, но возможен; кроме того, fail2ban ловит не только SSH — он читает любые логи (веб-сервер, почта, FTP). И он снижает шум: боты, которые долбятся в 22 порт, отсекаются на уровне файрвола, не забивая логи и не нагружая sshd. Это дополнительный слой, а не замена hardening».

*Что хочет услышать интервьюер:* понимание, что fail2ban — про снижение шума и дополнительный барьер, а не про основную защиту.

*Красный флаг:* «fail2ban заменяет отключение паролей».

**Вопрос 5. «Что такое `jail.local` и почему не `jail.conf`?»**

Ответ: «`jail.conf` — пакетный файл, его перезапишет apt при обновлении. `jail.local` — локальный оверрайд, читается после `jail.conf` и перекрывает его. Правильно держать свои настройки в `jail.local` или в `jail.d/*.conf`. В `jail.local` задаём `bantime`, `findtime`, `maxretry`, `backend = systemd` для чтения journal».

*Что хочет услышать интервьюер:* что вы понимаете механизм оверрайдов и не потеряете настройки при обновлении.

*Красный флаг:* «правил `jail.conf`, всё работает».

## 8. Источники (официальная документация)

- **OpenSSH** — домен `www.openssh.com`, страница `sshd_config(5)` (man-страница), поиск: `sshd_config man page`.
- **Ubuntu Server Guide** — домен `ubuntu.com/server/docs`, раздел «OpenSSH server» и «Firewall», поиск: `ubuntu server openssh firewall ufw`.
- **fail2ban** — домен `github.com/fail2ban/fail2ban`, wiki и `jail.conf` в репозитории, поиск: `fail2ban jail.local documentation`.
- **AppArmor** — домен `gitlab.com/apparmor/apparmor`, wiki и man-страницы `aa-status`, поиск: `apparmor aa-status man page`.
- **SELinux** — домен `github.com/SELinuxProject/selinux`, wiki, поиск: `selinux project wiki`.
- **nftables** — домен `wiki.nftables.org`, раздел «Quick reference», поиск: `nftables quick reference`.
- **ufw** — домен `launchpad.net/ufw`, man-страница `ufw(8)`, поиск: `ufw man page`.

Всё, что касается точного поведения AppArmor-профилей на конкретной сборке Ubuntu 24.04 и наличия профиля `usr.sbin.sshd`, помечено `[ПРОВЕРИТЬ]` — проверяйте `aa-status` и `ls /etc/apparmor.d/` на своём стенде.
