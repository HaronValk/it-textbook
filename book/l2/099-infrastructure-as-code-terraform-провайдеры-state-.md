# Infrastructure as Code: Terraform, провайдеры, state, модули

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets` от Ивана Иванова (WIN11-CL01, бухгалтерия):

> **Тема:** «На тестовом сервере 1С опять не тот адрес»
> **Текст:** «Мы вчера просили поднять тестовый стенд для проверки обновления 1С. Сегодня пришли — SRV1C01 отвечает по 10.10.10.25, но папка с базой пустая, а на DC01 в DNS запись SRV1C01 указывает на старый адрес. Кто-то вчера что-то менял руками и забыл. Срочно, у нас отчётность.»
> **Срочность:** Высокая.

Знакомо? Один инженер руками создал ВМ, второй руками прописал DNS-запись, третий руками поправил конфиг nginx на WEB01 — и через неделю никто не помнит, какая конфигурация «правильная». Infrastructure as Code (IaC, «инфраструктура как код») — это дисциплина, при которой серверы, сети, DNS-записи и права описываются в текстовых файлах в Git, а не кликами в консоли. Terraform — самый распространённый инструмент для этого в мире, и его знание всё чаще встречается в вакансиях DevOps/SRE и даже продвинутого L2.

После этой главы ты будешь понимать: как Terraform описывает ресурсы, что такое провайдер и зачем он нужен, что лежит в state-файле и почему его нельзя терять, как вынести повторяющееся в модули, и как безопасно запускать `plan`/`apply` на своём стенде, не сломав работающие ВМ. Мы не будем создавать новых машин — только управлять тем, что уже есть, через локальный провайдер и провайдер `null`/`local` (это безопасно и работает без облака).

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Terraform — это один бинарник на Go. Он не «ходит по SSH и не настраивает серверы» (это делает Ansible, урок 86). Terraform **создаёт, изменяет и удаляет ресурсы** через API провайдеров: облака, гипервизоры, DNS, реестры, сети. Ansible — «что должно быть внутри сервера», Terraform — «какие серверы и объекты должны существовать». Они дополняют друг друга.

Ключевые понятия:

- **Configuration (конфигурация)** — набор `.tf`-файлов на HCL (HashiCorp Configuration Language). Описывает *желаемое* состояние.
- **Provider (провайдер)** — плагин, который умеет говорить с конкретным API (VMware, Proxmox, AWS, DNS, локальная ФС). Скачивается автоматически из Terraform Registry.
- **Resource (ресурс)** — объект, которым управляет провайдер (ВМ, DNS-запись, файл, пользователь).
- **State (состояние)** — JSON-файл `terraform.tfstate`, где Terraform хранит соответствие «мой ресурс в конфиге ↔ реальный объект в инфраструктуре» и его последние известные атрибуты. Без state Terraform не знает, что уже создано.
- **Plan (план)** — diff между state и конфигом. `apply` применяет изменения.
- **Module (модуль)** — папка с `.tf`-файлами, которую можно переиспользовать с разными входными переменными.

Схема работы:

```text
   .tf файлы (желаемое)          terraform.tfstate (что есть)
            \                          /
             \                        /
              +---- terraform plan ---+
                        |
                        v
                 план изменений (diff)
                        |
                        v
                 terraform apply
                        |
                        v
              provider -> API (VMware / Proxmox / DNS / FS)
                        |
                        v
              реальная инфраструктура + обновлённый state
