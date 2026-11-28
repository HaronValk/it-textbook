# Ansible: инвентарь, роли, плейбуки для Windows и Linux, управление конфигурацией

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, понедельник, 9:40, срочность «высокая»:

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «После обеда нужно, чтобы на моём компьютере и у Петровой на WIN10-CL02 был одинаковый набор настроек: папка для сканов на диске D, ярлык на неё на рабочем столе, и чтобы в журнале приложений писалась метка отдела. Раньше вы это делали руками на каждой машине, а теперь нас двое, и я не хочу ждать полдня.»
> **Срочность:** высокая

Раньше вы бы пошли на WIN11-CL01, потом на WIN10-CL02, повторили одни и те же клики и в конце забыли на одной из машин один пункт. Именно так рождаются «дрейф конфигурации» (когда одинаковые по смыслу машины настроены по-разному) и ночные разборы «а почему у Иванова работает, а у Петровой нет». Ansible решает эту задачу иначе: вы один раз описываете **желаемое состояние** в текстовом файле, а инструмент сам приводит к нему все машины из списка. Файл лежит в Git (это вы уже прошли в уроке 85), его видно на ревью, его можно откатить.

После этой главы вы будете уметь: собрать инвентарь из уже существующих машин стенда, проверить связь с Linux по SSH и с Windows по WinRM, написать первый плейбук, разложить его по ролям, применить один и тот же плейбук к разным ОС и объяснить на собеседовании, чем идемпотентность отличается от «просто скрипта».

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Ansible — агентless-система управления конфигурацией. «Агентless» значит: на управляемых машинах не нужно ставить отдельный демон Ansible. Управляющая машина (control node) подключается к целевой (managed node) по уже существующему каналу — SSH для Linux и WinRM для Windows — копирует туда маленький временный модуль на Python (или PowerShell для Windows) и выполняет его. После выполнения модуль удаляется.

Ключевые понятия:

- **Inventory** — список машин и групп (`inventory.ini` или `inventory.yml`).
- **Playbook** — YAML-файл со списком «пьес» (plays). Пьеса привязывается к группе хостов и содержит задачи (tasks).
- **Task** — вызов одного модуля (`ansible.builtin.package`, `ansible.windows.win_file` и т.п.) с параметрами.
- **Module** — готовая единица работы, которую Ansible копирует и запускает на целевой машине.
- **Role** — структурированный набор задач, шаблонов, файлов и переменных, который переиспользуется между плейбуками.
- **Idempotency (идемпотентность)** — свойство модуля: повторный запуск с теми же параметрами не меняет систему и возвращает `ok`, а не `changed`. Это главное отличие от «просто bash-скрипта», который при повторном запуске может сломать то, что уже настроено.

Схема взаимодействия на вашем стенде:

```text
        +----------------------------+
        |  UBU01 (control node)      |
        |  ansible 2.x, python3      |
        |  10.10.10.30               |
        +-------------+--------------+
                      |
        SSH (22)      |      WinRM (5985/5986)
        +-------------+--------------+
        |                            |
        v                            v
  +-----------+   +-----------+   +-----------+   +-----------+
  | UBU01     |   | ASTRA01   |   | DC01      |   | WIN11-CL01|
  | (self)    |   | 10.10.10.31|  | 10.10.10.10|  | DHCP      |
  +-----------+   +-----------+   +-----------+   +-----------+
```

Порты и протоколы, которые надо помнить:

- **SSH, TCP 22** — Linux-хосты. Аутентификация по ключу (у вас уже настроены ключи с WIN11-CL01 на UBU01 из L1 №24–29; для Ansible удобнее сгенерировать отдельный ключ на UBU01).
- **WinRM, TCP 5985 (HTTP) или 5986 (HTTPS)** — Windows-хосты. На стенде допустим HTTP внутри изолированной сети; в продакшене — только HTTPS с сертификатом.
- **Python 3** — на Linux-узлах должен быть; на Ubuntu 24.04 он есть по умолчанию.
- **PowerShell 5.1** — на Windows Server 2022 и Windows 10/11 есть из коробки, этого достаточно для WinRM.

