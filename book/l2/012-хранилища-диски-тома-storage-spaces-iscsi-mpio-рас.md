# Хранилища: диски, тома, Storage Spaces, iSCSI, MPIO, расширение разделов

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Открываю папку с отчётами — пишет "Недостаточно места на диске C:". Вчера работало. Срочно, сдаём отчётность.»
> **Срочность:** Высокая

На L1 ты бы просто сказал «почистите корзину». На L2 ты открываешь оснастку «Управление дисками», смотришь, что занято, чем занято, есть ли свободное место рядом с томом, можно ли расширить, и не окажется ли, что «свободное место» — это неразмеченная область в конце диска, а сам том — базовый, без возможности расширения влево. Хранилища — это та область, где L1 обычно пасует, а L2 обязан разобраться: где физический диск, где том, где файловая система, где кэш, где очередь.

После этой главы ты будешь уметь: читать раскладку дисков и томов на сервере, отличать базовый диск от динамического, понимать, что такое Storage Spaces и когда он уместен, поднимать iSCSI-таргет и подключать его как диск, настраивать MPIO для отказоустойчивости и безопасно расширять разделы — как на Windows, так и на Linux. Всё это — база, на которой потом строятся файловый сервер, гипервизоры и СХД.

## 2. Теория «под капотом»

### Слои хранения

```
+-------------------------------------------------------------+
|  Приложение / файл (C:\Reports\Q1.xlsx)                      |
+-------------------------------------------------------------+
|  Файловая система: NTFS / ReFS / ext4                       |
+-------------------------------------------------------------+
|  Том (Volume) — буква C:, D:, точка монтирования            |
+-------------------------------------------------------------+
|  Разметка: MBR (до 2 ТБ, 4 primary) / GPT (больше, надёжнее)|
+-------------------------------------------------------------+
|  Абстракция: базовый диск | динамический | Storage Spaces   |
+-------------------------------------------------------------+
|  Физический носитель: SATA/SAS/NVMe, RAID-контроллер, SAN   |
+-------------------------------------------------------------+
```

Каждый слой можно расширять, но не «вниз»: файловая система не может быть больше тома, том — больше диска, диск — больше физического носителя (если не используется thin provisioning или Storage Spaces).

### Ключевые понятия Windows

- **Базовый диск (Basic)** — обычный, до 4 разделов (MBR) или до 128 (GPT). Расширять том можно только если сразу за ним есть непрерывное неразмеченное место.
- **Динамический диск (Dynamic)** — устаревшая технология Microsoft (появилась в Windows 2000). Позволяет простые, составные, чередующиеся (RAID 0), зеркальные (RAID 1) и RAID-5 тома. В 2026 году для новых систем **не рекомендуется**: Storage Spaces и аппаратный RAID работают лучше, а динамические диски плохо переносятся между системами.
- **Storage Spaces** — программный RAID в Windows Server (и Windows 10/11 Pro). Собирает пул из физических дисков и создаёт виртуальные диски с устойчивостью (Mirror, Parity) и thin provisioning. В Windows Server 2022 есть Storage Spaces Direct (S2D) — но это уже про кластеры, тема L3.
- **iSCSI** — протокол передачи SCSI-команд по TCP/IP. Сервер (target) отдаёт LUN (Logical Unit Number) как блочное устройство, клиент (initiator) видит его как обычный диск. Порт по умолчанию — **3260/tcp**.
- **MPIO (Multipath I/O)** — компонент Windows Server, позволяющий видеть одно устройство по нескольким путям (через разные NIC или разные контроллеры) и балансировать нагрузку / переживать отказ одного пути. Без MPIO два пути к одному LUN выглядят как два разных диска — и это классическая авария.

### Linux-сторона (кратко)

- `lsblk`, `fdisk -l`, `parted -l` — раскладка.
- `df -h`, `df -i` — занятость по байтам и по inode.
- `lvextend` + `resize2fs` (ext4) или `xfs_growfs` (XFS) — расширение LVM-тома.
- `iscsiadm` — клиент iSCSI (пакет `open-iscsi`).

### Порты и протоколы

| Сервис | Порт | Протокол |
|--------|------|----------|
| iSCSI target | 3260 | TCP |
| SMB (файловый доступ) | 445 | TCP |
| NFS | 2049 | TCP/UDP |