```

Порты и протоколы зависят от провайдера: VMware vSphere — HTTPS 443, Proxmox — HTTPS 8006, AWS — HTTPS 443, локальный провайдер — просто файловая система. Сам Terraform по сети ничего не «слушает»: это CLI-утилита.

## 3. Аналогия из жизни

Представь, что ты собираешь мебель по инструкции IKEA. Инструкция — это `.tf`-файл: там написано «должен получиться шкаф с двумя полками». Коробка с деталями — это провайдер: без неё инструкция бесполезна. А **чек-лист, где ты отмечаешь, какие детали уже прикручены** — это state. Если чек-лист потерять, ты не знаешь, что уже собрано, и начинаешь прикручивать полки заново — получается двойной шкаф. Если чек-лист испортить — соберёшь не то. Если инструкцию поменять (добавить третью полку) — Terraform сравнит её с чек-листом и скажет: «нужно прикрутить одну полку», а не «разобрать всё».

Аналогия ломается в одном месте: в реальной жизни детали можно прикрутить «на глаз», а Terraform требует, чтобы *всё* управляемое было описано в конфиге — иначе при следующем `apply` он может удалить «лишнее», если ты так настроил.

## 4. Практика и команды

Все команды — на хосте в PowerShell (Terraform ставится на хост, не на ВМ). Скачай бинарник с официального сайта HashiCorp (бесплатная лицензия BSL, для личного использования и обучения — ок; для коммерции проверь условия `[ПРОВЕРИТЬ]`). Если сайт недоступен из РФ — используй зеркала или менеджер пакетов `winget install Hashicorp.Terraform` `[ПРОВЕРИТЬ доступность]`.

**1. Проверка версии и инициализация рабочей папки.**

```powershell
terraform version
mkdir C:\Lab\vektor\terraform
cd C:\Lab\vektor\terraform
terraform init
```

`init` скачивает провайдеры, указанные в конфиге, в папку `.terraform` и создаёт lock-файл `.terraform.lock.hcl` (его коммитят в Git). Смотри в выводе: «Terraform has been successfully initialized!».

**2. Форматирование и валидация.**

```powershell
terraform fmt -recursive
terraform validate
```

`fmt` приводит HCL к каноническому виду (отступы, выравнивание). `validate` проверяет синтаксис и ссылки на переменные, но **не** ходит в API. Ожидаемый вывод: `Success! The configuration is valid.`

**3. Планирование.**

```powershell
terraform plan -out=tfplan
```

`-out=tfplan` сохраняет план в файл, чтобы `apply` применил ровно то, что ты видел. В выводе смотри строки `+ create`, `~ update in-place`, `- destroy`, `-/+ replace` (пересоздание — самое опасное).

**4. Применение.**

```powershell
terraform apply tfplan
```

Применяет сохранённый план без повторного подтверждения. Без аргумента `apply` спросит `yes`. В рабочей среде `apply` обычно идёт из CI/CD (урок 98), а не с ноутбука.

**5. Просмотр состояния.**

```powershell
terraform state list
terraform state show local_file.dns_record
```

`state list` — список ресурсов, которыми управляет Terraform. `state show` — все атрибуты одного ресурса. Это твой «чек-лист» из аналогии.

**6. Чтение выходных значений.**

```powershell
terraform output
terraform output -json
```

`output` печатает значения, объявленные в блоке `output "..."`. Удобно, когда нужно передать IP созданной ВМ в другой скрипт.

**7. Удаление одного ресурса.**

```powershell
terraform destroy -target=local_file.dns_record
```

`-target` — точечное удаление. В рабочей среде использовать осторожно: остальной state останется, но зависимости могут «поехать». Чаще применяют `terraform apply` с удалением блока из конфига.

**8. Импорт существующего объекта в state.**

```powershell
terraform import local_file.dns_record C:/Lab/vektor/terraform/dns_record.txt
```

`import` привязывает уже существующий объект к ресурсу в конфиге, не создавая его заново. Синтаксис адреса зависит от провайдера `[ПРОВЕРИТЬ для конкретного провайдера]`.

**9. Работа с workspace (окружения).**

```powershell
terraform workspace new lab
terraform workspace list
terraform workspace select default
```

Workspace — отдельные state-файлы для разных окружений (lab/prod). На стенде хватит одного, но знать надо: в проде часто `dev`/`stage`/`prod` разделяют именно так или отдельными папками.

**10. Просмотр графа зависимостей.**

```powershell
terraform graph | Out-File graph.dot
```

Выводит граф в формате DOT. Можно открыть в Graphviz `[ПРОВЕРИТЬ установку]`. Полезно, когда `plan` ведёт себя странно и хочется понять, что от чего зависит.

**11. Блокировка state (теория + локально).**

В командной работе state хранят в удалённом backend (S3, GitLab, Terraform Cloud). Локально блокировки нет — два инженера могут одновременно сделать `apply` и испортить state. На стенде ты один, но в резюме и на собеседовании это ключевой вопрос.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 и L2 пройден полностью: DC01 (10.10.10.10, домен `corp.vektor.lab`), FS01 (10.10.10.20), SRV1C01 (10.10.10.25), UBU01 (10.10.10.30), WEB01 (10.10.20.10), MON01 (10.10.10.40), PVE01 (10.10.10.70), GIT01 (10.10.10.50), HARBOR01 (10.10.10.55), k8s-узлы (10.10.10.61–63).
- На хосте установлен Terraform (см. п.4.1).
- Папка `C:\Lab\vektor\terraform` создана, Git-репозиторий `C:\Lab\vektor` инициализирован (урок 85).
- Учётка `adm.student` с паролем `Lab#2026-vektor` — для доступа к API PVE01 (если решишь использовать провайдер Proxmox; в базовой лаборатории он не нужен).

