# Корпоративный Wi-Fi: контроллеры, RADIUS, 802.1X, NPS, диагностика роуминга и покрытия

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, 09:14, срочность «высокая»:

> **Пользователь:** Петрова Мария (HR)
> **ВМ:** WIN10-CL02
> **Что написала:** «Утром в переговорной ноутбук не подключается к корпоративному Wi-Fi — просит логин/пароль, ввожу доменный — пишет «Windows не удалось подключиться к сети». В кабинете всё работало. Срочно, через 20 минут созвон с кандидатом.»

В «Векторе» Wi-Fi — это не «роутер в углу», а управляемая сеть: несколько точек доступа (AP, access point), контроллер, который ими рулит, и RADIUS-сервер, который проверяет, кому вообще можно подключаться. Когда что-то ломается, L1 обычно перезагружает точку и уходит. L2 должен найти корневую причину: истёк сертификат RADIUS, точка потеряла контроллер, клиент не переключился на соседнюю AP, VLAN не тот, или в NPS политика не пускает группу.

После этой главы ты будешь понимать, как устроен корпоративный Wi-Fi (контроллер + RADIUS + 802.1X + EAP), уметь читать логи NPS на DC01, диагностировать роуминг и покрытие, и знать, какие вопросы задают на собеседовании по этой теме. Лабораторную сделаем на том, что уже есть: DC01 (роль NPS), WIN10-CL02 как клиент, UBU01 как «эмулятор» RADIUS-клиента для проверки доступности. Реальные точки доступа и контроллер — теория, потому что в стенде их нет.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

### Три кита корпоративного Wi-Fi

1. **Точки доступа (AP)** — радио. Бывают «толстые» (автономные, каждая сама по себе) и «тонкие» (управляются контроллером). В корпоративной среде почти всегда тонкие + контроллер.
2. **Контроллер (WLC, Wireless LAN Controller)** — единая точка управления: конфиг SSID, VLAN-маппинг, roaming, обновления прошивок. Бывает физический (Cisco, Huawei, Aruba) и «облачный»/виртуальный.
3. **RADIUS-сервер** — сервер аутентификации. В Windows-мире это роль **NPS (Network Policy Server)** на Windows Server. Именно он решает: «пустить ivanov в SSID `VEKTOR-CORP` или нет».

### Протоколы и порты

| Что | Протокол | Порт |
|-----|----------|------|
| RADIUS-аутентификация | UDP | 1812 |
| RADIUS-accounting (учёт сессий) | UDP | 1813 |
| RADIUS (старый стандарт) | UDP | 1645/1646 |
| EAP over LAN (между клиентом и AP) | EAPoL (EtherType 0x888E) | — |
| RADIUS over TLS (RadSec) | TCP | 2083 |
| Управление AP (Cisco CAPWAP) | UDP | 5246/5247 |
| Управление AP (Aruba, Huawei — зависит от вендора) | обычно HTTPS/SSH | 443/22 |

### 802.1X и EAP — кто кого проверяет

**802.1X** — это фреймворк port-based access control. Пока клиент не аутентифицировался, порт (или Wi-Fi-сессия) в «закрытом» состоянии, пропускается только EAP-трафик.

Три роли:
- **Supplicant** — клиент (Windows, телефон).
- **Authenticator** — точка доступа или коммутатор.
- **Authentication Server** — RADIUS (NPS).

**EAP (Extensible Authentication Protocol)** — «конверт», внутри которого ездят методы аутентификации. В корпоративном Wi-Fi чаще всего:
- **PEAP-MSCHAPv2** — логин/пароль AD внутри TLS-туннеля. Просто, но требует доверия к сертификату сервера.
- **EAP-TLS** — клиентский сертификат + серверный. Строже, нужен PKI (у нас он есть после L2 №15).
- **EAP-TTLS** — реже.

### Схема