## 3. Аналогия из жизни

Представь склад. **Физический диск** — это стеллаж. **Разметка (MBR/GPT)** — наклейки на полках: где какая секция. **Том** — конкретная секция с номером. **Файловая система** — картотека, которая помнит, что в ячейке 3-Б лежит коробка с отчётами. **Storage Spaces** — это когда ты ставишь несколько стеллажей рядом и говоришь кладовщику: «считай их одним большим стеллажом, а если один упадёт — данные не потеряй». **iSCSI** — это арендованный стеллаж в другом здании, к которому ты ходишь по коридору (сеть). **MPIO** — это когда в то здание ведут два коридора, и если один завалило — ты идёшь по второму, а кладовщик даже не замечает.

Аналогия ломается, когда речь заходит о производительности: у реального склада нет кэша записи, очередей ввода-вывода и задержек (latency), а у диска — есть, и именно они определяют, будет ли 1С «летать» или «думать».

## 4. Практика и команды

Все команды — на **DC01** (Windows Server 2022, 10.10.10.10) и **UBU01** (Ubuntu Server 24.04, 10.10.10.30), если не сказано иное. Напоминание: DC01 — контроллер домена `corp.vektor.lab`, UBU01 — Linux-практика.

### 4.1. Раскладка дисков и томов (PowerShell)

```powershell
Get-Disk | Format-Table Number, FriendlyName, PartitionStyle, OperationalStatus, Size -AutoSize
Get-Partition | Format-Table DiskNumber, PartitionNumber, DriveLetter, Type, Size -AutoSize
Get-Volume | Format-Table DriveLetter, FileSystemLabel, FileSystem, HealthStatus, SizeRemaining, Size -AutoSize
```

- `Get-Disk` — физические диски, которые видит ОС. `PartitionStyle` = `MBR` или `GPT`. `OperationalStatus` = `Online` / `Offline` / `Read-only`.
- `Get-Partition` — разделы. `Type` = `Basic`, `IFS` (том NTFS), `System`, `Reserved`.
- `Get-Volume` — тома с файловой системой. `SizeRemaining` — свободно.

Пример вывода (примерный):

```
Number FriendlyName      PartitionStyle OperationalStatus  Size
------ ------------      -------------- -----------------  ----
0      VMware Virtual…   GPT            Online             60 GB
1      VMware Virtual…   GPT            Online             40 GB
```

Смотреть: сколько дисков, какой стиль разметки, есть ли Offline (частая проблема после переноса диска с другого сервера — Windows ставит его Offline из-за подписи).

### 4.2. Свободное место и расширение тома

```powershell
Get-Volume -DriveLetter C | Select-Object DriveLetter, Size, SizeRemaining
Get-Partition -DriveLetter C | Select-Object DiskNumber, PartitionNumber, Offset, Size
Get-Disk -Number 0 | Select-Object LargestFreeExtent, AllocatedSize
```

- `LargestFreeExtent` — самый большой непрерывный кусок неразмеченного места на диске. Если он **сразу за** томом C — расширение пройдёт. Если между C и свободным местом есть другой раздел (например, Recovery) — не пройдёт без перемещения.

Расширение (только если есть непрерывное место):

```powershell
$size = (Get-PartitionSupportedSize -DriveLetter C).SizeMax
Resize-Partition -DriveLetter C -Size $size
```

- `Get-PartitionSupportedSize` — до какого размера можно растянуть том.
- `Resize-Partition` — растягивает. **Уменьшать** NTFS-том через `Resize-Partition` можно, но только если после тома есть свободное место и файловая система не фрагментирована в конце — на практике часто проще через сторонние утилиты, но это уже вне штатных средств.

GUI-путь: `diskmgmt.msc` → правой кнопкой по тому → «Расширить том» (Extend Volume). Кнопка серая, если места справа нет.

### 4.3. Storage Spaces — посмотреть пулы и виртуальные диски

```powershell
Get-StoragePool | Format-Table FriendlyName, OperationalStatus, HealthStatus, Size, AllocatedSize -AutoSize
Get-VirtualDisk | Format-Table FriendlyName, ResiliencySettingName, OperationalStatus, Size -AutoSize
Get-PhysicalDisk | Format-Table FriendlyName, MediaType, HealthStatus, Size -AutoSize
```