### Снапшот

Снапшот `before-l2-099` на **WIN11-CL01** (рабочее место, где ты запускаешь Terraform) и на **PVE01** (если будешь пробовать провайдер Proxmox). Остальные ВМ в этой лаборатории не меняются, снапшот им не нужен.

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-099
vmrun -T ws snapshot "C:\Lab\vektor\VMs\PVE01\PVE01.vmx" before-l2-099
```

`[ПРОВЕРИТЬ]` точные имена `.vmx`-файлов в твоей раскладке `C:\Lab\vektor\VMs\`.

### Шаги

1. **На WIN11-CL01** открой PowerShell от `adm.student`, перейди в `C:\Lab\vektor\terraform`. Создай файл `main.tf`:

    ```hcl
    terraform {
      required_version = ">= 1.5"
      required_providers {
        local = {
          source  = "hashicorp/local"
          version = "~> 2.5"
        }
        null = {
          source  = "hashicorp/null"
          version = "~> 3.2"
        }
      }
    }

    provider "local" {}

    variable "dns_zone" {
      type        = string
      description = "DNS-зона стенда"
      default     = "corp.vektor.lab"
    }

    variable "hosts" {
      type = map(string)
      default = {
        "dc01"    = "10.10.10.10"
        "fs01"    = "10.10.10.20"
        "srv1c01" = "10.10.10.25"
        "ubu01"   = "10.10.10.30"
        "mon01"   = "10.10.10.40"
        "web01"   = "10.10.20.10"
      }
    }

    resource "local_file" "dns_zone" {
      filename = "${path.module}/out/${var.dns_zone}.zone"
      content  = join("\n", [for h, ip in var.hosts : "${h}.${var.dns_zone}. IN A ${ip}"])
    }

    output "zone_file" {
      value = local_file.dns_zone.filename
    }
    ```

    Ожидаемо: файл создан, `terraform fmt` не ругается.

2. **Инициализация.** Выполни `terraform init`. Ожидаемо: скачаны провайдеры `local` и `null`, создан `.terraform.lock.hcl`. Если интернета нет — `[ПРОВЕРИТЬ]` используй зеркало `TF_CLI_CONFIG_FILE` с `provider_installation { filesystem_mirror { ... } }`.

3. **Валидация и план.** `terraform validate` → `Success!`. Затем `terraform plan -out=tfplan`. Ожидаемо: `Plan: 1 to add, 0 to change, 0 to destroy.` В плане видно `+ local_file.dns_zone`.

4. **Применение.** `terraform apply tfplan`. Ожидаемо: `Apply complete! Resources: 1 added, 0 changed, 0 destroyed.` и вывод `zone_file = "./out/corp.vektor.lab.zone"`.

5. **Проверка результата.** Открой `C:\Lab\vektor\terraform\out\corp.vektor.lab.zone`. Ожидаемо: 6 строк вида `dc01.corp.vektor.lab. IN A 10.10.10.10`. Сверь с реальными записями на DC01 (`Get-DnsServerResourceRecord -ZoneName corp.vektor.lab` — команда из урока 34).

6. **Изменение через переменную.** Добавь в `var.hosts` строку `"astra01" = "10.10.10.31"`. Снова `terraform plan`. Ожидаемо: `~ update in-place` для `local_file.dns_zone` (провайдер `local` перезапишет файл). `apply` — файл обновился, 7 строк.

7. **Импорт «ручного» файла.** Создай руками `C:\Lab\vektor\terraform\out\manual.txt` с текстом `test`. Добавь в `main.tf`:

    ```hcl
    resource "local_file" "manual" {
      filename = "${path.module}/out/manual.txt"
      content  = "test"
    }
    ```

    Выполни `terraform import local_file.manual C:/Lab/vektor/terraform/out/manual.txt`. Ожидаемо: `Import successful!`. Затем `terraform plan` — `No changes.` (файл уже совпадает с конфигом).

8. **Модуль.** Создай папку `modules/zone` с `main.tf`:

    ```hcl
    variable "zone" { type = string }
    variable "records" { type = map(string) }

    resource "local_file" "zone" {
      filename = "${path.module}/../../out/${var.zone}.zone"
      content  = join("\n", [for h, ip in var.records : "${h}.${var.zone}. IN A ${ip}"])
    }

    output "path" { value = local_file.zone.filename }
    ```

    В корневом `main.tf` замени ресурс на вызов модуля:

    ```hcl
    module "zone" {
      source  = "./modules/zone"
      zone    = var.dns_zone
      records = var.hosts
    }
    ```

    `terraform init` (подтянет модуль), `terraform plan`. Ожидаемо: `~ update in-place` или `No changes` — в зависимости от того, совпадает ли путь. Если Terraform предлагает `-/+ replace` — значит, изменился `filename`, посмотри внимательно.

9. **Удаление ресурса.** Убери из `main.tf` блок `resource "local_file" "manual"`. `terraform plan` → `- destroy` для `local_file.manual`. `apply` → файл `manual.txt` удалён. Ожидаемо: `Destroy complete! Resources: 1 destroyed.`

10. **Журнал.** Запиши в `C:\Lab\vektor\stand-log.md`: «L2-99: Terraform установлен на WIN11-CL01, создана папка `C:\Lab\vektor\terraform`, сгенерирован `out/corp.vektor.lab.zone` (7 записей), модуль `modules/zone`, state локальный». Закоммить в Git.

### Проверка

- [ ] `terraform version` показывает версию ≥ 1.5.
- [ ] `terraform validate` → `Success!`.
- [ ] `terraform state list` содержит `local_file.dns_zone` (или `module.zone.local_file.zone`).
- [ ] Файл `out/corp.vektor.lab.zone` содержит 7 строк после шага 6.
- [ ] `terraform output zone_file` печатает путь.
- [ ] `terraform plan` после шага 9 → `No changes.`
- [ ] Запись в `stand-log.md` сделана, коммит в Git есть.

### Сломай и почини

**Заявка.** Пользователь: Иван Иванов (WIN11-CL01). ВМ: WIN11-CL01. Что написал: «После твоих вчерашних экспериментов с Terraform папка `C:\Lab\vektor\terraform\out` пустая, а `terraform plan` пишет, что всё создано. Я думал, ты файл зоны для DC01 готовишь — а его нет». Срочность: Средняя.

**Как воспроизвести поломку.** На WIN11-CL01 в `C:\Lab\vektor\terraform`:

```powershell
Remove-Item .\out\corp.vektor.lab.zone
terraform plan
```

Ожидаемо: `No changes. Your infrastructure matches the configuration.` — Terraform «верит» state, что файл есть, и не проверяет реальную ФС у провайдера `local` (провайдер `local` не перечитывает файл на каждом plan, если не настроен `file_permission`/`sensitive_content` — `[ПРОВЕРИТЬ поведение в твоей версии]`).

**Диагностика.**

1. `terraform state show local_file.dns_zone` — видно, что state считает файл существующим.
2. `Test-Path .\out\corp.vektor.lab.zone` → `False`. Расхождение state и реальности.
3. `terraform plan -refresh=true` (по умолчанию и так true) — если провайдер не заметил, значит, он не проверяет ФС. Это нормальное поведение для `local_file`: он управляет содержимым, но не «сторожит» файл.

**Решение.** Убрать ресурс из state и пересоздать:

```powershell
terraform state rm local_file.dns_zone
terraform apply
```

Ожидаемо: `1 added`. Файл восстановлен. Если ресурс в модуле — `terraform state rm module.zone.local_file.zone`.

**Ответ пользователю.** «Файл зоны восстановлен, `terraform plan` показывает `No changes`, содержимое совпадает с записями на DC01. Причина: state Terraform хранит «что должно быть», но не сторожит файл на диске — если файл удалить руками, Terraform об этом не узнает. Впредь такие файлы генерируем только через `apply`, руками не трогаем».

**Закрытие заявки.** Категория «Изменения конфигурации», решение — «state rm + apply», ссылка на runbook «Terraform: восстановление ресурса из state».

### Что изменилось на стенде

- На WIN11-CL01 установлен Terraform (версия ≥ 1.5).
- Создана папка `C:\Lab\vektor\terraform` с `main.tf`, `modules/zone/main.tf`, `.terraform.lock.hcl`, `terraform.tfstate` (локальный).
- Сгенерирован файл `C:\Lab\vektor\terraform\out\corp.vektor.lab.zone` (7 записей A).
- В `stand-log.md` добавлена запись L2-99, коммит в Git.
- ВМ, роли, адреса, учётки не менялись.

### Откат

```powershell
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-099
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\PVE01\PVE01.vmx" before-l2-099
```

Если снапшот не нужен — просто удали `C:\Lab\vektor\terraform` и откати коммит в Git (`git revert <hash>`).

## 6. Ошибки новичков и безопасность

1. **Коммит `terraform.tfstate` в Git.** → В state лежат пароли, ключи, приватные IP, иногда токены провайдеров. → State храни в удалённом backend с шифрованием, в Git — только `.tf` и `.terraform.lock.hcl`. Добавь `*.tfstate*` в `.gitignore`.
2. **`terraform apply` без `plan`.** → Применишь не то, что ожидал, особенно при `-/+ replace` (пересоздание ВМ = потеря данных). → Всегда `plan -out=tfplan` и читай diff глазами.
3. **Ручные правки «поверх» Terraform.** → Следующий `apply` откатит твои правки или сломает state. → Всё, что управляется Terraform, меняй только через Terraform. Ручное — через `import` или `state rm`.
4. **`terraform destroy` в проде без `-target`.** → Снесёт всё, что в state. → На стенде — ок, в проде — только через CI с подтверждением и бэкапом state.
5. **Потеря state.** → Terraform не знает, что создано, и создаст дубли. → Бэкап state перед каждым `apply` в проде, версионирование в backend.
6. **Игнорирование lock-файла.** → У коллег разные версии провайдеров, «у меня работает, у тебя нет». → Коммить `.terraform.lock.hcl`.
7. **Секреты в `.tf`-файлах.** → Пароль `Lab#2026-vektor` в открытом виде в Git. → Переменные через `TF_VAR_*`, `vault`, `sops` (урок 76).

