# Samba и интеграция Linux с Active Directory: файловые шары, ввод в домен, Kerberos

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, тема: «Не открывается папка бухгалтерии с Linux-машины».

> **Пользователь:** Сидоров Алексей, склад (пишет через коллегу, у самого ВМ нет)
> **ВМ:** UBU01 (10.10.10.30)
> **Что написал:** «На UBU01 пытаюсь зайти в `\\FS01\Buh` под доменной учёткой — просит пароль, ввожу `Lab#2026-vektor`, не пускает. Под локальным `adm.student` тоже не пускает. Раньше с Windows всё работало. Нужно сдать отчёт до конца дня.»
> **Срочность:** средняя, до конца рабочего дня.

Ситуация типовая: в компании есть Windows-домен `corp.vektor.lab`, файловый сервер FS01 с шарами `Obshchee`, `Buh`, `HR`, и есть Linux-серверы (UBU01, ASTRA01). Linux-машины должны уметь две вещи: **ходить в Windows-шары** под доменными учётками (клиент Samba) и **сами отдавать шары** так, чтобы Windows-клиенты заходили под своими доменными логинами без второй учётки (сервер Samba + winbind/sssd). Плюс третий сценарий — Linux-сервер вводится в домен, и его пользователи/группы приходят из AD.

После этой главы ты будешь уметь: ввести Linux-машину в домен, проверить Kerberos-билет через `kinit`/`klist`, настроить `smb.conf` для шары с доменной аутентификацией, разобрать типовые ошибки (`NT_STATUS_LOGON_FAILURE`, `KRB5KDC_ERR_PREAUTH_FAILED`, `clock skew`), и объяснить на собеседовании, чем SMB отличается от NFS и зачем нужен Kerberos.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

**SMB/CIFS** — протокол доступа к файлам и принтерам, родной для Windows. Samba — свободная реализация SMB-сервера и клиента для Linux. Порт **445/tcp** (SMB over TCP), для старых сценариев ещё 139/tcp (NetBIOS over TCP). В современном домене используется SMB 2.x/3.x с подписью и шифрованием.

**Kerberos** — протокол аутентификации в AD. Порт **88/tcp+udp** на контроллере домена (KDC). Идея: пользователь один раз получает **TGT** (Ticket Granting Ticket) у KDC, потом предъявляет его сервисам (FS01, UBU01) и получает **service ticket** на конкретный сервис. Пароль по сети не летает. Критично: **время клиента и KDC не должно расходиться больше чем на 5 минут** (по умолчанию), иначе `KRB5KDC_ERR_PREAUTH_FAILED` или `clock skew too great`.

**DNS** — фундамент: клиент находит KDC и DC по SRV-записям `_kerberos._tcp.corp.vektor.lab`, `_ldap._tcp.corp.vektor.lab`. Если DNS на Linux смотрит не на DC01 (10.10.10.10), Kerberos не найдёт KDC.

**LDAP** — порт **389/tcp** (636 для LDAPS), используется для чтения пользователей/групп из AD. Samba/winbind/sssd ходят в LDAP, чтобы сопоставить SID Windows с UID/GID Linux.

Схема взаимодействия:

```text
   Linux-клиент (UBU01)                DC01 (10.10.10.10)              FS01 (10.10.10.20)
   ┌──────────────────┐                ┌──────────────────┐            ┌──────────────────┐
   │ smbclient        │  1. DNS/SRV    │ DNS + KDC + LDAP │            │ Samba/Windows    │
   │ kinit            │ ─────────────► │ (порты 53,88,389)│            │ SMB-сервер       │
   │ winbind/sssd     │  2. TGT        │                  │            │ шара \\FS01\Buh  │
   │                  │ ◄───────────── │                  │            │                  │
   │                  │  3. service ticket для cifs/FS01   │            │                  │
   │                  │ ───────────────────────────────────┼──────────► │ проверка билета  │
   │                  │  4. SMB-сессия (445/tcp)           │            │ доступ к файлам  │
   └──────────────────┘                                    └────────────┘                  │
```