- `ResiliencySettingName` = `Simple` (RAID 0), `Mirror` (RAID 1/10), `Parity` (RAID 5/6).
- `HealthStatus` = `Healthy` / `Warning` / `Unhealthy`. Warning — диск деградирует, надо менять.

Создание пула (теория, на стенде не делаем — нет свободных дисков):

```powershell
New-StoragePool -FriendlyName "Pool-Lab" -StorageSubsystemFriendlyName "Windows Storage*" -PhysicalDisks (Get-PhysicalDisk -CanPool $true)
New-VirtualDisk -StoragePoolFriendlyName "Pool-Lab" -FriendlyName "VD-Lab" -ResiliencySettingName Mirror -Size 20GB
```

### 4.4. iSCSI — target на DC01, initiator на WIN11-CL01

На DC01 включить роль:

```powershell
Install-WindowsFeature -Name FS-iSCSITarget-Server -IncludeManagementTools
```

Создать виртуальный диск и target:

```powershell
New-IscsiVirtualDisk -Path "C:\iSCSI\lab-lun1.vhdx" -Size 5GB
New-IscsiServerTarget -TargetName "target-dc01" -InitiatorIds "IPAddress:10.10.10.51"
Add-IscsiVirtualDiskTargetMapping -TargetName "target-dc01" -Path "C:\iSCSI\lab-lun1.vhdx"
```

- `-InitiatorIds "IPAddress:10.10.10.51"` — разрешаем только WIN11-CL01 (по IP). В рабочей среде — по IQN.
- `Add-IscsiVirtualDiskTargetMapping` — «выдать» LUN этому target.

На WIN11-CL01 (в PowerShell от админа):

```powershell
Start-Service msiscsi
Set-Service msiscsi -StartupType Automatic
New-IscsiTargetPortal -TargetPortalAddress 10.10.10.10
Connect-IscsiTarget -NodeAddress (Get-IscsiTarget).NodeAddress -IsPersistent $true
Get-Disk | Where-Object BusType -eq 'iSCSI'
```

- `msiscsi` — служба Microsoft iSCSI Initiator.
- `-IsPersistent $true` — переподключаться после перезагрузки.
- Новый диск появится в `Get-Disk` с `BusType = iSCSI`, но **Offline** — его надо перевести в Online и инициализировать.

### 4.5. MPIO — включить и проверить

```powershell
Install-WindowsFeature -Name Multipath-IO -IncludeManagementTools
Enable-MSDSMAutomaticClaim -BusType iSCSI
Get-MSDSMGlobalDefaultLoadBalancePolicy
mpclaim -s -d
```

- `Enable-MSDSMAutomaticClaim` — автоматически «забирать» iSCSI-диски под MPIO.
- `mpclaim -s -d` — список дисков под MPIO и число путей. Если путей 1 — отказоустойчивости нет.

### 4.6. Linux: раскладка и расширение

На UBU01:

```bash
lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINT
df -hT
sudo parted -l
```

- `lsblk` — дерево блочных устройств.
- `df -hT` — занятость с типом ФС.
- `parted -l` — точная разметка, включая свободное место.

Если том на LVM:

```bash
sudo pvs
sudo vgs
sudo lvs
sudo lvextend -l +100%FREE /dev/ubuntu-vg/ubuntu-lv
sudo resize2fs /dev/ubuntu-vg/ubuntu-lv
```

- `lvextend -l +100%FREE` — отдать всё свободное место в VG тому.
- `resize2fs` — растянуть ext4. Для XFS — `xfs_growfs /mountpoint`.

### 4.7. Linux: iSCSI-клиент (теория, ставим пакет)

```bash
sudo apt update
sudo apt install -y open-iscsi
sudo iscsiadm -m discovery -t sendtargets -p 10.10.10.10
sudo iscsiadm -m node --login
```

- `-m discovery` — найти target по порталу.
- `-m node --login` — подключиться. LUN появится в `lsblk` как `sdb` или `sdc`.

### 4.8. Диагностика занятости (кто съел место)