**Безопасность.** В боевой среде нельзя: запускать `apply` с ноутбука без ревью, хранить state в открытом S3-бакете, давать провайдеру токен с правами `admin` на весь аккаунт. Правильно: state в защищённом backend, `apply` только из CI (урок 98), принцип наименьших привилегий для сервисной учётки провайдера, обязательный `plan` в pull request.

## 7. Вопросы на собеседовании

**Вопрос 1. «Что такое Terraform state и почему его нельзя терять?»**

Ответ: «State — это JSON-файл, где Terraform хранит соответствие между ресурсами в конфиге и реальными объектами в инфраструктуре, плюс их последние атрибуты. Без state Terraform не знает, что уже создано, и при следующем `apply` попытается создать всё заново — получатся дубли. Ещё в state могут быть чувствительные данные, поэтому его хранят в защищённом удалённом backend с блокировкой, а не в Git».

Что хочет услышать интервьюер: понимание, что state — это «память» Terraform, а не просто кэш; что его бэкапят и не коммитят.

Красный флаг: «state можно удалить, Terraform сам разберётся» или «state — это просто лог».

**Вопрос 2. «Чем Terraform отличается от Ansible?»**

Ответ: «Terraform — про *создание* инфраструктуры: ВМ, сети, DNS, балансировщики. Он декларативный и хранит state. Ansible — про *настройку* того, что уже есть: пакеты, конфиги, пользователи. Он тоже декларативный, но без state, идемпотентность достигается за счёт модулей. На практике их часто используют вместе: Terraform создал ВМ, Ansible её настроил».