Два режима интеграции Linux с AD:
- **Клиент** — Linux ходит в Windows-шары. Достаточно `smbclient` + `krb5-user` + `kinit`.
- **Сервер + член домена** — Linux сам отдаёт шары и/или пускает доменных пользователей логиниться. Нужны `samba`, `winbind` (или `sssd`), `krb5-user`, `libpam-winbind`, `libnss-winbind`, ввод в домен через `net ads join` или `realm join`.

## 3. Аналогия из жизни

Представь большой бизнес-центр. **DC01** — это ресепшн, где выдают пропуск (TGT). Пропуск одноразовый на вход, но с ним ты идёшь к любой двери. **FS01** — офис с охраной на входе: охранник смотрит не на твоё лицо, а на пропуск, выданный ресепшном, и сверяет, что печать настоящая (service ticket). **Kerberos** — это система пропусков с криптографической печатью: подделать нельзя, но пропуск действует только 10 часов и только если твои часы синхронизированы с часами ресепшна (иначе охранник скажет «у вас часы врут, пропуск недействителен»). **Samba** — это и есть тот самый охранник на двери Linux-офиса, который умеет читать пропуска, выданные ресепшном Windows.

Аналогия ломается в одном: в реальном бизнес-центре пропуск можно показать любому охраннику, а в Kerberos service ticket выдаётся **на конкретный сервис** (`cifs/fs01.corp.vektor.lab`), и предъявить его другому серверу нельзя.

## 4. Практика и команды

Все команды — на **UBU01** (10.10.10.30, Ubuntu Server 24.04, sudo-пользователь `adm.student`). Домен `corp.vektor.lab` уже развёрнут (L1 №42), DC01 — контроллер домена.

**1. Проверить DNS и доступность KDC.** Прежде чем что-то настраивать, убедись, что UBU01 видит DC01 и резолвит SRV-записи.

```bash
sudo apt update
sudo apt install -y krb5-user samba smbclient winbind libpam-winbind libnss-winbind
# при установке krb5-user спросит realm — введи CORP.VEKTOR.LAB (заглавными)
dig +short _kerberos._tcp.corp.vektor.lab SRV
dig +short _ldap._tcp.corp.vektor.lab SRV
```

Ожидаемо: строки вида `0 100 88 dc01.corp.vektor.lab.` — это SRV-записи KDC. Если пусто — проблема в DNS (проверь `/etc/resolv.conf` или netplan: nameserver должен быть `10.10.10.10`).

**2. Синхронизировать время.** Kerberos не терпит расхождения >5 минут.

```bash
timedatectl
sudo timedatectl set-ntp true
# если NTP-сервера нет — хотя бы выставить вручную по DC01:
sudo date -s "$(date -u)"
```

Смотри поле `System clock synchronized: yes`. На стенде без внешнего NTP можно синхронизировать вручную с хоста.

**3. Получить TGT через kinit.** Это базовая проверка, что Kerberos работает.

```bash
kinit adm.student@CORP.VEKTOR.LAB
klist
```

`kinit` спросит пароль (`Lab#2026-vektor`). `klist` покажет выданный билет:

```text
Valid starting       Expires              Service principal
05/15/2026 10:12:03  05/15/2026 20:12:03  krbtgt/CORP.VEKTOR.LAB@CORP.VEKTOR.LAB
```

Если видишь `krbtgt/...` — Kerberos работает. Если `kinit: Preauthentication failed` — неверный пароль или рассинхрон времени.

**4. Зайти в Windows-шару через smbclient под Kerberos.**

```bash
smbclient -k //fs01.corp.vektor.lab/Buh -c 'ls'
```

Ключ `-k` — использовать Kerberos (билет из `klist`). Ожидаемо: список файлов шары `Buh`. Если `NT_STATUS_ACCESS_DENIED` — учётка `adm.student` не в группе `GG-Buh` (это нормально, шара только для бухгалтерии).

**5. Зайти под доменной учёткой ivanov (у него есть доступ к Buh).**

```bash
kinit ivanov@CORP.VEKTOR.LAB
smbclient -k //fs01.corp.vektor.lab/Buh -c 'ls'
```

Пароль `ivanov` — тот, что задан в AD (в лабораторных L1 №43). Ожидаемо: список файлов. Это и есть «прозрачный» доступ без второй учётки.