Ansible работает «push»-моделью: control node сам инициирует подключение. Это удобно в закрытых сетях, где входящие соединения на рабочие станции запрещены, но исходящие с сервера разрешены.

## 3. Аналогия из жизни

Представьте, что вы управляете бригадой уборщиков в бизнес-центре. Без Ansible вы каждому звоните и объясняете словами: «протри стол, вынеси мусор, полей цветок». Кто-то забудет полить цветок, кто-то польёт дважды и зальёт подоконник. С Ansible вы пишете **чек-лист** («стол чистый, мусор вынесен, цветок полит») и раздаёте его всем. Уборщик читает пункт «стол чистый»: если стол уже чистый — ставит галочку и идёт дальше; если грязный — протирает. Повторный обход ничего не портит. Роль — это готовый чек-лист «уборка переговорки», который можно приложить к любому этажу.

Аналогия ломается на одном: уборщик всё-таки человек и может «понять чек-лист по-своему», а модуль Ansible выполняет ровно то, что написано в параметрах, и ничего больше.

## 4. Практика и команды

Все команды выполняются **на UBU01** (это control node), если не сказано иное. Пользователь `adm.student`, sudo через `sudo`.

**1. Установка Ansible на UBU01.**

```bash
sudo apt update
sudo apt install -y ansible
ansible --version
```

`apt install ansible` в Ubuntu 24.04 ставит пакет из репозитория `universe` (версия может отличаться от upstream, обычно 2.16+ `[ПРОВЕРИТЬ в вашем зеркале]`). Если зеркало недоступно из РФ — легальная альтернатива: `pipx install ansible-core` из PyPI-зеркала или официальный пакет с `docs.ansible.com` `[ПРОВЕРИТЬ доступность]`. Вывод `ansible --version` покажет версию, путь к конфигу и путь к Python-интерпретатору — это первое, что смотрят при разборе «а почему плейбук не работает».

**2. Инвентарь.**

```ini
# /home/adm.student/ansible/inventory.ini
[linux]
ubu01      ansible_host=10.10.10.30 ansible_connection=local
astra01    ansible_host=10.10.10.31 ansible_user=adm.student

[windows]
dc01       ansible_host=10.10.10.10
win11cl01  ansible_host=10.10.10.51

[windows:vars]
ansible_user=VEKTOR\\adm.student
ansible_connection=winrm
ansible_winrm_transport=ntlm
ansible_winrm_server_cert_validation=ignore
ansible_port=5985

[linux:vars]
ansible_user=adm.student
ansible_python_interpreter=/usr/bin/python3
```

Разбор: `[linux]` и `[windows]` — группы; `[windows:vars]` и `[linux:vars]` — переменные, применяемые ко всей группе. `ansible_connection=local` для `ubu01` значит «не ходить по сети, выполнять локально» — так удобно, когда control node сам входит в инвентарь. `ansible_winrm_transport=ntlm` — тип аутентификации; на стенде с доменом `corp.vektor.lab` рабочий вариант — `ntlm` или `kerberos` `[ПРОВЕРИТЬ, что именно сработает в вашей версии pywinrm]`. `ansible_winrm_server_cert_validation=ignore` нужен только потому, что мы работаем по HTTP; в продакшене — HTTPS и валидация.

**3. Проверка связи.**

```bash
ansible -i inventory.ini linux -m ansible.builtin.ping
ansible -i inventory.ini windows -m ansible.windows.win_ping
```

`ansible.builtin.ping` для Linux возвращает `pong` — это не ICMP, а проверка, что Ansible смог подключиться и запустить Python-модуль. Для Windows используется отдельный модуль `ansible.windows.win_ping` (он входит в коллекцию `ansible.windows`, которая ставится вместе с пакетом `ansible`). Если видите `UNREACHABLE` — проблема в сети или аутентификации, если `FAILED` — подключились, но модуль упал.