Что хочет услышать: чёткое разделение «provisioning vs configuration management».

Красный флаг: «Terraform заменяет Ansible» или «Ansible тоже хранит state».

**Вопрос 3. «Что такое провайдер в Terraform и как он устанавливается?»**

Ответ: «Провайдер — это плагин, который умеет говорить с API конкретной системы: VMware, Proxmox, AWS, DNS, локальная ФС. Он указывается в блоке `required_providers` с источником и версией, а `terraform init` скачивает его из Terraform Registry в папку `.terraform` и фиксирует версию в `.terraform.lock.hcl`. Версии провайдеров коммитят, чтобы у всей команды было одинаковое поведение».

Что хочет услышать: понимание, что провайдер — отдельный бинарник, а не часть Terraform; что версии фиксируются.

Красный флаг: «Провайдер — это облако» или «Terraform сам знает все API».

**Вопрос 4. «Зачем нужны модули и что в них передают?»**

Ответ: «Модуль — это папка с `.tf`-файлами, которую вызывают из корневого конфига с параметрами. Он позволяет не копировать один и тот же код для 10 ВМ или 5 зон DNS. Внутрь передают переменные (`variable`), наружу — `output`. Модули бывают локальные (`./modules/zone`) и из Registry. Главное — не делать модуль «на всё», иначе он превращается в нечитаемый монолит».

