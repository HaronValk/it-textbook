# Системы хранения данных: SAN/NAS, iSCSI, NFS, FC (теория), RAID и отказоустойчивость

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, приоритет «Высокий»:

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02
> **Что написала:** «Не могу открыть папку `\\FS01\HR` — пишет "Недостаточно места на диске". А вчера всё работало. У нас же сервер, там что, место кончилось?»
> **Срочность:** Высокая (завтра отчёт в налоговую)

Пользователь думает, что «сервер» — это бесконечный ящик. Инженер L2 знает: за папкой `\\FS01\HR` стоит физический (в нашем случае — виртуальный) диск, у него есть ёмкость, у него есть RAID-массив под ним, и у всего этого есть предел. Когда место кончается, надо не «добавить диск в Windows», а понять, где именно кончилось: на разделе NTFS, на виртуальном диске гипервизора, на массиве или на датасторе. Это разные уровни, и лечатся они по-разному.

Тема «системы хранения» встречается в работе L2 постоянно: файловый сервер тормозит, бэкап не влезает, после замены диска массив в деградации, iSCSI-таргет отвалился, NFS-шара не монтируется. После этой главы ты должен уметь: различать SAN и NAS, понимать, что такое iSCSI и NFS и чем они отличаются от SMB, читать состояние RAID-массива, считать полезную ёмкость с учётом RAID и parity, диагностировать «кончилось место» на всех уровнях сразу и объяснять пользователю, почему «сервер» — не бесконечный.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

### DAS, NAS, SAN — три способа дать серверу диск

- **DAS (Direct Attached Storage)** — диски прямо в сервере или в полке, подключённой к нему. Быстро, дёшево, но доступно только этому серверу. На нашем стенде FS01 и DC01 — это как раз DAS: виртуальные диски, прикреплённые к ВМ.
- **NAS (Network Attached Storage)** — сетевое хранилище, отдаёт **файлы** по сети. Протоколы: **SMB/CIFS** (Windows), **NFS** (Linux/Unix). Клиент видит папки и файлы, как локальные.
- **SAN (Storage Area Network)** — сеть хранения, отдаёт **блоки** (LUN — логические устройства). Сервер видит «сырой» диск, сам форматирует его в NTFS/ext4. Протоколы: **iSCSI** (блоки поверх TCP/IP), **FC (Fibre Channel)** — блоки поверх отдельной оптоволоконной сети, **FCoE** — FC поверх Ethernet.

Ключевое различие: **NAS = файлы, SAN = блоки**. NAS проще, SAN быстрее и гибче, но требует отдельной сети и навыков.

```text
        ФАЙЛОВЫЙ ДОСТУП (NAS)              БЛОКОВЫЙ ДОСТУП (SAN)
   ┌──────────┐    SMB/NFS    ┌──────┐   ┌──────────┐   iSCSI/FC   ┌──────┐
   │ Клиент   │──────────────▶│ NAS  │   │ Сервер   │─────────────▶│ SAN  │
   │ (видит   │               │ (фай-│   │ (видит   │              │ (от- │
   │  папки)  │               │  лы) │   │  диск)   │              │ даёт │
   └──────────┘               └──────┘   └──────────┘              │ LUN) │
                                                                   └──────┘
   Пример на стенде: FS01 + \\FS01\HR     Пример: iSCSI-таргет на UBU01,
   (SMB). NFS — теория до L2 №51-53.      диск на FS01/DC01 (лаба ниже).
```

### RAID — отказоустойчивость на уровне дисков

RAID (Redundant Array of Independent Disks) — объединение нескольких дисков в один логический с избыточностью или без.