```text
   [WIN10-CL02]                [AP]                  [DC01: NPS]
   supplicant              authenticator          auth server
       |                        |                       |
       |--- EAPoL Start ------->|                       |
       |<-- EAP Request ID ------|                       |
       |--- Identity (ivanov) -->|                       |
       |                        |--- Access-Request --->|
       |                        |    (UDP 1812)         |
       |                        |                       |-- проверка в AD
       |                        |<-- Access-Challenge --|
       |<-- EAP-Request/PEAP ---|                       |
       |--- TLS handshake ------>|                       |
       |                        |--- Access-Request --->|
       |                        |<-- Access-Accept -----|
       |<-- EAP-Success ---------|                       |
       |   (порт открыт, VLAN)  |                       |
```

### Роуминг и покрытие

- **BSSID** — MAC конкретной точки/радио. **SSID** — имя сети. **ESSID** — логическая группа SSID.
- **Roaming** — клиент переключается с одной AP на другую, сохраняя сессию. **Fast roaming** (802.11r) и **OKC** (Opportunistic Key Caching) ускоряют это.
- **Покрытие** — уровень сигнала (RSSI, dBm). Норма: −50…−60 dBm «отлично», −70 dBm «на грани», ниже −75 dBm — отвалы.
- **Каналы** — 2.4 ГГц: 1, 6, 11 (непересекающиеся). 5 ГГц: больше каналов, меньше помех. **Co-channel interference** — соседние AP на одном канале мешают друг другу.

## 3. Аналогия из жизни

Представь проходную завода. **Точка доступа** — турникет на входе. **Контроллер** — начальник смены охраны, который говорит турникетам, кого пускать и в какой цех. **RADIUS/NPS** — отдел кадров, который по базе проверяет: «Иванов — сотрудник, пропуск действителен». Пока отдел кадров не подтвердил, турникет стоит закрытым (802.1X). **Роуминг** — это когда ты идёшь по цеху и переходишь от одного турникета к другому, но пропуск у тебя уже проверен, и тебя не заставляют заново предъявлять документы (fast roaming). **Покрытие** — это насколько далеко от турникета тебя ещё видно охране: в дальнем углу цеха тебя уже не слышат, и ты «отваливаешься».

Аналогия ломается в одном: в жизни охранник может окликнуть тебя и узнать в лицо, а Wi-Fi-клиент без аутентификации не получит даже IP — сеть для него физически «невидима» на уровне данных.

## 4. Практика и команды

### 4.1. Посмотреть, что видит клиент (Windows)

```powershell
netsh wlan show networks mode=bssid
```

Показывает все SSID и все BSSID с уровнем сигнала. Смотрим: видит ли клиент `VEKTOR-CORP`, сколько BSSID, какой сигнал. Вывод примерный:

```text
SSID 1 : VEKTOR-CORP
    Network type            : Infrastructure
    Authentication          : WPA2-Enterprise
    Encryption              : CCMP
    BSSID 1                 : 00:11:22:33:44:55
         Signal             : 78%
         Radio type         : 802.11ac
         Channel            : 44
```

### 4.2. Профиль и текущее подключение

```powershell
netsh wlan show profiles
netsh wlan show interfaces
```

`show interfaces` покажет SSID, BSSID, канал, скорость, уровень сигнала. Если `State: disconnected` — клиент не подключён.

### 4.3. Детали профиля (в т.ч. 802.1X)

```powershell
netsh wlan show profile name="VEKTOR-CORP" key=clear
```

Смотрим `Authentication: WPA2-Enterprise`, `EAP type: Microsoft: PEAP`, `Server validation`. Если сертификат сервера не указан — клиент может «доверять любому», это дыра.

### 4.4. Логи 802.1X на клиенте

```powershell
Get-WinEvent -LogName 'Microsoft-Windows-WLAN-AutoConfig/Operational' -MaxEvents 50 |
    Where-Object { $_.Id -in 8001,8002,8003,12011,12012,12013 }
```

Коды 8001/8002 — успех/неудача подключения, 12011/12012/12013 — детали 802.1X. Вывод примерный, смотри `Message` на предмет `EAP method`, `Reason`.

### 4.5. NPS на DC01 — журнал и политики