Что хочет услышать: понимание входов/выходов и переиспользования.

Красный флаг: «Модуль — это просто файл» или «модули не нужны, копирую код».

**Вопрос 5. «Как в командной работе избежать конфликтов при `apply`?»**

Ответ: «State хранят в удалённом backend с блокировкой (S3 + DynamoDB, GitLab, Terraform Cloud). Пока один инженер делает `apply`, второй получает ошибку блокировки и ждёт. Плюс `apply` запускают только из CI после ревью `plan` в pull request, а не с ноутбуков. На стенде я один, но принцип тот же: state — общий ресурс, его нельзя править руками».

Что хочет услышать: понимание блокировки state и роли CI.

Красный флаг: «Каждый хранит свой state» или «блокировка не нужна, мы редко меняем».

## 8. Источники (официальная документация)

- **HashiCorp Developer** (developer.hashicorp.com) — раздел «Terraform» → «Terraform Language» → «Configuration Language». Поиск: `terraform configuration language`.
- **HashiCorp Developer** — «Terraform» → «State» → «Purpose of Terraform state» и «Remote state». Поиск: `terraform state purpose remote backend`.
- **HashiCorp Developer** — «Terraform» → «Modules» → «Build and use modules». Поиск: `terraform modules build use`.
- **Terraform Registry** (registry.terraform.io) — страницы провайдеров `hashicorp/local` и `hashicorp/null`. Поиск: `terraform registry hashicorp local provider`.
- **HashiCorp Developer** — «Terraform» → «CLI» → «Commands» (`init`, `plan`, `apply`, `import`, `state`). Поиск: `terraform cli commands init plan apply`.
- Условия лицензии BSL и доступность зеркал из РФ — `[ПРОВЕРИТЬ]` на сайте HashiCorp и в документации твоего дистрибутива.