**4. Ad-hoc команда.**

```bash
ansible -i inventory.ini linux -m ansible.builtin.command -a "uptime"
ansible -i inventory.ini windows -m ansible.windows.win_command -a "hostname"
```

Ad-hoc — одноразовый запуск модуля без плейбука. Удобно для быстрой проверки: «а какой hostname у всех Windows-машин?». Модуль `command` не идемпотентен (всегда `changed`), поэтому в плейбуках его используют только когда нет подходящего «умного» модуля.

**5. Первый плейбук для Linux.**

```yaml
# /home/adm.student/ansible/playbooks/linux-baseline.yml
---
- name: Базовая настройка Linux-хостов
  hosts: linux
  become: true
  tasks:
    - name: Убедиться, что установлен tcpdump
      ansible.builtin.apt:
        name: tcpdump
        state: present
        update_cache: true

    - name: Создать каталог для журналов
      ansible.builtin.file:
        path: /var/log/vektor
        state: directory
        owner: root
        group: root
        mode: "0755"
```

Запуск:

```bash
cd /home/adm.student/ansible
ansible-playbook -i inventory.ini playbooks/linux-baseline.yml --check --diff
ansible-playbook -i inventory.ini playbooks/linux-baseline.yml
```

`--check` — «сухой прогон»: Ansible показывает, что бы изменил, но не меняет. `--diff` — показывает построчный diff для файловых модулей. `become: true` — аналог `sudo`. Второй запуск без `--check` должен дать `ok` на обеих задачах — это и есть идемпотентность в действии.

**6. Плейбук для Windows.**

```yaml
# /home/adm.student/ansible/playbooks/windows-baseline.yml
---
- name: Базовая настройка Windows-хостов
  hosts: windows
  tasks:
    - name: Создать папку для сканов
      ansible.windows.win_file:
        path: C:\Scans
        state: directory

    - name: Положить ярлык на рабочий стол
      ansible.windows.win_shortcut:
        src: C:\Scans
        dest: C:\Users\Public\Desktop\Scans.lnk
```

`ansible.windows.win_file` — аналог `file` для Windows, `win_shortcut` создаёт ярлык. Обратите внимание: пути в Windows-модулях пишутся с обратными слэшами, а в YAML обратный слэш — спецсимвол, поэтому либо двойной `\\`, либо одинарные кавычки. В примере выше YAML-парсер поймёт `C:\Scans` как строку без спецсимволов, но привычка писать `'C:\Scans'` в одинарных кавычках спасает от неожиданностей.

**7. Роль.**

```bash
cd /home/adm.student/ansible
ansible-galaxy init roles/vektor-baseline
```

`ansible-galaxy init` создаёт скелет роли: `tasks/main.yml`, `handlers/main.yml`, `defaults/main.yml`, `vars/main.yml`, `templates/`, `files/`, `meta/main.yml`. Задачи из плейбука переносятся в `roles/vektor-baseline/tasks/main.yml`, а плейбук становится коротким:

```yaml
---
- name: Применить базовую роль
  hosts: linux
  become: true
  roles:
    - vektor-baseline
```

Роль — это способ не копировать одни и те же 20 задач в пять плейбуков. Переменные с дефолтами кладутся в `defaults/main.yml` (их легко переопределить), «жёсткие» переменные — в `vars/main.yml`.

**8. Проверка синтаксиса и линт.**

```bash
ansible-playbook -i inventory.ini playbooks/linux-baseline.yml --syntax-check
ansible-lint playbooks/linux-baseline.yml
```

`--syntax-check` ловит YAML-ошибки и опечатки в именах модулей до запуска. `ansible-lint` (ставится через `pipx install ansible-lint` или `apt install ansible-lint` `[ПРОВЕРИТЬ наличие в репозитории]`) ругается на антипаттерны: `command` вместо специализированного модуля, отсутствие `mode` у файлов, `state: latest` без причины.