```powershell
Get-WinEvent -LogName 'Security' -MaxEvents 200 |
    Where-Object { $_.Id -in 6272,6273,6274,6278,6279 }
```

- **6272** — доступ разрешён.
- **6273** — доступ отклонён (тут причина: не та группа, истёк пароль, неверный сертификат).
- **6274** — запрос отброшен.
- **6278/6279** — accounting start/stop.

В `Message` ищи `Reason Code` и `Proxy Policy Name` / `Network Policy Name`.

### 4.6. Проверить, что NPS слушает

```powershell
Get-NetUDPEndpoint -LocalPort 1812,1813 | Format-Table LocalAddress,LocalPort,OwningProcess
Get-Service IAS
```

`IAS` — служба NPS. Если `Stopped` — никто не аутентифицирует.

### 4.7. RADIUS-клиенты (AP/контроллер) в NPS

```powershell
Get-NpsRadiusClient
```

Список доверенных RADIUS-клиентов (адреса AP/контроллера + shared secret). Если AP нет в списке — NPS молча дропнет запрос.

### 4.8. Проверка доступности RADIUS с Linux (UBU01)

```bash
sudo apt install -y freeradius-utils
echo "User-Name=ivanov" | radclient -x 10.10.10.10 auth 'Lab#2026-vektor'
```

`radclient` шлёт тестовый Access-Request. Если NPS отвечает `Access-Reject` — сеть есть, проблема в политике/учётке. Если таймаут — сеть/файрвол/служба.

### 4.9. Сетевой уровень — что видно на проводе

```bash
sudo tcpdump -i any -n udp port 1812 -c 20
```

На UBU01 (если трафик идёт через него) или на хосте через Wireshark (фильтр `radius`). Смотрим: идут ли Access-Request, есть ли ответ.

### 4.10. Покрытие и каналы (Windows)

```powershell
netsh wlan show networks mode=bssid | Select-String "SSID|BSSID|Signal|Channel"
```

Быстрый снимок: сколько AP видно, на каких каналах, какой сигнал. Для серьёзного сайт-сюрвея нужен софт (Ekahau, NetSpot — теория), но для «почему в переговорной плохо» хватает этого.

### 4.11. Сброс профиля (осторожно)

```powershell
netsh wlan delete profile name="VEKTOR-CORP"
```

Удаляет профиль. В боевой среде — только после согласования, иначе пользователь останется без Wi-Fi до повторного ввода.

### 4.12. GPO для Wi-Fi (теория, у нас GPO уже есть с L1 №45)

В `Computer Configuration → Policies → Windows Settings → Security Settings → Wireless Network (IEEE 802.11) Policies` можно раздать профиль централизованно. На стенде это теория — реальных AP нет.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- **DC01** (10.10.10.10): Windows Server 2022, домен `corp.vektor.lab` (L1 №42), DNS AD-интегрирован, GPO работают. Роль NPS **не установлена** — установим в лабораторной.
- **WIN10-CL02** (DHCP, домен, учётка `petrova`): клиент.
- **UBU01** (10.10.10.30): Ubuntu Server 24.04, SSH, `adm.student`.
- **WIN11-CL01** (DHCP, домен, `ivanov`): второй клиент для проверки.
- Реальных AP и контроллера нет — их роль играет «эмулятор» на UBU01 через `radclient`.

### Снапшот

На хосте, в VMware Workstation, для **DC01**, **WIN10-CL02**, **UBU01**:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-037
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WIN10-CL02\WIN10-CL02.vmx" before-l2-037
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-037
```

Для WIN11-CL01 (зашифрована из-за vTPM):

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-037
```

### Шаги

1. **DC01, PowerShell от админа.** Установить роль NPS:

    ```powershell
    Install-WindowsFeature NPAS -IncludeManagementTools
    ```

    Ожидаемо: `Success: True`, `Restart Needed: No`. Служба `IAS` запущена.

2. **DC01.** Проверить, что NPS слушает:

    ```powershell
    Get-Service IAS
    Get-NetUDPEndpoint -LocalPort 1812,1813
    ```

    Ожидаемо: `Running`, два UDP-эндпоинта.