```powershell
Get-ChildItem C:\ -Directory -Force -ErrorAction SilentlyContinue |
  ForEach-Object {
    $s = (Get-ChildItem $_.FullName -Recurse -Force -ErrorAction SilentlyContinue |
          Measure-Object Length -Sum).Sum
    [pscustomobject]@{ Path = $_.FullName; GB = [math]::Round($s/1GB,2) }
  } | Sort-Object GB -Descending | Select-Object -First 10
```

Смотреть: топ-10 папок по размеру. Часто виновники — `C:\Windows\Temp`, `C:\Windows\Logs`, `C:\Windows\SoftwareDistribution\Download`, профили пользователей, дампы.

### 4.9. Проверка здоровья диска

```powershell
Get-PhysicalDisk | Select-Object FriendlyName, MediaType, HealthStatus, OperationalStatus
Get-StorageReliabilityCounter -PhysicalDisk (Get-PhysicalDisk) |
  Select-Object DeviceId, Wear, ReadErrorsTotal, WriteErrorsTotal, Temperature
```

- `Wear` — износ SSD (0–100, чем больше, тем хуже).
- `ReadErrorsTotal` / `WriteErrorsTotal` — ошибки чтения/записи. Растут — диск под замену.

### 4.10. События хранилища

```powershell
Get-WinEvent -LogName System -MaxEvents 200 |
  Where-Object { $_.ProviderName -match 'disk|stor|Ntfs|volsnap' } |
  Select-Object TimeCreated, ProviderName, Id, LevelDisplayName, Message -First 20
```