**9. Факты и условное выполнение.**

```bash
ansible -i inventory.ini linux -m ansible.builtin.setup -a "filter=ansible_distribution*"
```

Модуль `setup` собирает «факты» (facts) — сведения о системе. Их можно использовать в плейбуке через `when`:

```yaml
- name: Только для Ubuntu
  ansible.builtin.debug:
    msg: "Это {{ ansible_distribution }} {{ ansible_distribution_version }}"
  when: ansible_distribution == "Ubuntu"
```

Так один плейбук может вести себя по-разному на Ubuntu и Astra Linux, не разваливаясь на две копии.

**10. Хранение в Git.**

```bash
cd /home/adm.student/ansible
git init
git add inventory.ini playbooks/ roles/
git commit -m "Первый плейбук и роль vektor-baseline"
```

Инвентарь с реальными адресами и учётками в Git — плохая идея для продакшена; на стенде допустимо, но привычку разделять «инвентарь» и «секреты» лучше вырабатывать сразу (в уроке 76 вы уже касались управления секретами).

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 полностью готов: DC01 (10.10.10.10, домен `corp.vektor.lab`, DNS), WIN11-CL01 (DHCP, доменная), WIN10-CL02 (DHCP, доменная), UBU01 (10.10.10.30, SSH, `adm.student`), ASTRA01 (10.10.10.31, SSH, `adm.student`), FS01 (10.10.10.20).
- На UBU01 установлены `python3`, `openssh-server`, есть sudo у `adm.student`.
- На DC01 и WIN11-CL01 включён WinRM (включим в шагах ниже).
- На хосте есть папка `C:\Lab\vektor` и журнал `C:\Lab\vektor\stand-log.md`.

### Снапшот