3. **DC01.** Зарегистрировать NPS в AD (нужно для чтения групп пользователей):

    ```powershell
    netsh nps add registeredserver domain=corp.vektor.lab server=DC01.corp.vektor.lab
    ```

    Ожидаемо: `Команда успешно выполнена` (или англ. `Command completed successfully`). [ПРОВЕРИТЬ формулировку вывода в твоей локали]

4. **DC01.** Создать RADIUS-клиента — «эмулятор AP» на UBU01:

    ```powershell
    New-NpsRadiusClient -Name "UBU01-emul-AP" -Address 10.10.10.30 -SharedSecret "Lab#2026-vektor"
    Get-NpsRadiusClient
    ```

    Ожидаемо: запись `UBU01-emul-AP` с адресом `10.10.10.30`.

5. **DC01.** Создать политику сети (Network Policy), которая пускает группу `GG-HR`:

    ```powershell
    New-NpsNetworkPolicy -Name "WiFi-GG-HR" -ProcessingOrder 1 `
        -State Enabled -PolicyType "Group" `
        -GroupName "VEKTOR\GG-HR" `
        -AuthMethod "MS-CHAP v2" `
        -Condition @{ "NAS-Port-Type" = "Wireless - IEEE 802.11" }
    ```

    Ожидаемо: политика создана. [ПРОВЕРИТЬ точные имена параметров `New-NpsNetworkPolicy` в твоей версии — модуль NPS PowerShell в Windows Server 2022 может отличаться]

6. **DC01.** Проверить, что политика видна:

    ```powershell
    Get-NpsNetworkPolicy | Format-Table Name,ProcessingOrder,State
    ```

    Ожидаемо: `WiFi-GG-HR`, порядок 1, `Enabled`.

7. **UBU01, SSH под `adm.student`.** Поставить `freeradius-utils`:

    ```bash
    sudo apt update
    sudo apt install -y freeradius-utils
    ```

    Ожидаемо: `radclient` доступен (`which radclient`).

8. **UBU01.** Отправить тестовый Access-Request от имени `petrova` (она в `GG-HR`):

    ```bash
    echo "User-Name=petrova,User-Password=Lab#2026-vektor" | \
        radclient -x 10.10.10.10 auth 'Lab#2026-vektor'
    ```

    Ожидаемо: `Received Access-Accept` (если пароль `petrova` совпадает с доменным — на стенде он учебный, уточни в `stand-log.md`). Если `Access-Reject` — смотри шаг 9.

9. **DC01.** Посмотреть событие в Security-логе:

    ```powershell
    Get-WinEvent -LogName Security -MaxEvents 50 |
        Where-Object { $_.Id -in 6272,6273 } |
        Format-Table TimeCreated,Id,Message -Wrap
    ```

    Ожидаемо: событие 6272 (Accept) для `petrova` или 6273 (Reject) с `Reason Code`. Это и есть главный инструмент диагностики.

10. **UBU01.** Отправить запрос от `sidorov` (он в `GG-Sklad`, политика его не пускает):

    ```bash
    echo "User-Name=sidorov,User-Password=Lab#2026-vektor" | \
        radclient -x 10.10.10.10 auth 'Lab#2026-vektor'
    ```

    Ожидаемо: `Received Access-Reject`. На DC01 в 6273 — `Reason Code` вроде «пользователь не соответствует политике».

11. **WIN10-CL02.** Посмотреть WLAN-логи (реальных AP нет, но логи клиента полезны для понимания):

    ```powershell
    Get-WinEvent -LogName 'Microsoft-Windows-WLAN-AutoConfig/Operational' -MaxEvents 20 |
        Format-Table TimeCreated,Id,LevelDisplayName
    ```

    Ожидаемо: события есть, но подключений к `VEKTOR-CORP` нет — AP отсутствуют. Это нормально для стенда.