Смотреть: Event ID 7 (bad block), 51 (ошибка записи), 55 (NTFS corruption), 98 (том не смонтирован). Это те события, которые L1 обычно не читает, а L2 обязан.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 готов целиком по хронологии.
- **DC01** (10.10.10.10, Windows Server 2022, контроллер домена `corp.vektor.lab`). Роль iSCSI Target **не установлена** — ставим в этой лабораторной.
- **WIN11-CL01** (DHCP, Windows 11, в домене, учётка `ivanov` или `adm.student`). Служба `msiscsi` остановлена.
- **UBU01** (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student`).
- На DC01 есть свободное место на C: (не менее 10 ГБ) — под VHDX для iSCSI.
- Пароль стенда: `Lab#2026-vektor`.

### Снапшот

В VMware Workstation на хосте (PowerShell от админа):

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-012
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-012
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-012
```

[ПРОВЕРИТЬ] синтаксис `vmrun -vp` в твоей версии VMware Workstation; для зашифрованной WIN11-CL01 пароль обязателен.

### Шаги

1. **DC01, PowerShell от админа.** Посмотреть текущую раскладку.

    ```powershell
    Get-Disk | Format-Table Number, FriendlyName, PartitionStyle, OperationalStatus, Size -AutoSize
    Get-Volume | Format-Table DriveLetter, FileSystemLabel, FileSystem, SizeRemaining, Size -AutoSize
    ```

    Ожидаемо: один-два диска, C: с NTFS, есть свободное место. Записать в `stand-log.md` размер C: и свободное место.

2. **DC01.** Проверить, можно ли расширить C: (не расширяем — просто смотрим).

    ```powershell
    Get-Partition -DriveLetter C | Select-Object DiskNumber, PartitionNumber, Offset, Size
    Get-Disk -Number 0 | Select-Object LargestFreeExtent, AllocatedSize
    ```

    Ожидаемо: `LargestFreeExtent` либо 0 (нет места), либо небольшой. Если 0 — расширение невозможно без переразметки. Записать значение.

3. **DC01.** Установить роль iSCSI Target.

    ```powershell
    Install-WindowsFeature -Name FS-iSCSITarget-Server -IncludeManagementTools
    ```

    Ожидаемо: `Success: True`, `Restart Needed: No`. Появится оснастка «iSCSI Target Server» и модуль `IscsiTarget`.

4. **DC01.** Создать папку и VHDX, target, маппинг.

    ```powershell
    New-Item -ItemType Directory -Path C:\iSCSI -Force
    New-IscsiVirtualDisk -Path "C:\iSCSI\lab-lun1.vhdx" -Size 5GB
    New-IscsiServerTarget -TargetName "target-dc01" -InitiatorIds "IPAddress:10.10.10.51"
    Add-IscsiVirtualDiskTargetMapping -TargetName "target-dc01" -Path "C:\iSCSI\lab-lun1.vhdx"
    Get-IscsiServerTarget | Format-List TargetName, Status, InitiatorIds
    ```

    Ожидаемо: target `target-dc01` в статусе `Idle` (или `Active` после подключения), LUN привязан.

5. **WIN11-CL01, PowerShell от админа.** Включить службу и подключиться.

    ```powershell
    Start-Service msiscsi
    Set-Service msiscsi -StartupType Automatic
    New-IscsiTargetPortal -TargetPortalAddress 10.10.10.10
    Connect-IscsiTarget -NodeAddress (Get-IscsiTarget).NodeAddress -IsPersistent $true
    Get-Disk | Where-Object BusType -eq 'iSCSI' | Format-Table Number, FriendlyName, OperationalStatus, Size -AutoSize
    ```

    Ожидаемо: новый диск, `OperationalStatus = Offline`, `Size ≈ 5 GB`. Если Offline — перевести в Online:

    ```powershell
    Get-Disk | Where-Object BusType -eq 'iSCSI' | Set-Disk -IsOffline $false
    Get-Disk | Where-Object BusType -eq 'iSCSI' | Set-Disk -IsReadOnly $false
    ```

6. **WIN11-CL01.** Инициализировать диск, создать том, записать тестовый файл.

    ```powershell
    $d = Get-Disk | Where-Object BusType -eq 'iSCSI'
    Initialize-Disk -Number $d.Number -PartitionStyle GPT
    New-Partition -DiskNumber $d.Number -UseMaximumSize -DriveLetter E
    Format-Volume -DriveLetter E -FileSystem NTFS -NewFileSystemLabel "iSCSI-Lab" -Confirm:$false
    "test" | Out-File E:\test.txt
    Get-Volume -DriveLetter E
    ```

    Ожидаемо: том E: NTFS, файл `test.txt` создан.

7. **DC01.** Проверить, что target видит подключение.

    ```powershell
    Get-IscsiServerTarget | Format-List TargetName, Status, Sessions
    Get-IscsiSession | Format-Table TargetName, InitiatorAddress, NumberOfConnections -AutoSize
    ```

    Ожидаемо: одна сессия с `InitiatorAddress = 10.10.10.51`, `NumberOfConnections = 1`.

8. **WIN11-CL01.** Включить MPIO и проверить пути.

    ```powershell
    Install-WindowsFeature -Name Multipath-IO -IncludeManagementTools
    Enable-MSDSMAutomaticClaim -BusType iSCSI
    mpclaim -s -d
    ```

    Ожидаемо: диск под MPIO, **1 путь** (у нас один NIC на клиенте). Второй путь появится только при втором NIC — это теория, в лабораторной не воспроизводим. Записать в журнал: «MPIO включён, путей 1, отказоустойчивости нет».

9. **WIN11-CL01.** Отключить iSCSI и убедиться, что диск пропал.

    ```powershell
    Disconnect-IscsiTarget -NodeAddress (Get-IscsiTarget).NodeAddress -Confirm:$false
    Get-Disk | Where-Object BusType -eq 'iSCSI'
    ```

    Ожидаемо: пусто. Затем подключить обратно (`Connect-IscsiTarget ... -IsPersistent $true`) — диск вернётся, файл `test.txt` на месте. Это проверка персистентности.

10. **UBU01.** Посмотреть раскладку и расширить LVM-том (если есть свободное место в VG).

    ```bash
    lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINT
    sudo pvs
    sudo vgs
    sudo lvs
    sudo df -hT
    ```

    Ожидаемо: LVM-тома `ubuntu-lv` (или аналогичные), VG `ubuntu-vg`. Если `VFree` в `vgs` > 0 — расширить:

    ```bash
    sudo lvextend -l +100%FREE /dev/ubuntu-vg/ubuntu-lv
    sudo resize2fs /dev/ubuntu-vg/ubuntu-lv
    df -hT /
    ```

    Ожидаемо: размер `/` вырос. Если `VFree = 0` — записать в журнал «расширять нечего, VG заполнен».

11. **UBU01.** Установить `open-iscsi` и проверить discovery (подключение не делаем — target разрешён только для 10.10.10.51).

    ```bash
    sudo apt update
    sudo apt install -y open-iscsi
    sudo iscsiadm -m discovery -t sendtargets -p 10.10.10.10
    ```

    Ожидаемо: `10.10.10.10:3260,1 iqn.1991-05.com.microsoft:dc01-target-dc01-target` (примерно; IQN генерируется автоматически). Если пусто — target не отвечает или брандмауэр DC01 блокирует 3260.

12. **Записать в `C:\Lab\vektor\stand-log.md`** изменения: роль iSCSI Target на DC01, target `target-dc01`, LUN `lab-lun1.vhdx` 5 ГБ, том E: на WIN11-CL01, MPIO включён, `open-iscsi` на UBU01.

### Проверка

- [ ] На DC01 установлена роль `FS-iSCSITarget-Server`.
- [ ] Target `target-dc01` существует, LUN привязан.
- [ ] На WIN11-CL01 служба `msiscsi` в автозапуске, target подключён персистентно.
- [ ] На WIN11-CL01 есть том E: NTFS с файлом `test.txt`.
- [ ] MPIO включён, `mpclaim -s -d` показывает диск.
- [ ] На UBU01 `open-iscsi` установлен, discovery возвращает target.
- [ ] В `stand-log.md` записаны все изменения.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «После перезагрузки пропал диск E: с тестовыми файлами. В "Управлении дисками" вижу какой-то диск, но он "Не в сети" (Offline). Срочно, там мои отчёты.»
> **Срочность:** Высокая

**Как воспроизвести поломку (на WIN11-CL01, PowerShell от админа):**

```powershell
Get-Disk | Where-Object BusType -eq 'iSCSI' | Set-Disk -IsOffline $true
```

Или (более реалистично) — отключить target и перезагрузить клиент, не включив `-IsPersistent`:

```powershell
Disconnect-IscsiTarget -NodeAddress (Get-IscsiTarget).NodeAddress -Confirm:$false
Restart-Computer
```

После перезагрузки диск либо отсутствует, либо Offline.

**Диагностика (по шагам):**

1. Проверить службу и сессию:

    ```powershell
    Get-Service msiscsi
    Get-IscsiSession
    ```

    Если `msiscsi` остановлена — запустить. Если сессии нет — target отключён.

2. Проверить, виден ли target:

    ```powershell
    Get-IscsiTarget
    ```

    Если пусто — портал недоступен. Проверить связь: `Test-NetConnection 10.10.10.10 -Port 3260`.

3. Проверить диск:

    ```powershell
    Get-Disk | Where-Object BusType -eq 'iSCSI' | Format-Table Number, OperationalStatus, IsOffline, IsReadOnly
    ```

    Если `IsOffline = True` — перевести в Online:

    ```powershell
    Get-Disk | Where-Object BusType -eq 'iSCSI' | Set-Disk -IsOffline $false
    ```

4. Если диск Online, но тома нет — проверить `Get-Partition -DiskNumber <N>` и `Get-Volume`. Если том есть, но без буквы — назначить:

    ```powershell
    Get-Partition -DiskNumber <N> | Where-Object Type -eq 'Basic' | Set-Partition -NewDriveLetter E
    ```

5. Проверить на DC01, что target активен и сессия есть:

    ```powershell
    Get-IscsiServerTarget | Format-List TargetName, Status
    Get-IscsiSession | Format-Table TargetName, InitiatorAddress
    ```

**Решение:** включить `msiscsi` в автозапуск, переподключить target с `-IsPersistent $true`, перевести диск в Online, назначить букву E:. Файл `test.txt` на месте — данные не потеряны, потому что LUN живёт на DC01.

**Ответ пользователю:** «Диск E: восстановлен, файлы на месте. Причина — после перезагрузки клиент не переподключил iSCSI-сессию автоматически. Настроил персистентное подключение, повтора не будет.»

**Закрытие заявки:** категория «Хранилища → iSCSI», решение в базу знаний: «Проверка персистентности iSCSI на WIN11-CL01».

### Что изменилось на стенде

- **DC01:** установлена роль `FS-iSCSITarget-Server`; создана папка `C:\iSCSI`; VHDX `lab-lun1.vhdx` 5 ГБ; target `target-dc01` с маппингом LUN.
- **WIN11-CL01:** служба `msiscsi` в автозапуске; target подключён персистентно; том E: NTFS `iSCSI-Lab` 5 ГБ с файлом `test.txt`; установлена роль `Multipath-IO`, MPIO включён для iSCSI.
- **UBU01:** установлен пакет `open-iscsi`; при наличии свободного места в VG — расширен LVM-том `/`.
- **`stand-log.md`:** запись о лабораторной.

### Откат

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" hard
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-012
vmrun -T ws stop "C:\Lab\vektor\VMs\DC01\DC01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-012
vmrun -T ws stop "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-012
```

[ПРОВЕРИТЬ] синтаксис `revertToSnapshot` и `-vp` в твоей версии VMware Workstation.

## 6. Ошибки новичков и безопасность

1. **Расширять том, не проверив `LargestFreeExtent`.** Кнопка «Расширить том» серая, новичок лезет в сторонние утилиты и рвёт раздел. → Сначала `Get-PartitionSupportedSize`, потом решение.
2. **Путать базовый и динамический диск.** Динамический диск с RAID-5 на Windows Server 2022 — это медленно и плохо переносится. → Для новых систем — Storage Spaces или аппаратный RAID.
3. **Подключать iSCSI без `-IsPersistent`.** После перезагрузки диск пропадает, пользователь в панике. → Всегда `-IsPersistent $true` и проверка `Get-IscsiSession` после ребута.
4. **Игнорировать MPIO.** Два пути к одному LUN без MPIO = два разных диска, риск записи «не туда» и потери данных. → Включать MPIO до подключения LUN.
5. **Расширять NTFS-том без бэкапа.** `Resize-Partition` обычно безопасен, но при сбое питания посреди операции том можно потерять. → Снапшот ВМ или бэкап перед расширением.
6. **Чистить `C:\Windows\WinSxS` вручную.** Ломает обновления. → Только `DISM /Online /Cleanup-Image /StartComponentCleanup`.
7. **Ставить iSCSI Target на контроллер домена в бою.** На стенде — можно, в продакшене — плохая практика: роль хранилища на DC повышает поверхность атаки и усложняет восстановление. → Отдельный сервер.
8. **Открывать 3260/tcp в интернет.** iSCSI не шифруется по умолчанию, аутентификация по CHAP слабая. → Только внутренняя сеть, VLAN, IPsec при необходимости.

### Безопасность

- В лабораторной мы разрешили iSCSI только с IP `10.10.10.51` — это минимум. В бою — по IQN инициатора и CHAP.
- Пароль стенда `Lab#2026-vektor` — учебный. В рабочей среде пароли хранятся в менеджере секретов, а не в заметках.
- Storage Spaces и динамические диски не шифруют данные. Для данных на ноутбуках и съёмных носителях — BitLocker; для серверных томов — шифрование на уровне СХД или BitLocker с TPM.
- Не отключай брандмауэр «чтобы iSCSI заработал». Открывай конкретное правило: `New-NetFirewallRule -DisplayName "iSCSI Target" -Direction Inbound -Protocol TCP -LocalPort 3260 -Action Allow`.

## 7. Вопросы на собеседовании

**Вопрос 1. «Чем базовый диск отличается от динамического и что вы используете в продакшене?»**

Ответ: базовый — обычная разметка MBR/GPT, до 4 (MBR) или 128 (GPT) разделов, расширяется только при непрерывном свободном месте справа. Динамический — устаревшая технология Microsoft с программными RAID-томами (simple, spanned, striped, mirrored, RAID-5). В продакшене на Windows Server 2022 я использую базовые диски + аппаратный RAID или Storage Spaces; динамические — только для совместимости со старыми системами.

*Что хочет услышать интервьюер:* понимание, что динамические диски — legacy, и что выбор зависит от задачи.

*Красный флаг:* «динамические лучше, потому что RAID без контроллера».

**Вопрос 2. «Пользователь жалуется, что диск C: заполнен. Ваши действия?»**

Ответ: сначала `Get-Volume` — реальный размер и свободное место. Потом топ-папок по размеру (`Get-ChildItem -Recurse | Measure-Object`), проверка `C:\Windows\Temp`, `C:\Windows\Logs`, `C:\Windows\SoftwareDistribution\Download`, профилей, дампов, теневых копий (`vssadmin list shadowstorage`). Если места мало и есть непрерывное свободное место справа — `Resize-Partition`. Если нет — чистка или перенос данных на другой том. Обязательно фиксирую причину в заявке, чтобы не повторилось.

*Что хочет услышать интервьюер:* системный подход, а не «почистите корзину».

*Красный флаг:* сразу лезть в реестр или удалять файлы без анализа.

**Вопрос 3. «Что такое MPIO и зачем он нужен?»**

Ответ: Multipath I/O — компонент Windows Server, который позволяет видеть одно блочное устройство (LUN) по нескольким путям через разные NIC или HBA и балансировать нагрузку, а при отказе одного пути — продолжать работу. Без MPIO два пути выглядят как два разных диска, и можно записать данные «не туда». Включается ролью `Multipath-IO`, затем `Enable-MSDSMAutomaticClaim -BusType iSCSI`; проверка — `mpclaim -s -d`.

*Что хочет услышать интервьюер:* понимание разницы между «два диска» и «один диск, два пути».

*Красный флаг:* «MPIO — это RAID».

**Вопрос 4. «Как расширить раздел на Linux?»**

Ответ: зависит от схемы. Если LVM: `lvextend -l +100%FREE /dev/vg/lv`, затем `resize2fs` для ext4 или `xfs_growfs` для XFS. Если обычный раздел: `growpart /dev/sda 1` (пакет `cloud-utils-growpart`), затем `resize2fs`. Перед операцией — `lsblk`, `df -hT`, `vgs`, `lvs`, бэкап или снапшот. На Ubuntu Server 24.04 по умолчанию LVM, поэтому чаще всего путь через `lvextend`.

*Что хочет услышать интервьюер:* знание, что ext4 и XFS расширяются по-разному, и что LVM — стандарт.

*Красный флаг:* «`fdisk` и всё».

**Вопрос 5. «Что такое iSCSI и какие порты он использует?»**

Ответ: iSCSI — протокол передачи SCSI-команд по TCP/IP. Сервер (target) отдаёт LUN как блочное устройство, клиент (initiator) видит его как обычный диск. Порт по умолчанию — 3260/tcp. На Windows target — роль `FS-iSCSITarget-Server`, initiator — служба `msiscsi`. Аутентификация — CHAP, шифрование — IPsec или на уровне сети.

*Что хочет услышать интервьюер:* понимание, что iSCSI — блочный, а не файловый (в отличие от SMB/NFS).

*Красный флаг:* «iSCSI — это сетевой диск».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com): раздел «Storage» → «Storage Spaces overview», «iSCSI Target Server overview», «Multipath I/O overview». Поиск: `Storage Spaces overview site:learn.microsoft.com`, `iSCSI Target Server Windows Server 2022`.
- **Microsoft Learn**: «Resize-Partition», «Get-PartitionSupportedSize», «Get-Disk», «New-IscsiServerTarget» — справка по командлетам. Поиск: `Resize-Partition cmdlet site:learn.microsoft.com`.
- **Ubuntu Documentation** (documentation.ubuntu.com): «Storage» → «LVM», «iSCSI initiator». Поиск: `Ubuntu LVM resize lvextend documentation`.
- **Red Hat documentation** (docs.redhat.com): «Managing storage devices» — раздел про LVM и XFS, применим и к Ubuntu. Поиск: `Red Hat LVM resize xfs_growfs`.
- **open-iscsi project** (github.com/open-iscsi): README и man-страницы `iscsiadm`. Поиск: `open-iscsi iscsiadm discovery sendtargets`.
- **VMware Documentation** (docs.vmware.com): «VMware Workstation User Manual» — раздел про снапшоты и `vmrun`. Поиск: `vmrun snapshot revertToSnapshot Workstation`.

[ПРОВЕРИТЬ] актуальность ссылок и названий разделов на момент чтения — структура сайтов Microsoft Learn и Ubuntu Documentation периодически меняется.