| Уровень | Мин. дисков | Ёмкость | Отказоустойчивость | Когда применять |
|---|---|---|---|---|
| RAID 0 | 2 | 100% (сумма) | **нет**, отказ любого = потеря всех данных | Только временные/кэш-данные |
| RAID 1 | 2 | 50% | 1 диск | Системные диски, маленькие массивы |
| RAID 5 | 3 | (N−1)/N | 1 диск | Файлы, читаемые чаще, чем пишутся |
| RAID 6 | 4 | (N−2)/N | 2 диска | Большие массивы, долгое восстановление |
| RAID 10 | 4 | 50% | 1 диск в каждой зеркальной паре | БД, высокая нагрузка на запись |

Полезная ёмкость RAID 5 из 4 дисков по 1 ТБ = (4−1)×1 = **3 ТБ**. RAID 6 из 4×1 ТБ = (4−2)×1 = **2 ТБ**. RAID 10 из 4×1 ТБ = **2 ТБ**. Это надо считать в голове — половина заявок «место кончилось» упирается именно в это.

Важно: **RAID — не бэкап**. Он защищает от отказа диска, но не от удаления файла, шифровальщика или ошибки админа. Об этом подробнее в L2 №49.

### iSCSI — блоки поверх обычной сети

iSCSI инкапсулирует SCSI-команды в TCP. Порт **3260/tcp**. Терминология:
- **Target** — «сервер хранения», отдаёт LUN.
- **Initiator** — «клиент», подключается к таргету.
- **IQN** — имя в формате `iqn.2026-01.lab.vektor:storage01`.
- **CHAP** — аутентификация initiator'а по логину/паролю.

На Linux таргет обычно поднимают через **LIO** (`targetcli`) или **tgt** (`tgtd`). На Windows initiator встроен: «iSCSI Initiator» (`iscsicpl.exe`).

### NFS — файлы для Linux

NFS (Network File System) — сетевой файловый протокол, стандарт для Linux/Unix. Версии: NFSv3 (порт 2049 + rpcbind 111), NFSv4 (только 2049, проще с файрволами). На стенде NFS пока не разворачиваем — это тема L2 №51–53. Но знать, что это «SMB для Linux», нужно уже сейчас.

### FC (Fibre Channel) — теория

Отдельная сеть на оптике, свои коммутаторы (fabric), свои HBA-адаптеры. Скорость 8/16/32/64 Гбит/с. Дорого, но предсказуемо и быстро. В нашей лаборатории не воспроизводим — это теория для собеседования.

## 3. Аналогия из жизни

Представь библиотеку. **DAS** — это книжный шкаф у тебя в кабинете: быстро, но только ты им пользуешься. **NAS** — это городская библиотека: ты приходишь и берёшь конкретные книги (файлы), тебе не важно, на какой полке они лежат. **SAN** — это книгохранилище, которое выдаёт тебе **целый стеллаж** (LUN), и ты сам решаешь, как его расставить. **RAID** — это когда каждая книга есть в нескольких экземплярах: если один стеллаж сгорел, ты не потерял содержимое. **Бэкап** — это когда копия библиотеки хранится в другом здании: если сгорела вся библиотека, у тебя всё равно есть копия.

Аналогия ломается на производительности: в жизни дубликаты книг не замедляют чтение, а RAID 5 на записи медленнее одиночного диска из-за пересчёта parity.

## 4. Практика и команды

### 4.1. Посмотреть диски и разделы на Windows

```powershell
Get-Disk | Format-Table Number, FriendlyName, Size, PartitionStyle, OperationalStatus
Get-Partition | Format-Table DiskNumber, PartitionNumber, DriveLetter, Size, Type
Get-Volume | Format-Table DriveLetter, FileSystemLabel, FileSystem, Size, SizeRemaining
```

`Get-Disk` — физические/виртуальные диски, `Get-Partition` — разделы, `Get-Volume` — тома с файловой системой. Смотрим `SizeRemaining` — это то, что реально видит пользователь.

### 4.2. Посмотреть RAID-массив (Storage Spaces / Disk Management)

```powershell
Get-StoragePool
Get-VirtualDisk
Get-PhysicalDisk | Format-Table FriendlyName, MediaType, Size, HealthStatus, OperationalStatus
```