12. **DC01.** Включить аудит 802.1X-событий (если ещё не включён):

    ```powershell
    auditpol /set /subcategory:"Network Policy Server" /success:enable /failure:enable
    auditpol /get /subcategory:"Network Policy Server"
    ```

    Ожидаемо: `Success and Failure`.

13. **Записать в `C:\Lab\vektor\stand-log.md`** что сделано: роль NPS, RADIUS-клиент, политика, результаты `radclient`.

### Проверка

- [ ] На DC01 `Get-Service IAS` → `Running`.
- [ ] `Get-NetUDPEndpoint -LocalPort 1812,1813` показывает два эндпоинта.
- [ ] `Get-NpsRadiusClient` содержит `UBU01-emul-AP` с адресом `10.10.10.30`.
- [ ] `Get-NpsNetworkPolicy` содержит `WiFi-GG-HR`.
- [ ] `radclient` для `petrova` → `Access-Accept`.
- [ ] `radclient` для `sidorov` → `Access-Reject`.
- [ ] В Security-логе DC01 есть события 6272 и 6273.
- [ ] `stand-log.md` обновлён.

### Сломай и почини

**Заявка:**

> **Пользователь:** Петрова Мария (HR)
> **ВМ:** WIN10-CL02
> **Что написала:** «В переговорной ноутбук не подключается к корпоративному Wi-Fi, пишет «Windows не удалось подключиться к сети VEKTOR-CORP». В кабинете работало. Через 20 минут созвон.»
> **Срочность:** высокая

**Как воспроизвести поломку** (имитируем «AP не пускает»):

1. На DC01 удалить RADIUS-клиента:

    ```powershell
    Remove-NpsRadiusClient -Name "UBU01-emul-AP"
    ```

2. С UBU01 отправить запрос:

    ```bash
    echo "User-Name=petrova,User-Password=Lab#2026-vektor" | \
        radclient -x 10.10.10.10 auth 'Lab#2026-vektor'
    ```

    Ожидаемо: таймаут (`No reply from server`) — NPS молча дропает запросы с неизвестного RADIUS-клиента. Это ровно то, что видит AP, когда её забыли добавить в NPS.

**Диагностика:**

1. С UBU01 `ping 10.10.10.10` — сеть есть.
2. `Get-Service IAS` на DC01 — `Running`.
3. `Get-NetUDPEndpoint -LocalPort 1812` — слушает.
4. `Get-NpsRadiusClient` — **пусто**. Вот причина.
5. В Security-логе DC01 событий 6272/6273 **нет** — NPS дропает до записи (или пишет 6274 «отброшен», зависит от версии [ПРОВЕРИТЬ]).

**Решение:**

```powershell
New-NpsRadiusClient -Name "UBU01-emul-AP" -Address 10.10.10.30 -SharedSecret "Lab#2026-vektor"
```

Повторить `radclient` → `Access-Accept`.

**Ответ пользователю:** «Мария, проблема была на стороне сервера аутентификации — точка доступа не была зарегистрирована как доверенный клиент. Исправили, попробуйте подключиться заново. Если снова не пустит — пришлите скриншот ошибки.»

**Закрытие заявки:** категория «Сеть / Wi-Fi / Аутентификация», решение «добавлен RADIUS-клиент в NPS», root cause «при добавлении новой AP не зарегистрировали её в NPS».

### Что изменилось на стенде

- **DC01:** установлена роль **NPS (NPAS)**, служба `IAS` запущена, NPS зарегистрирован в AD, создан RADIUS-клиент `UBU01-emul-AP` (10.10.10.30), создана политика `WiFi-GG-HR`, включён аудит «Network Policy Server».
- **UBU01:** установлен пакет `freeradius-utils` (для `radclient`).
- **WIN10-CL02, WIN11-CL01:** без изменений.
- **stand-log.md:** запись о лабораторной.