В VMware Workstation на каждой затрагиваемой ВМ (UBU01, ASTRA01, DC01, WIN11-CL01) сделайте снапшот с именем `before-l2-086`. Через GUI: правый клик по ВМ → Snapshot → Take Snapshot. Через `vmrun` с хоста:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-086
vmrun -T ws snapshot "C:\Lab\vektor\VMs\ASTRA01\ASTRA01.vmx" before-l2-086
vmrun -T ws snapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-086
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-086
```

Для WIN11-CL01 пароль шифрования обязателен, потому что ВМ зашифрована из-за vTPM. Точные имена `.vmx`-файлов `[ПРОВЕРИТЬ]` — они зависят от того, как вы создавали ВМ.

### Шаги

1. **На DC01 включить WinRM.** Открыть PowerShell от администратора:

    ```powershell
    Enable-PSRemoting -Force
    winrm enumerate winrm/config/listener
    ```

    Ожидаемо: `Enable-PSRemoting` создаст HTTP-listener на порту 5985 и настроит брандмауэр. `winrm enumerate` покажет listener `Transport = HTTP, Port = 5985`. Если брандмауэр блокирует — проверить правило `Windows Remote Management (HTTP-In)`.

2. **На WIN11-CL01 включить WinRM.** То же самое, но с учётом того, что машина доменная:

    ```powershell
    Enable-PSRemoting -Force
    ```

    Ожидаемо: listener на 5985. Проверить с UBU01: `nc -zv 10.10.10.51 5985` (если `nc` не установлен — `sudo apt install -y netcat-openbsd`).

3. **На UBU01 установить Ansible.**

    ```bash
    sudo apt update
    sudo apt install -y ansible
    ansible --version
    ```

    Ожидаемо: вывод с версией 2.16+ и путём к `ansible.cfg`. Если пакет недоступен — `pipx install ansible-core` `[ПРОВЕРИТЬ доступность PyPI из вашей сети]`.

4. **На UBU01 сгенерировать SSH-ключ для Ansible.**

    ```bash
    ssh-keygen -t ed25519 -f ~/.ssh/ansible_key -N ""
    ssh-copy-id -i ~/.ssh/ansible_key.pub adm.student@10.10.10.31
    ```

    Ожидаемо: ключ создан, `ssh-copy-id` спрашивает пароль `adm.student` на ASTRA01 и копирует ключ. Проверка: `ssh -i ~/.ssh/ansible_key adm.student@10.10.10.31 hostname` вернёт `astra01` (или имя, которое вы задали при установке).

5. **Создать каталог проекта и инвентарь.**

    ```bash
    mkdir -p ~/ansible/playbooks ~/ansible/roles
    cd ~/ansible
    nano inventory.ini
    ```

    Вставить содержимое из раздела 4, пункт 2. Сохранить. Проверить: `ansible-inventory -i inventory.ini --list` — покажет дерево групп и хостов.

6. **Проверить связь.**

    ```bash
    ansible -i inventory.ini linux -m ansible.builtin.ping
    ansible -i inventory.ini windows -m ansible.windows.win_ping
    ```

    Ожидаемо: `linux` — `pong` от `ubu01` и `astra01`; `windows` — `pong` от `dc01` и `win11cl01`. Если `windows` падает с `ntlm: the specified credentials were rejected` — проверить, что `ansible_user` записан как `VEKTOR\\adm.student` (двойной обратный слэш в ini-файле) и что учётка `adm.student` доменная.

7. **Написать плейбук для Linux.** Создать `playbooks/linux-baseline.yml` из раздела 4, пункт 5. Запустить:

    ```bash
    ansible-playbook -i inventory.ini playbooks/linux-baseline.yml --check --diff
    ```

    Ожидаемо: `changed` на обеих задачах (первый прогон), diff покажет, что будет создан каталог `/var/log/vektor`. Затем запустить без `--check` — задачи выполнятся, второй запуск даст `ok` на обеих.

8. **Написать плейбук для Windows.** Создать `playbooks/windows-baseline.yml` из раздела 4, пункт 6. Запустить:

    ```bash
    ansible-playbook -i inventory.ini playbooks/windows-baseline.yml
    ```

    Ожидаемо: `changed` на обеих задачах на `dc01` и `win11cl01`. Проверить на WIN11-CL01: `Test-Path C:\Scans` → `True`, на рабочем столе появился ярлык `Scans`.

9. **Создать роль и перенести задачи.**

    ```bash
    ansible-galaxy init roles/vektor-baseline
    ```

    Перенести задачи из `playbooks/linux-baseline.yml` в `roles/vektor-baseline/tasks/main.yml` (без блока `hosts`/`become`). Переписать плейбук:

    ```yaml
    ---
    - name: Применить базовую роль
      hosts: linux
      become: true
      roles:
        - vektor-baseline
    ```

    Запустить: `ansible-playbook -i inventory.ini playbooks/linux-baseline.yml`. Ожидаемо: `ok` на обеих задачах (роль уже применила их в шаге 7).

10. **Проверить синтаксис и линт.**

    ```bash
    ansible-playbook -i inventory.ini playbooks/linux-baseline.yml --syntax-check
    ansible-lint playbooks/linux-baseline.yml
    ```

    Ожидаемо: `--syntax-check` молчит (успех), `ansible-lint` может выдать предупреждения про `mode` или `state: latest` — прочитать и исправить.

11. **Закоммитить в Git.**

    ```bash
    cd ~/ansible
    git init
    git add inventory.ini playbooks/ roles/
    git commit -m "L2-086: первый плейбук и роль vektor-baseline"
    ```

    Ожидаемо: коммит создан. В `stand-log.md` на хосте записать, что появилось.

### Проверка

- [ ] На UBU01 `ansible --version` показывает версию 2.16+.
- [ ] `ansible -i inventory.ini linux -m ansible.builtin.ping` возвращает `pong` от `ubu01` и `astra01`.
- [ ] `ansible -i inventory.ini windows -m ansible.windows.win_ping` возвращает `pong` от `dc01` и `win11cl01`.
- [ ] Повторный запуск `linux-baseline.yml` даёт `ok` на обеих задачах (идемпотентность).
- [ ] На WIN11-CL01 существует `C:\Scans` и ярлык `Scans.lnk` на рабочем столе.
- [ ] Роль `vektor-baseline` создана и применена, плейбук стал короче.
- [ ] `ansible-lint` не выдаёт ошибок уровня `error`.
- [ ] Проект закоммичен в Git, запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Утром запустил ваш плейбук — он отработал, а через час попробовал ещё раз, и теперь пишет, что не может подключиться к моей машине. Я ничего не трогал.»
> **Срочность:** средняя

**Как воспроизвести поломку.** На WIN11-CL01 (от администратора) выполнить:

```powershell
Set-Service -Name WinRM -StartupType Disabled
Stop-Service -Name WinRM
```

Служба WinRM остановлена, автозапуск отключён. С точки зрения Ansible машина стала недоступной по WinRM, хотя ping и RDP работают.

**Диагностика.**

1. С UBU01: `ansible -i inventory.ini windows -m ansible.windows.win_ping`. Ожидаемо: `dc01` — `pong`, `win11cl01` — `UNREACHABLE` с сообщением вида `winrm or requests is not installed` или `Connection refused` `[ПРОВЕРИТЬ точный текст]`.
2. С UBU01: `nc -zv 10.10.10.51 5985`. Ожидаемо: `Connection refused` — порт закрыт, значит проблема не в аутентификации, а в том, что служба не слушает.
3. На WIN11-CL01 (через консоль VMware): `Get-Service WinRM`. Ожидаемо: `Stopped`, `StartType: Disabled`.
4. Проверить журнал: `Get-WinEvent -LogName 'Microsoft-Windows-WinRM/Operational' -MaxEvents 20`. Ожидаемо: записи об остановке службы.

**Решение.** На WIN11-CL01:

```powershell
Set-Service -Name WinRM -StartupType Automatic
Start-Service -Name WinRM
Get-Service WinRM
```

Ожидаемо: `Running`, `Automatic`. С UBU01 повторить `win_ping` — снова `pong`.

**Ответ пользователю:** «Служба WinRM на вашей машине была остановлена и переведена в ручной запуск — вероятно, кто-то из ваших коллег запускал скрипт "оптимизации" или сработала политика. Я вернул её в автозапуск, Ansible снова видит машину. Если повторится — сообщите, посмотрим, что её останавливает.»

**Закрытие заявки.** Категория «Управление конфигурацией / Ansible», решение — восстановление службы WinRM, примечание: «Проверить, не отключает ли какая-то GPO службу WinRM на клиентах» (это уже тема урока 21–22, но проверить стоит).

### Что изменилось на стенде

- **UBU01:** установлен пакет `ansible`; создан каталог `/home/adm.student/ansible` с `inventory.ini`, `playbooks/linux-baseline.yml`, `playbooks/windows-baseline.yml`, `roles/vektor-baseline/`; сгенерирован SSH-ключ `~/.ssh/ansible_key`; инициализирован Git-репозиторий.
- **ASTRA01:** в `~/.ssh/authorized_keys` добавлен публичный ключ с UBU01.
- **DC01:** включён WinRM (listener HTTP 5985), создана папка `C:\Scans`, ярлык `Scans.lnk` в `C:\Users\Public\Desktop`.
- **WIN11-CL01:** включён WinRM (listener HTTP 5985), создана папка `C:\Scans`, ярлык `Scans.lnk` в `C:\Users\Public\Desktop`.
- **Хост:** запись в `C:\Lab\vektor\stand-log.md` о появлении control node и плейбуков.

### Откат

В VMware Workstation: правый клик по ВМ → Snapshot Manager → выбрать `before-l2-086` → Revert. Через `vmrun`:

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-086
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\ASTRA01\ASTRA01.vmx" before-l2-086
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\DC01\DC01.vmx" before-l2-086
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-086
```