`Get-PhysicalDisk` покажет `HealthStatus` (`Healthy`/`Warning`/`Unhealthy`) — это первое, что смотрим при «тормозит диск». На стенде FS01/DC01 диски виртуальные, но команды работают.

### 4.3. Проверить свободное место на Linux

```bash
df -hT
lsblk -f
sudo du -sh /var/log/* 2>/dev/null | sort -h | tail -10
```

`df -hT` — тома с типом ФС, `lsblk -f` — блочные устройства с ФС и UUID, `du -sh` — что занимает место. Классика: `/var/log` разросся.

### 4.4. Посмотреть состояние RAID на Linux (mdadm)

```bash
cat /proc/mdstat
sudo mdadm --detail /dev/md0
```

`/proc/mdstat` — быстрый взгляд: `[UU]` — оба диска живы, `[U_]` — один выпал. `mdadm --detail` — подробности, включая `State : clean, degraded`.

### 4.5. Поднять iSCSI-таргет на Linux (LIO)

```bash
sudo apt install targetcli-fb
sudo targetcli
```

Внутри `targetcli`:
```text
/> backstores/fileio create name=disk01 file_or_dev=/srv/iscsi/disk01.img size=2G
/> iscsi/ create iqn.2026-01.lab.vektor:storage01
/> iscsi/iqn.2026-01.lab.vektor:storage01/tpg1/luns create /backstores/fileio/disk01
/> iscsi/iqn.2026-01.lab.vektor:storage01/tpg1/portals create 10.10.10.30
/> iscsi/iqn.2026-01.lab.vektor:storage01/tpg1/acls create iqn.2026-01.lab.vektor:initiator01
/> exit
```

`backstores/fileio` — файл как блочное устройство, `luns create` — привязать к таргету, `portals` — на каком IP слушать, `acls` — какой initiator допущен. Порт 3260/tcp.

### 4.6. Подключить iSCSI на Windows

```powershell
Start-Service msiscsi
iscsicpl.exe
```

В GUI: вкладка **Discovery** → **Discover Portal** → `10.10.10.30` → **Targets** → выбрать IQN → **Connect**. Или через PowerShell:

```powershell
New-IscsiTargetPortal -TargetPortalAddress 10.10.10.30
Connect-IscsiTarget -NodeAddress "iqn.2026-01.lab.vektor:storage01" -IsPersistent $true
Get-Disk | Where-Object BusType -eq 'iSCSI'
```

`-IsPersistent $true` — переподключаться после перезагрузки. `BusType -eq 'iSCSI'` — отфильтровать только сетевые диски.

### 4.7. Проверить сетевую доступность таргета

```powershell
Test-NetConnection -ComputerName 10.10.10.30 -Port 3260
```

```bash
sudo ss -tlnp | grep 3260
```

Windows: `TcpTestSucceeded : True`. Linux: `LISTEN ... 10.10.10.30:3260`. Если порт закрыт — сначала файрвол, потом служба.

### 4.8. Посчитать полезную ёмкость RAID

```text
RAID 5, 4 диска × 2 ТБ: (4−1) × 2 = 6 ТБ
RAID 6, 4 диска × 2 ТБ: (4−2) × 2 = 4 ТБ
RAID 10, 4 диска × 2 ТБ: 4 × 2 / 2 = 4 ТБ
```

Считать до того, как обещать пользователю место. И помнить: NTFS «съест» ещё ~5–10% на служебные структуры.

### 4.9. Посмотреть, что занимает место на шаре

```powershell
Get-ChildItem \\FS01\HR -Recurse -ErrorAction SilentlyContinue |
  Sort-Object Length -Descending | Select-Object -First 10 FullName, Length
```

Топ-10 файлов по размеру. `-ErrorAction SilentlyContinue` — чтобы не падать на недоступных подпапках.