**6. Ввести UBU01 в домен.** Два пути — `net ads join` (родной для Samba) и `realm join` (через realmd/sssd). На стенде используем `net ads join`, потому что дальше настраиваем Samba-сервер.

```bash
sudo kinit adm.student@CORP.VEKTOR.LAB
sudo net ads join -U adm.student
```

Ожидаемо: `Joined 'UBU01' to dns domain 'corp.vektor.lab'`. Если `Failed to join domain: failed to lookup DC info for domain 'CORP.VEKTOR.LAB' over rpc` — снова DNS или брандмауэр DC01 (порт 445/135).

**7. Проверить, что машина в домене.**

```bash
sudo net ads testjoin
sudo net ads info
```

`testjoin` вернёт `Join is OK`. `info` покажет LDAP-сервер, KDC, время DC01 — полезно для диагностики.

**8. Настроить `/etc/samba/smb.conf` как член домена + шара.**

```ini
[global]
   workgroup = VEKTOR
   realm = CORP.VEKTOR.LAB
   security = ADS
   kerberos method = secrets and keytab
   idmap config * : backend = tdb
   idmap config * : range = 3000-7999
   idmap config VEKTOR : backend = rid
   idmap config VEKTOR : range = 10000-999999
   template shell = /bin/bash
   winbind use default domain = yes

[Buh]
   path = /srv/samba/buh
   read only = no
   valid users = @"VEKTOR\GG-Buh"
   force group = "VEKTOR\GG-Buh"
   create mask = 0660
   directory mask = 0770
```

Ключевое: `security = ADS` (доменная аутентификация), `idmap config VEKTOR : backend = rid` (сопоставление SID→UID по алгоритму RID, без явной таблицы), `valid users = @"VEKTOR\GG-Buh"` — доступ только группе бухгалтерии.

**9. Перезапустить winbind и Samba, проверить пользователей из AD.**

```bash
sudo systemctl restart winbind smbd nmbd
wbinfo -t
wbinfo -u | head
getent passwd ivanov
```

`wbinfo -t` — `checking the trust secret ... succeeded`. `wbinfo -u` — список доменных пользователей. `getent passwd ivanov` должен вернуть строку с UID из диапазона 10000+ — значит, NSS видит winbind.

**10. Проверить шару с Windows-клиента.** На **WIN11-CL01** (10.10.10.51, доменная учётка ivanov):

```powershell
net use \\ubu01\Buh /user:VEKTOR\ivanov
dir \\ubu01\Buh
```

Ожидаемо: доступ есть у ivanov (он в `GG-Buh`), у petrova — `Access is denied`. Это и есть проверка, что шара работает по доменным группам.

**11. Диагностика: посмотреть билеты и логи.**

```bash
sudo klist -k /etc/krb5.keytab
sudo journalctl -u winbind -n 50 --no-pager
sudo tail -n 50 /var/log/samba/log.smbd
```

`klist -k` покажет keytab (машинный ключ UBU01 в домене). Логи winbind — где именно падает аутентификация.

**12. Выход из домена (если нужно переделать).**

```bash
sudo net ads leave -U adm.student
sudo rm /etc/krb5.keytab
```

Ожидаемо: `Deleted account for 'UBU01' in realm 'CORP.VEKTOR.LAB'`. После этого машина снова в WORKGROUP.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- **DC01** (10.10.10.10): Windows Server 2022, AD DS развёрнут, домен `corp.vektor.lab` (NetBIOS `VEKTOR`), DNS-зона AD-интегрированная, есть OU `Company` с подразделениями `Бухгалтерия`, `HR`, `Склад`, `IT`, группы `GG-Buh`, `GG-HR`, `GG-Sklad`, `GG-IT`, пользователи `ivanov`, `petrova`, `sidorov`, `adm.student`.
- **FS01** (10.10.10.20): Windows Server 2022, в домене, шары `\\FS01\Obshchee`, `\\FS01\Buh`, `\\FS01\HR` с NTFS-правами на группы.
- **UBU01** (10.10.10.30): Ubuntu Server 24.04, статический IP, SSH, sudo-пользователь `adm.student`, DNS указывает на 10.10.10.10.
- **WIN11-CL01** (10.10.10.51): Windows 11, в домене, доменная учётка `ivanov` доступна для входа.
- Пароль всего стенда: `Lab#2026-vektor`.