После отката в `stand-log.md` дописать строку «откат к before-l2-086, изменения L2-086 отменены».

## 6. Ошибки новичков и безопасность

1. **Ошибка:** запускать плейбук сразу на всех хостах без `--check`. **К чему приводит:** одна опечатка в пути — и файл создан не там, где ждали, или удалён нужный каталог. **Как правильно:** сначала `--check --diff`, потом на одной машине (`--limit dc01`), потом на всей группе.

2. **Ошибка:** использовать `ansible.builtin.command` или `ansible.builtin.shell` там, где есть специализированный модуль. **К чему приводит:** теряется идемпотентность, повторный запуск каждый раз `changed`, а иногда и ломает систему. **Как правильно:** `apt` вместо `command: apt install`, `file` вместо `command: mkdir`, `win_file` вместо `win_command: mkdir`.

3. **Ошибка:** хранить пароли и ключи прямо в `inventory.ini` или в плейбуке. **К чему приводит:** утечка при коммите в Git. **Как правильно:** `ansible-vault` для секретов, отдельный файл `group_vars/` с ограниченными правами, в Git — только зашифрованные версии.

4. **Ошибка:** `ansible_winrm_server_cert_validation=ignore` в продакшене. **К чему приводит:** MITM-атака на WinRM-трафик. **Как правильно:** HTTPS-listener с валидным сертификатом от внутреннего CA (в уроке 15 вы уже касались PKI).