### 4.10. Проверить состояние диска в Event Viewer

```powershell
Get-WinEvent -LogName System -MaxEvents 200 |
  Where-Object { $_.ProviderName -match 'disk|stor|ntfs' } |
  Select-Object TimeCreated, ProviderName, Id, Message | Format-Table -Wrap
```

Ищем события `disk` (Id 7, 11, 51 — ошибки), `Ntfs` (Id 55 — повреждение), `storahci`. Это первое, что смотрим при «диск тормозит».

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком (по хронологии L1), L2 №1–47 пройдены.
- **UBU01** (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student`) — будет играть роль iSCSI-таргета.
- **FS01** (10.10.10.20, Windows Server 2022, в домене `corp.vektor.lab`, шары `\\FS01\Obshchee`, `\\FS01\Buh`, `\\FS01\HR`) — initiator.
- **DC01** (10.10.10.10) — для проверки, что домен и DNS живы.
- **WIN11-CL01** (DHCP, доменная учётка `ivanov`) — для проверки доступа к шаре.
- Домен `corp.vektor.lab` работает, DNS — 10.10.10.10.

### Снапшот

На хосте, в PowerShell:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-048
vmrun -T ws snapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-048
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-048
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-048
```

WIN11-CL01 зашифрована из-за vTPM — поэтому `-vp`. [ПРОВЕРИТЬ синтаксис `-vp` в твоей версии VMware Workstation]

### Шаги

1. **UBU01, по SSH.** Проверь, что есть место под файл-образ:
    ```bash
    df -hT /
    ```
    Ожидаемо: корень ext4, свободно хотя бы 5 ГБ. Если меньше — освободи (`sudo apt clean`, старые логи).

2. **UBU01.** Установи таргет:
    ```bash
    sudo apt update
    sudo apt install -y targetcli-fb
    sudo systemctl enable --now rtslib-fb-targetctl 2>/dev/null || true
    ```
    Ожидаемо: пакет установлен. Служба может называться иначе — проверь `systemctl list-units | grep -i target`. [ПРОВЕРИТЬ имя юнита в твоей версии Ubuntu 24.04]

3. **UBU01.** Создай файл-образ и настрой таргет:
    ```bash
    sudo mkdir -p /srv/iscsi
    sudo truncate -s 2G /srv/iscsi/disk01.img
    sudo targetcli
    ```
    Внутри `targetcli` выполни команды из п. 4.5. Ожидаемо: `/> ls` показывает дерево с `backstores/fileio/disk01`, `iscsi/iqn.2026-01.lab.vektor:storage01/tpg1/luns/lun0`, `portals` на 10.10.10.30:3260, `acls` с initiator01.

4. **UBU01.** Открой порт в файрволе (если ufw активен):
    ```bash
    sudo ufw status
    sudo ufw allow 3260/tcp
    sudo ss -tlnp | grep 3260
    ```
    Ожидаемо: `LISTEN 0 256 10.10.10.30:3260`. Если ufw неактивен — пропусти `allow`, но `ss` всё равно должен показать LISTEN.

5. **FS01, PowerShell от `adm.student`.** Проверь доступность таргета:
    ```powershell
    Test-NetConnection -ComputerName 10.10.10.30 -Port 3260
    ```
    Ожидаемо: `TcpTestSucceeded : True`.

6. **FS01.** Подключи iSCSI-таргет:
    ```powershell
    Start-Service msiscsi
    New-IscsiTargetPortal -TargetPortalAddress 10.10.10.30
    Connect-IscsiTarget -NodeAddress "iqn.2026-01.lab.vektor:storage01" -IsPersistent $true
    Get-Disk | Where-Object BusType -eq 'iSCSI'
    ```
    Ожидаемо: новый диск, `BusType iSCSI`, ~2 ГБ, `PartitionStyle RAW`. Если ACL не совпал — `Connect-IscsiTarget` вернёт ошибку, проверь IQN initiator'а на FS01 (`iscsicpl.exe` → вкладка **Configuration** → **Initiator Name**).

7. **FS01.** Инициализируй диск и создай том:
    ```powershell
    $d = Get-Disk | Where-Object BusType -eq 'iSCSI'
    Initialize-Disk -Number $d.Number -PartitionStyle GPT
    New-Partition -DiskNumber $d.Number -UseMaximumSize -DriveLetter S
    Format-Volume -DriveLetter S -FileSystem NTFS -NewFileSystemLabel "ISCSI-DATA"
    Get-Volume -DriveLetter S
    ```
    Ожидаемо: том `S:` NTFS, ~2 ГБ, `SizeRemaining` чуть меньше 2 ГБ.

8. **FS01.** Создай тестовую папку и файл:
    ```powershell
    New-Item -ItemType Directory -Path S:\test
    "hello iscsi" | Out-File S:\test\readme.txt
    Get-ChildItem S:\test
    ```
    Ожидаемо: файл `readme.txt`.

9. **WIN11-CL01, под `ivanov`.** Проверь, что шары FS01 доступны (это не iSCSI, но проверяем, что FS01 жив):
    ```powershell
    Test-Path \\FS01\HR
    Get-Volume -CimSession FS01 | Format-Table DriveLetter, FileSystemLabel, Size, SizeRemaining
    ```
    Ожидаемо: `True`, и в списке томов FS01 виден `S:` с меткой `ISCSI-DATA`. `Get-Volume -CimSession` требует прав администратора на FS01 — у `ivanov` их нет, поэтому эту команду выполняй с FS01, а с WIN11-CL01 только `Test-Path`.

10. **FS01.** Посмотри состояние дисков и событий:
    ```powershell
    Get-PhysicalDisk | Format-Table FriendlyName, MediaType, Size, HealthStatus
    Get-WinEvent -LogName System -MaxEvents 100 |
      Where-Object { $_.ProviderName -match 'disk|iscsi' } |
      Select-Object TimeCreated, ProviderName, Id, Message | Format-Table -Wrap
    ```
    Ожидаемо: `HealthStatus Healthy`, в событиях — записи о подключении iSCSI-диска.

11. **UBU01.** Проверь, что таргет видит подключение:
    ```bash
    sudo targetcli
    ```
    Внутри: `/> iscsi/iqn.2026-01.lab.vektor:storage01/tpg1/acls/iqn.2026-01.lab.vektor:initiator01 ls`
    Ожидаемо: в `info` видно, что initiator подключён (сессия активна). [ПРОВЕРИТЬ точный вывод в твоей версии targetcli]

12. **Запись в журнал.** В `C:\Lab\vektor\stand-log.md` добавь блок:
    ```text
    ## L2 №48 — Системы хранения
    - UBU01: установлен targetcli-fb, создан файл-образ /srv/iscsi/disk01.img (2G),
      iSCSI-таргет iqn.2026-01.lab.vektor:storage01 на 10.10.10.30:3260,
      ACL для iqn.2026-01.lab.vektor:initiator01.
    - FS01: подключён iSCSI-диск, том S: (NTFS, ISCSI-DATA), папка S:\test.
    - Снапшот before-l2-048 на UBU01, FS01, DC01, WIN11-CL01.
    ```

### Проверка

- [ ] `sudo ss -tlnp | grep 3260` на UBU01 показывает LISTEN на 10.10.10.30.
- [ ] `Get-Disk | Where-Object BusType -eq 'iSCSI'` на FS01 возвращает диск ~2 ГБ.
- [ ] `Get-Volume -DriveLetter S` на FS01 — NTFS, метка `ISCSI-DATA`.
- [ ] `S:\test\readme.txt` существует.
- [ ] `Test-Path \\FS01\HR` с WIN11-CL01 — `True`.
- [ ] В `stand-log.md` есть запись об уроке.

### Сломай и почини

**Заявка:**

> **Пользователь:** Петрова (HR), ВМ WIN10-CL02
> **Что написала:** «Не могу сохранить файл в `\\FS01\HR` — "Недостаточно места на диске". Вчера работало.»
> **Срочность:** Высокая

**Как воспроизвести поломку (на FS01, от `adm.student`):**

```powershell
# Заполняем том S: почти полностью, чтобы имитировать «кончилось место»
$f = New-Object System.IO.FileStream("S:\fill.bin", [System.IO.FileMode]::Create)
$f.SetLength(1900MB)
$f.Close()
Get-Volume -DriveLetter S | Format-Table DriveLetter, Size, SizeRemaining
```

Ожидаемо: `SizeRemaining` на S: ~100 МБ. Но пользователь пишет про `\\FS01\HR` — это том, где лежит шара HR, а не S:. Поэтому поломку надо воспроизвести **на томе, где реально лежит `\\FS01\HR`**. Посмотри:

```powershell
Get-SmbShare -Name HR | Format-List Name, Path
```

Путь будет вида `D:\HR` или `C:\Shares\HR` — зависит от того, как ты настраивал шары в L1 №46. Заполни **именно этот том**:

```powershell
$path = (Get-SmbShare -Name HR).Path
$drive = (Split-Path $path -Qualifier)
$free = (Get-Volume -DriveLetter $drive.TrimEnd(':')).SizeRemaining
$f = New-Object System.IO.FileStream("$drive\fill.bin", [System.IO.FileMode]::Create)
$f.SetLength($free - 50MB)
$f.Close()
```

Теперь `\\FS01\HR` реально не принимает файлы.

**Диагностика (по шагам):**

1. С WIN11-CL01 под `ivanov`:
    ```powershell
    Get-Volume -CimSession FS01 -ErrorAction SilentlyContinue
    ```
    Если прав нет — с FS01:
    ```powershell
    Get-Volume | Format-Table DriveLetter, FileSystemLabel, Size, SizeRemaining
    ```
    Смотрим, на каком томе `SizeRemaining` близко к нулю.

2. На FS01 проверяем, что занимает место:
    ```powershell
    $p = (Get-SmbShare -Name HR).Path
    Get-ChildItem $p -Recurse -ErrorAction SilentlyContinue |
      Sort-Object Length -Descending | Select-Object -First 10 FullName, Length
    ```
    Ожидаемо: сверху `fill.bin` на ~X ГБ.

3. Проверяем, не RAID ли деградировал (на стенде диски виртуальные, но привычку вырабатываем):
    ```powershell
    Get-PhysicalDisk | Format-Table FriendlyName, HealthStatus, OperationalStatus
    ```
    Ожидаемо: `Healthy`.

4. Проверяем события NTFS:
    ```powershell
    Get-WinEvent -LogName System -MaxEvents 200 |
      Where-Object { $_.ProviderName -eq 'Ntfs' -and $_.Id -eq 55 } |
      Select-Object TimeCreated, Message
    ```
    Id 55 — «The file system structure on the disk is corrupt» — если есть, проблема глубже, чем место.

**Решение:**

```powershell
Remove-Item "D:\fill.bin"   # подставь реальный путь из Get-SmbShare
Get-Volume -DriveLetter D | Format-Table DriveLetter, Size, SizeRemaining
```

Ожидаемо: место вернулось. Если бы `fill.bin` был легитимным файлом пользователя — не удалять, а перенести в архив или расширить том (в нашем случае — расширить виртуальный диск в VMware и `Resize-Partition`).

**Ответ пользователю:**

> Мария, добрый день. Причина — том, на котором лежит папка HR, был заполнен почти полностью (свободно оставалось ~50 МБ). Освободил место, сейчас свободно X ГБ. Файл сохраняется. Если такое повторится — напишите, посмотрим, что разрастается, и увеличим том.

**Закрытие заявки:** категория «Файловый сервер → Место на диске», решение — «Освобождено место на томе шары HR», привязка к CI `FS01`.

### Что изменилось на стенде

- **UBU01:** установлен `targetcli-fb`, создан `/srv/iscsi/disk01.img` (2 ГБ), настроен iSCSI-таргет `iqn.2026-01.lab.vektor:storage01` на 10.10.10.30:3260, ACL для `iqn.2026-01.lab.vektor:initiator01`, открыт порт 3260/tcp в ufw (если был активен).
- **FS01:** подключён iSCSI-диск, инициализирован GPT, создан том `S:` (NTFS, `ISCSI-DATA`), папка `S:\test\readme.txt`. В ходе «сломай и почини» временно создавался и удалён файл `fill.bin` на томе шары HR.
- **DC01, WIN11-CL01:** без изменений (снапшоты для отката).
- Новых ВМ нет.

### Откат

На хосте:

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\FS01\FS01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\FS01\FS01.vmx" before-l2-048
vmrun -T ws start "C:\Lab\vektor\VMs\FS01\FS01.vmx"

vmrun -T ws stop "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-048
vmrun -T ws start "C:\Lab\vektor\VMs\UBU01\UBU01.vmx"
```

Аналогично для DC01 и WIN11-CL01 (для WIN11-CL01 — с `-vp "Lab#2026-vektor"`). После отката проверь `stand-log.md` — запись об уроке оставь, она отражает факт выполнения.

## 6. Ошибки новичков и безопасность

1. **«RAID — это бэкап».** → При шифровальщике или `rm -rf` RAID 5 не спасёт: parity защищает от отказа диска, а не от логических ошибок. → RAID + отдельный бэкап (L2 №49).
2. **Подключение iSCSI без ACL.** → Любой в сети может подключиться к LUN и увидеть/испортить данные. → Всегда ACL по IQN + CHAP, отдельный VLAN под iSCSI.
3. **Один iSCSI-порт на всех.** → Потеря пакетов, таймауты, «диск отвалился». → Отдельный NIC/VLAN, jumbo frames согласованно на всём пути.
4. **Инициализация «чужого» диска.** → `Initialize-Disk` на диске, который уже используется другой системой, уничтожает данные. → Всегда `Get-Disk` → проверить `BusType`, `SerialNumber`, `Location`, и только потом инициализировать.
5. **Расчёт ёмкости «на глаз».** → Обещал 6 ТБ, а RAID 5 из 4×2 ТБ даёт 6 ТБ минус NTFS минус снапшоты — в итоге 5,2 ТБ. → Считать заранее, оставлять 10–15% запаса.
6. **`chmod 777` на NFS-шаре.** → Любой может писать/удалять. → Права по группам, root_squash, `no_subtree_check` осознанно.
7. **Игнорирование `HealthStatus`.** → Диск в `Warning` неделями, потом отказ и потеря данных. → Мониторинг дисков (L2 №88–89), алерты на `Warning`/`Unhealthy`.

### Безопасность

В боевой среде **нельзя**: отключать ACL на iSCSI-таргете «чтобы быстрее подключилось», выставлять NFS-шару в интернет, использовать один пароль CHAP на все initiator'ы, давать пользователям права на изменение ACL шары. Всё это — типовые векторы атак на СХД. На стенде мы делаем упрощения (один ACL, без CHAP) — в проде так нельзя.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем SAN отличается от NAS?**
Ответ: NAS отдаёт файлы по SMB/NFS, клиент видит папки. SAN отдаёт блоки (LUN) по iSCSI/FC, клиент видит «сырой» диск и сам форматирует. NAS проще и дешевле, SAN быстрее и гибче, но требует отдельной сети и навыков. На стенде я поднимал iSCSI-таргет на UBU01 и подключал его к FS01 как диск — это как раз SAN-подход.
*Что хочет услышать:* чёткое «файлы vs блоки» и понимание, что SAN — это сеть, а не устройство.
*Красный флаг:* «SAN — это такой большой NAS».

**Вопрос 2. RAID 5 vs RAID 6 vs RAID 10 — что выберете для файлового сервера и для БД?**
Ответ: для файлового сервера — RAID 5 или 6 (ёмкость важнее скорости записи), для БД — RAID 10 (скорость записи и предсказуемость важнее ёмкости). RAID 6 берут на больших массивах, где восстановление долгое и риск второго отказа высок. RAID 0 — только для временных данных, не для продакшена.
*Что хочет услышать:* понимание trade-off ёмкость/скорость/надёжность.
*Красный флаг:* «RAID 5 везде, он же оптимальный».

**Вопрос 3. Пользователь пишет «на сервере кончилось место». Ваши действия?**
Ответ: сначала уточняю, что именно не работает и на какой шаре. Потом смотрю `Get-Volume` на сервере — какой том заполнен. Дальше `Get-ChildItem -Recurse | Sort Length` — что занимает. Проверяю `Get-PhysicalDisk` — не деградировал ли массив. Проверяю события NTFS (Id 55). Если место реально кончилось — освобождаю или расширяю том (виртуальный диск в гипервизоре + `Resize-Partition`). Отвечаю пользователю с причиной и что сделал.
*Что хочет услышать:* методичность, а не «удалю что-нибудь».
*Красный флаг:* «Просто почищу temp».

**Вопрос 4. Что такое iSCSI и какие порты/компоненты у него есть?**
Ответ: iSCSI — SCSI поверх TCP, порт 3260. Компоненты: target (отдаёт LUN), initiator (подключается), IQN (имя), CHAP (аутентификация). На Linux таргет поднимают через LIO (`targetcli`) или `tgt`, на Windows initiator встроен (`iscsicpl.exe`). На стенде я поднимал таргет на UBU01 и подключал с FS01.
*Что хочет услышать:* порт, target/initiator, ACL/CHAP.
*Красный флаг:* «iSCSI — это файловая шара».

**Вопрос 5. RAID защищает от потери данных?**
Ответ: от отказа диска — да, от логических ошибок, шифровальщика, удаления — нет. RAID — про доступность, бэкап — про восстановление. Поэтому в проде всегда RAID + отдельный бэкап + проверка восстановления.
*Что хочет услышать:* чёткое «RAID ≠ бэкап».
*Красный флаг:* «Да, RAID — это и есть резервное копирование».

## 8. Источники (официальная документация)

- **Microsoft Learn** (`learn.microsoft.com`), раздел «Storage» → «Storage Spaces overview», «iSCSI Target Server overview», «Disk Management». Поиск: `Windows Server storage spaces iSCSI overview`.
- **Microsoft Learn**, «Get-Disk», «Get-Volume», «New-IscsiTargetPortal», «Connect-IscsiTarget» — справка по командлетам. Поиск: `Connect-IscsiTarget PowerShell`.
- **Ubuntu Server Guide** (`ubuntu.com/server/docs`), раздел «iSCSI Initiator» и «iSCSI Target». Поиск: `Ubuntu iSCSI target targetcli`.
- **targetcli-fb documentation** (`github.com/open-iscsi/targetcli-fb`), README и man-страница. Поиск: `targetcli backstores fileio create`.
- **kernel.org**, `Documentation/admin-guide/md.rst` — про mdadm и RAID на Linux. Поиск: `Linux mdadm RAID documentation`.
- **RFC 7143** — iSCSI Protocol (Consolidated). Поиск: `RFC 7143 iSCSI`.
- **NFS** — `nfs.sourceforge.net`, «NFS Version 4» [ПРОВЕРИТЬ актуальность домена]. Поиск: `NFSv4 protocol documentation`.
- **Fibre Channel** — `t11.org`, T11 FC standards [ПРОВЕРИТЬ доступность]. Поиск: `T11 Fibre Channel standards`.