### Снапшот

В VMware Workstation на хосте (PowerShell, `vmrun -T ws`):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-058
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-058
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-058
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-058
```

WIN11-CL01 зашифрована из-за vTPM, поэтому `-vp` с паролем шифрования [ПРОВЕРИТЬ синтаксис в твоей версии VMware].

### Шаги

1. **На UBU01 — проверить DNS и время.** Убедиться, что `dig +short _kerberos._tcp.corp.vektor.lab SRV` возвращает запись DC01, а `timedatectl` показывает синхронизированное время. Если DNS не на 10.10.10.10 — поправить в netplan (`/etc/netplan/*.yaml`), применить `sudo netplan apply`.

2. **На UBU01 — установить пакеты.** `sudo apt install -y krb5-user samba smbclient winbind libpam-winbind libnss-winbind`. При установке `krb5-user` указать realm `CORP.VEKTOR.LAB` (заглавными), KDC `dc01.corp.vektor.lab`, admin server `dc01.corp.vektor.lab`.

3. **На UBU01 — проверить Kerberos клиентом.** `kinit adm.student@CORP.VEKTOR.LAB`, затем `klist`. Ожидаемо: билет `krbtgt/CORP.VEKTOR.LAB@CORP.VEKTOR.LAB`.

4. **На UBU01 — зайти в шару FS01 под ivanov.** `kinit ivanov@CORP.VEKTOR.LAB`, затем `smbclient -k //fs01.corp.vektor.lab/Buh -c 'ls'`. Ожидаемо: список файлов шары `Buh`.

5. **На UBU01 — ввести в домен.** `sudo kinit adm.student@CORP.VEKTOR.LAB`, `sudo net ads join -U adm.student`. Ожидаемо: `Joined 'UBU01' to dns domain 'corp.vektor.lab'`.

6. **На UBU01 — проверить join.** `sudo net ads testjoin` → `Join is OK`. `sudo net ads info` → LDAP server `dc01.corp.vektor.lab`, KDC `dc01.corp.vektor.lab`.

7. **На UBU01 — настроить `/etc/samba/smb.conf`.** Внести блок `[global]` с `security = ADS`, `realm = CORP.VEKTOR.LAB`, `idmap config VEKTOR : backend = rid`, и блок `[Buh]` с `path = /srv/samba/buh`, `valid users = @"VEKTOR\GG-Buh"`. Создать папку: `sudo mkdir -p /srv/samba/buh`, `sudo chown root:"VEKTOR\GG-Buh" /srv/samba/buh` [ПРОВЕРИТЬ, что chown принимает доменную группу — обычно да, если winbind в NSS].

8. **На UBU01 — перезапустить службы и проверить.** `sudo systemctl restart winbind smbd nmbd`, `sudo systemctl enable winbind smbd nmbd`. `wbinfo -t` → `succeeded`. `wbinfo -u | head` → список доменных пользователей. `getent passwd ivanov` → строка с UID 10000+.

9. **На WIN11-CL01 — проверить шару с Windows.** Войти как `VEKTOR\ivanov`, открыть `\\ubu01\Buh` в Проводнике или `dir \\ubu01\Buh` в PowerShell. Ожидаемо: доступ есть. Затем попробовать под `VEKTOR\petrova` — `Access is denied` (она не в `GG-Buh`).

10. **На UBU01 — посмотреть keytab и логи.** `sudo klist -k /etc/krb5.keytab` → машинный ключ `UBU01$@CORP.VEKTOR.LAB`. `sudo journalctl -u winbind -n 30 --no-pager` → без ошибок.

11. **Записать в `C:\Lab\vektor\stand-log.md`:** дата, что UBU01 введён в домен, шара `[Buh]` доступна по `GG-Buh`, снапшот `before-l2-058`.

### Проверка

- [ ] `dig +short _kerberos._tcp.corp.vektor.lab SRV` на UBU01 возвращает запись DC01.
- [ ] `klist` после `kinit adm.student@CORP.VEKTOR.LAB` показывает TGT.
- [ ] `smbclient -k //fs01.corp.vektor.lab/Buh -c 'ls'` под ivanov возвращает список файлов.
- [ ] `sudo net ads testjoin` → `Join is OK`.
- [ ] `wbinfo -t` → `succeeded`, `wbinfo -u` возвращает доменных пользователей.
- [ ] `getent passwd ivanov` возвращает UID из диапазона 10000+.
- [ ] С WIN11-CL01 под `VEKTOR\ivanov` открывается `\\ubu01\Buh`, под `VEKTOR\petrova` — нет.
- [ ] В `stand-log.md` записаны изменения.

### Сломай и почини

> **Пользователь:** Иванов Иван, бухгалтерия
> **ВМ:** WIN11-CL01 (10.10.10.51)
> **Что написал:** «Открываю `\\ubu01\Buh` — пишет "Не удаётся получить доступ к \\ubu01\Buh. Учётная запись не из этого домена" или просит пароль в цикле. Утром работало. Пароль не менял.»
> **Срочность:** высокая, закрытие месяца.

**Как воспроизвести поломку.** На UBU01 (под sudo) сбить время на 10 минут вперёд:

```bash
sudo timedatectl set-ntp false
sudo date -s "+10 minutes"
```

Kerberos-билеты, выданные ранее, становятся невалидными из-за расхождения времени с DC01 >5 минут. Windows-клиент при подключении к шаре получает отказ аутентификации.

**Диагностика по шагам.**

1. На UBU01: `timedatectl` — видим `System clock synchronized: no` и время, отличающееся от реального.
2. На UBU01: `sudo journalctl -u winbind -n 50 --no-pager` — ищем `KRB5KRB_AP_ERR_SKEW` или `Clock skew too great`.
3. На UBU01: `kinit adm.student@CORP.VEKTOR.LAB` — падает с `Preauthentication failed` или `Clock skew`.
4. На WIN11-CL01: `klist` — старые билеты ещё живы, но при обращении к UBU01 сервер отвергает их.
5. Сравнить время: `w32tm /query /status` на WIN11-CL01 и `date` на UBU01 — расхождение видно.

**Решение.**

```bash
sudo timedatectl set-ntp true
# если NTP недоступен — выставить вручную по DC01:
sudo date -s "2026-05-15 10:30:00"
sudo systemctl restart winbind smbd
sudo kinit adm.student@CORP.VEKTOR.LAB
sudo net ads testjoin
```

**Ответ пользователю:** «Проблема была в рассинхронизации времени на сервере UBU01 — Kerberos-аутентификация требует, чтобы часы сервера и контроллера домена расходились не больше чем на 5 минут. Время синхронизировали, службы перезапустили. Попробуйте снова открыть `\\ubu01\Buh` — должно работать. Если снова попросит пароль — напишите, посмотрим билеты.»

**Закрытие заявки:** категория «Аутентификация / Kerberos», решение «синхронизация времени», в `stand-log.md` — запись о поломке и фиксе. Профилактика: включить NTP на всех Linux-серверах стенда.

### Что изменилось на стенде

- **UBU01:** установлены `krb5-user`, `samba`, `smbclient`, `winbind`, `libpam-winbind`, `libnss-winbind`; машина введена в домен `corp.vektor.lab` (`net ads join`); настроен `/etc/samba/smb.conf` с `security = ADS` и шарой `[Buh]`; создана папка `/srv/samba/buh`; службы `winbind`, `smbd`, `nmbd` включены и запущены; в `/etc/krb5.keytab` — машинный ключ.
- **DC01:** в AD появилась учётная запись компьютера `UBU01$` (создана автоматически при join).
- **FS01, WIN11-CL01:** без изменений (использовались как клиенты для проверки).
- **stand-log.md:** запись о вводе UBU01 в домен и шаре `[Buh]`.

### Откат

В VMware Workstation на хосте:

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-058
vmrun -T ws start "C:\Lab\vektor\VMs\UBU01\UBU01.vmx"
```

Аналогично для DC01, FS01, WIN11-CL01 (для WIN11-CL01 — с `-vp "Lab#2026-vektor"`). После отката UBU01 снова в WORKGROUP, учётка компьютера `UBU01$` в AD останется — при повторном join её можно удалить вручную через `dsa.msc` или `net ads join` перезапишет.

## 6. Ошибки новичков и безопасность

1. **DNS на Linux смотрит не на DC01.** → `net ads join` падает с `failed to lookup DC info`, `kinit` не находит KDC. → Проверять `/etc/resolv.conf` или netplan, `dig _kerberos._tcp.corp.vektor.lab SRV` до любых манипуляций.

2. **Рассинхрон времени.** → `KRB5KRB_AP_ERR_SKEW`, «пароль не подходит» при верном пароле. → Включить NTP (`timedatectl set-ntp true`), на стенде — синхронизировать вручную.

3. **`security = ADS` без `idmap config`.** → Пользователи из AD получают UID 0 или невидимые UID, файлы создаются от `nobody`. → Всегда настраивать `idmap config VEKTOR : backend = rid` (или `ad`) с диапазоном.

4. **Забыли `wbinfo -t` после join.** → Шара «работает», но пускает всех или никого. → Всегда проверять `wbinfo -t`, `wbinfo -u`, `getent passwd ivanov` после настройки.

5. **Шара с `read only = no` и `valid users` без группы.** → Любой доменный пользователь пишет в папку бухгалтерии. → Всегда `valid users = @"VEKTOR\GG-Buh"` и `force group`, плюс NTFS-права на FS01 как второй слой.

6. **`net ads join` под локальным `adm.student` без `kinit`.** → `Failed to join domain: Access denied`. → Сначала `kinit adm.student@CORP.VEKTOR.LAB`, потом join.

7. **Забыли `systemctl enable winbind`.** → После перезагрузки UBU01 шара отдаёт `NT_STATUS_NO_SUCH_USER`. → `systemctl enable winbind smbd nmbd`.

8. **Правка `smb.conf` без `testparm`.** → Синтаксическая ошибка, smbd не стартует. → Всегда `sudo testparm` перед `systemctl restart smbd`.

### Безопасность

- **Не отключай `smb signing` и `smb encrypt`** «чтобы работало быстрее» — в боевой среде это открывает SMB-relay атаки. На стенде можно, но помечай.
- **Не давай `valid users = @users`** (все доменные пользователи) на шару с конфиденциальными данными — только конкретные группы.
- **Пароль `Lab#2026-vektor` — только для стенда.** В реальной работе пароли учёток и keytab-файлы (`/etc/krb5.keytab`) — секреты; keytab нельзя копировать на другие машины, он даёт права компьютера в домене.
- **`net ads join` под доменным админом** — на стенде ок, в бою используют отдельную учётку с минимальными правами на join (делегирование в AD).

## 7. Вопросы на собеседовании

**Вопрос 1. Чем SMB отличается от NFS и когда что выбирать?**
Как задают: «У нас Windows-домен и Linux-серверы. Что использовать для файловых шар — SMB или NFS?»
Ответ: SMB — родной протокол Windows, интегрируется с AD/Kerberos «из коробки», даёт ACL, теневые копии, блокировки. NFS — родной для Unix, проще, быстрее на Linux-клиентах, но с AD дружит хуже (нужен Kerberos-настроенный NFSv4, реже используется). В смешанной среде с AD обычно SMB через Samba; в чисто Linux-кластере — NFS. На стенде я настраивал Samba-шару с `security = ADS` и доступом по группе `GG-Buh` — это типовой сценарий.
Что хочет услышать: понимание, что выбор диктуется клиентами и аутентификацией, а не «что мне нравится».
Красный флаг: «SMB — это старый протокол, его не используют» или путаница SMB/CIFS.

**Вопрос 2. Как Linux-машина входит в AD и что происходит «под капотом»?**
Как задают: «Расскажи, что делает `net ads join` и что появляется в AD после него.»
Ответ: `net ads join` под доменной учёткой с правами на join создаёт в AD учётную запись компьютера (`UBU01$`), генерирует машинный пароль, сохраняет его в `/etc/krb5.keytab` и secrets.tdb, прописывает DNS-запись. После этого машина может получать Kerberos-билеты как компьютер, а `winbind`/`sssd` — читать пользователей и группы из LDAP. Проверка — `net ads testjoin`, `wbinfo -t`, `klist -k /etc/krb5.keytab`.
Что хочет услышать: понимание, что join — это не «магия», а создание computer account + keytab.
Красный флаг: «Просто ставлю Samba и всё работает» без упоминания keytab и computer account.

**Вопрос 3. Пользователь не может зайти в шару, пароль верный. С чего начнёшь?**
Как задают: «Шара на Samba, доменная учётка, пароль верный, а доступа нет. Диагностика.»
Ответ: По слоям. 1) DNS и время на сервере (`dig SRV`, `timedatectl`) — Kerberos не терпит рассинхрона. 2) `kinit` под этой учёткой — работает ли Kerberos вообще. 3) `wbinfo -t`, `wbinfo -u`, `getent passwd <user>` — видит ли winbind пользователя. 4) `testparm`, `valid users` в `smb.conf`, членство в группе (`wbinfo -r <user>`). 5) Логи `journalctl -u winbind`, `/var/log/samba/log.smbd`. 6) NTFS-права на стороне FS01, если шара на Windows. На стенде я ловил именно рассинхрон времени — симптом «пароль не подходит» при верном пароле.
Что хочет услышать: системную диагностику по слоям, а не «перезапустить Samba».
Красный флаг: сразу «переустановлю Samba» или «отключу Kerberos».

**Вопрос 4. Что такое Kerberos TGT и service ticket, зачем два билета?**
Как задают: «Объясни, как работает Kerberos-аутентификация в AD.»
Ответ: Пользователь один раз аутентифицируется у KDC (DC01) и получает TGT — билет на предъявление KDC. TGT живёт ~10 часов. Когда нужен доступ к сервису (FS01, UBU01), клиент идёт к KDC с TGT и получает service ticket на конкретный SPN (`cifs/fs01.corp.vektor.lab`). Service ticket предъявляется сервису, тот проверяет подпись KDC. Пароль по сети не передаётся. Два билета — чтобы не аутентифицироваться заново на каждый сервис и чтобы service ticket был привязан к конкретному сервису (нельзя предъявить чужому).
Что хочет услышать: понимание TGT vs service ticket и роли KDC.
Красный флаг: «Kerberos — это просто шифрование пароля».

**Вопрос 5. Зачем `idmap config` в Samba и что будет, если его не настроить?**
Как задают: «Почему в `smb.conf` нужен `idmap config`?»
Ответ: Windows оперирует SID, Linux — UID/GID. `idmap` — механизм сопоставления. Без него winbind не знает, какой UID дать доменному пользователю, файлы создаются от `nobody`/`65534`, права ломаются. `backend = rid` вычисляет UID из RID SID детерминированно (одинаково на всех серверах домена), `backend = ad` хранит соответствие в LDAP (RFC 2307), `backend = tdb` — локальная таблица. На стенде я использовал `rid` с диапазоном 10000–999999 — просто и предсказуемо.
Что хочет услышать: понимание SID↔UID и что без idmap шара «работает», но права неверные.
Красный флаг: «idmap не нужен, Samba сама разберётся».

## 8. Источники (официальная документация)

- **Samba Wiki** (wiki.samba.org), раздел «Setting up Samba as a Domain Member» — поиск: `samba domain member setup`.
- **Samba Wiki**, раздел «Idmap config» — поиск: `samba idmap config rid backend`.
- **Samba documentation** (samba.org/samba/docs), man-страницы `smb.conf(5)`, `net(8)`, `wbinfo(1)`, `smbclient(1)` — поиск: `smb.conf man page valid users`.
- **Microsoft Learn** (learn.microsoft.com), раздел «Kerberos authentication overview» — поиск: `kerberos authentication overview windows server`.
- **Ubuntu Server Guide** (ubuntu.com/server/docs), раздел «Samba» — поиск: `ubuntu server samba active directory`.
- **MIT Kerberos Documentation** (web.mit.edu/kerberos), раздел «Kerberos V5 concepts» — поиск: `kerberos v5 tgt service ticket`.
- **Red Hat documentation** (docs.redhat.com), раздел «Integrating RHEL systems directly with Windows Active Directory» — поиск: `realmd sssd active directory integration` [ПРОВЕРИТЬ актуальность раздела в текущей версии].