5. **Ошибка:** запускать Ansible от `root` на control node. **К чему приводит:** компрометация control node = компрометация всех управляемых машин. **Как правильно:** отдельный пользователь `ansible` с sudo только на нужные команды, ключи с ограниченными правами.

6. **Ошибка:** писать один огромный плейбук на 500 строк. **К чему приводит:** невозможно переиспользовать, тяжело ревьюить, любое изменение ломает всё. **Как правильно:** роли, `include_tasks`, `import_tasks`, разбиение по назначению.

7. **Ошибка:** забыть `become: true` для задач, требующих root. **К чему приводит:** `Permission denied` в середине плейбука, часть задач выполнена, часть нет. **Как правильно:** `become: true` на уровне play или task, проверять `--check` заранее.

### Безопасность

В боевой среде нельзя:

- отключать проверку сертификатов WinRM (`ansible_winrm_server_cert_validation=ignore`) — только HTTPS с валидным сертификатом;
- хранить пароли в открытом виде в Git — только `ansible-vault` или внешний секрет-стор;
- давать control node права доменного администратора «на всякий случай» — принцип минимальных привилегий (в уроке 25 вы это уже разбирали);
- запускать плейбуки из непроверенных источников (роли из `ansible-galaxy` от неизвестных авторов) — только после ревью кода.

На стенде мы используем HTTP WinRM и учебный пароль `Lab#2026-vektor` — это допустимо только потому, что сеть изолирована в VMware. В реальной сети «Вектора» так делать нельзя.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем Ansible отличается от bash-скрипта или PowerShell-скрипта?**

Ответ: Ansible описывает желаемое состояние, а не последовательность команд. Модули идемпотентны: повторный запуск не меняет систему, если она уже в нужном состоянии. Скрипт же выполнит команды ещё раз, и результат зависит от того, что было до него. Плюс Ansible даёт инвентарь, группы, роли и переиспользование — один плейбук на 50 машин вместо 50 запусков скрипта.

*Что хочет услышать интервьюер:* понимание идемпотентности и декларативного подхода, а не «Ansible — это такая штука для автоматизации».

*Красный флаг:* «Ansible — это просто скрипт на YAML» или «Ansible заменяет bash».

**Вопрос 2. Как Ansible подключается к Windows и Linux?**