### Откат

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\DC01\DC01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-037
vmrun -T ws start "C:\Lab\vektor\VMs\DC01\DC01.vmx"
```

Аналогично для UBU01 и WIN10-CL02 (для WIN11-CL01 — с `-vp "Lab#2026-vektor"`). После отката роль NPS и пакет `freeradius-utils` исчезнут.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** «Wi-Fi не работает — перезагружу точку». **К чему приводит:** проблема возвращается через час, корневая причина (истёк сертификат, NPS упал, VLAN) не найдена. **Как правильно:** сначала логи NPS (6272/6273), потом клиент, потом AP.

2. **Ошибка:** в NPS-политике `Condition` пустой — «пусть пускает всех». **К чему приводит:** в корпоративную сеть заходит любой, у кого есть доменная учётка, включая уволенных (если учётку не отключили). **Как правильно:** условие по группе (`GG-HR`, `GG-Buh`, `GG-IT`), deny для остальных.

3. **Ошибка:** shared secret RADIUS = `123456` или совпадает с паролем админа. **К чему приводит:** компрометация RADIUS, подмена AP. **Как правильно:** длинный случайный секрет, хранится в менеджере секретов (тема L2 №76).

4. **Ошибка:** PEAP без проверки сертификата сервера на клиенте. **К чему приводит:** злоумышленник ставит фейковую AP с тем же SSID и собирает хэши MSCHAPv2. **Как правильно:** в профиле указать конкретный сертификат NPS и `Server validation: Validate server certificate`.

5. **Ошибка:** все AP на одном канале 2.4 ГГц. **К чему приводит:** co-channel interference, «то работает, то нет». **Как правильно:** 1/6/11, 5 ГГц приоритетно, сайт-сюрвей.

6. **Ошибка:** клиент «залип» на дальней AP. **К чему приводит:** −80 dBm, отвалы. **Как правильно:** включить 802.11k/v/r (fast roaming), настроить минимальный RSSI на AP, проверить roaming-логи.

7. **Ошибка:** после смены пароля AD клиент не переподключился. **К чему приводит:** «Wi-Fi не работает» — на самом деле старый кэш. **Как правильно:** `netsh wlan delete profile`, повторный ввод, либо GPO-профиль.

### Безопасность

- **Нельзя** отключать проверку сертификата в PEAP «чтобы заработало» — это открывает дверь для evil twin AP.
- **Нельзя** хранить shared secret RADIUS в открытом виде в тикете или в `stand-log.md` — только в менеджере секретов.
- **Нельзя** давать гостям доступ в `VEKTOR-CORP` — отдельный SSID `VEKTOR-GUEST` с изоляцией и без 802.1X.
- **Нельзя** использовать WPA2-PSK в корпоративной сети — общий пароль утекает, и его не сменить без переподключения всех.
- В боевой среде логи NPS (6272/6273) — это ещё и аудит доступа; их нельзя чистить «для порядка».

## 7. Вопросы на собеседовании

**Вопрос 1. «Как устроена аутентификация в корпоративном Wi-Fi?»**

*Ответ:* «Три роли: supplicant (клиент), authenticator (AP или коммутатор), authentication server (RADIUS, в Windows — NPS). Клиент шлёт EAP-запрос, AP заворачивает его в RADIUS Access-Request на UDP 1812, NPS проверяет учётку в AD и возвращает Access-Accept или Access-Reject. Пока Accept не пришёл, порт закрыт (802.1X). Чаще всего PEAP-MSCHAPv2 или EAP-TLS.»

*Что хочет услышать интервьюер:* понимание трёх ролей, порта 1812, разницы PEAP и EAP-TLS.

*Красный флаг:* «Wi-Fi настраивается в роутере, там пароль».

**Вопрос 2. «Пользователь не подключается к Wi-Fi. Ваши действия?»**

*Ответ:* «Сначала уточняю: один пользователь или все. Если все — смотрю NPS (служба IAS, порт 1812), логи Security 6272/6273. Если один — смотрю клиентские WLAN-логи, профиль (`netsh wlan show profile`), не истёк ли пароль AD, не отключена ли учётка. Дальше — покрытие: `netsh wlan show networks mode=bssid`, уровень сигнала, канал. Если клиент в переговорной — возможно, роуминг или дальняя AP.»

*Что хочет услышать интервьюер:* системный подход, а не «перезагрузите точку».

*Красный флаг:* «Перезагружу точку и всё».

**Вопрос 3. «Что такое роуминг и как его диагностировать?»**

*Ответ:* «Переключение клиента между AP с сохранением сессии. Быстрый — 802.11r/OKC. Диагностика: смотрю BSSID до и после (`netsh wlan show interfaces`), уровень сигнала, WLAN-логи на клиенте, настройки минимального RSSI на AP. Если клиент «залип» на дальней AP — включаю 802.11k/v/r, проверяю, что контроллер корректно передаёт ключи.»

*Что хочет услышать интервьюер:* понимание BSSID/SSID, fast roaming, RSSI.

*Красный флаг:* «Роуминг — это когда Wi-Fi работает везде».

**Вопрос 4. «Зачем нужен контроллер, если есть точки доступа?»**

*Ответ:* «Единая конфигурация SSID, VLAN, политик, обновлений прошивок; централизованный роуминг; мониторинг всех AP; быстрое развёртывание новых точек. Без контроллера каждая AP настраивается отдельно — на 50+ точках это ад.»

*Что хочет услышать интервьюер:* понимание масштабируемости.

*Красный флаг:* «Контроллер не нужен, точки сами справятся».

**Вопрос 5. «Как защитить корпоративный Wi-Fi от evil twin?»**

*Ответ:* «В профиле клиента — обязательная проверка сертификата NPS (`Validate server certificate`), указание конкретного CA. EAP-TLS вместо PEAP, где возможно. Мониторинг эфира на предмет AP с тем же SSID, но другим BSSID/вендором. WIPS (Wireless IPS) — если есть бюджет. Плюс сегментация: гостевой SSID изолирован.»

*Что хочет услышать интервьюер:* понимание, что PEAP без проверки сертификата — дыра.

*Красный флаг:* «WPA2 надёжен, ничего не надо».

## 8. Источники (официальная документация)

- **Microsoft Learn** (learn.microsoft.com) — раздел «Network Policy Server»: статьи «Network Policy Server (NPS)», «Configure NPS for 802.1X wireless», «NPS best practices». Поиск: `NPS 802.1X wireless Microsoft Learn`.
- **Microsoft Learn** — «Windows PowerShell cmdlets for Network Policy Server» (модуль `NPS`). Поиск: `New-NpsNetworkPolicy PowerShell`.
- **Microsoft Learn** — «802.1X authenticated wired and wireless access deployment» (пошаговый гайд). Поиск: `802.1X deployment guide Microsoft`.
- **Cisco** (cisco.com) — «Wireless LAN Controller configuration guide», раздел «802.1X and RADIUS». Поиск: `Cisco WLC 802.1X RADIUS configuration`.
- **Aruba/HPE** (arubanetworks.com) — «802.1X authentication with ClearPass/Radius». Поиск: `Aruba 802.1X RADIUS configuration`.
- **IEEE 802.11** (ieee802.org) — стандарты 802.11i (WPA2), 802.11r (fast roaming), 802.11k/v. Поиск: `IEEE 802.11r fast BSS transition`.
- **FreeRADIUS** (freeradius.org) — документация `radclient`, `radiusd`. Поиск: `freeradius radclient man page`.
- **Wi-Fi Alliance** (wi-fi.org) — «WPA2 Enterprise», «WPA3 Enterprise». Поиск: `WPA3 Enterprise 802.1X`.
- **RFC 2865** (RADIUS), **RFC 3748** (EAP), **RFC 5216** (EAP-TLS) — на datatracker.ietf.org. Поиск: `RFC 2865 RADIUS`.
- **Ekahau / NetSpot** — сайт-сюрвей (теория, в стенде не используется). Поиск: `Wi-Fi site survey best practices`.

[ПРОВЕРИТЬ] Точные имена параметров `New-NpsNetworkPolicy` и `New-NpsRadiusClient` в Windows Server 2022 — модуль NPS PowerShell может отличаться от версии к версии; перед лабораторной сверься с `Get-Help New-NpsNetworkPolicy -Full` на DC01.