Ответ: к Linux — по SSH (порт 22), к Windows — по WinRM (порт 5985 HTTP или 5986 HTTPS). На Linux-узлах нужен Python 3, на Windows — PowerShell 5.1 и настроенный WinRM listener. Агент на целевых машинах не ставится: Ansible копирует временный модуль, выполняет и удаляет.

*Что хочет услышать интервьюер:* знание протоколов и портов, понимание agentless-модели.

*Красный флаг:* «Ansible ставит агент на каждую машину» или «Windows подключается по SSH» (хотя в новых версиях Win32-OpenSSH это возможно, но не типично).

**Вопрос 3. Что такое роль и зачем она нужна?**

Ответ: роль — это структурированный набор задач, шаблонов, файлов и переменных с фиксированной структурой каталогов (`tasks/`, `handlers/`, `defaults/`, `vars/`, `templates/`, `files/`, `meta/`). Она позволяет переиспользовать один и тот же набор действий в разных плейбуках и делиться им с коллегами. Без ролей плейбуки превращаются в копипасту.

*Что хочет услышать интервьюер:* понимание структуры роли и её места в проекте.

*Красный флаг:* «Роль — это просто плейбук» или незнание разницы между `defaults` и `vars`.

**Вопрос 4. Как вы отлаживаете плейбук, который падает на одной машине из группы?**

Ответ: сначала `--check --diff` на всей группе, чтобы увидеть, что именно изменится. Потом `--limit <host>` — запуск только на проблемной машине. Потом `-vvv` — подробный вывод с командами, которые Ansible выполняет на целевой машине. Если проблема в модуле — смотрю `ansible-doc <module>` и проверяю параметры. Если в подключении — `ansible -m ping` и `nc -zv` на порт.

*Что хочет услышать интервьюер:* системный подход к отладке, а не «перезапущу и посмотрю».

*Красный флаг:* «Просто перезапускаю, пока не заработает».

**Вопрос 5. Как хранить секреты в Ansible-проекте?**

Ответ: `ansible-vault` — шифрует файлы целиком или отдельные переменные. Пароль от vault хранится вне Git (в файле с ограниченными правами или в внешнем секрет-сторе). В Git коммитятся только зашифрованные файлы. Для продакшена — интеграция с HashiCorp Vault, CyberArk или аналогичным хранилищем.

*Что хочет услышать интервьюер:* понимание, что секреты нельзя хранить в открытом виде, и знание конкретного инструмента.

*Красный флаг:* «Пароли в `group_vars` — это же удобно» или «GitHub private repo — достаточная защита».

## 8. Источники (официальная документация)

- **Ansible Documentation** — домен `docs.ansible.com`. Разделы: «Ansible concepts», «Working with playbooks», «Using variables», «Roles», «Windows Remote Management». Поиск: `ansible playbook guide`, `ansible windows winrm setup`.
- **Ansible Galaxy** — домен `galaxy.ansible.com`. Раздел «Roles» — примеры готовых ролей для изучения структуры. Поиск: `ansible galaxy role structure`.
- **Ansible Lint** — домен `ansible-lint.readthedocs.io`. Раздел «Rules» — список правил и антипаттернов. Поиск: `ansible-lint rules`.
- **Microsoft Learn** — домен `learn.microsoft.com`. Раздел «Windows Remote Management» и «PowerShell Remoting». Поиск: `winrm enable psremoting`, `winrm listener configuration`.
- **Ubuntu Server Guide** — домен `ubuntu.com/server/docs`. Раздел «OpenSSH Server». Поиск: `ubuntu openssh server configuration`.
- **pywinrm** — домен `github.com/diyan/pywinrm`. Раздел «Authentication» — типы аутентификации WinRM (ntlm, kerberos, basic). Поиск: `pywinrm authentication ntlm kerberos`. `[ПРОВЕРИТЬ актуальность репозитория]`
