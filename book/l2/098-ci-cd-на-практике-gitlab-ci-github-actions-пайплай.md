# CI/CD на практике: GitLab CI / GitHub Actions, пайплайн сборки и деплоя

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, номер 98-04. От: Сидоров Алексей, склад. ВМ: WIN11-CL01. Текст: «Иван Иванов ушёл в отпуск, а на его машине после ваших обновлений не открывается сайт склада — пишет 502. Мне срочно нужен отчёт по отгрузкам, а сайт лежит. Срочность: высокая». Приписка от вас же в комментарии: «Сайт склада — это WEB01 в DMZ, статика nginx. Вчера вечером я заливал туда новую версию страницы через WinSCP, вручную, и, кажется, что-то перепутал».

Вот это «вручную через WinSCP» — и есть та боль, из-за которой существует CI/CD. Каждый раз, когда кто-то копирует файлы руками, он может скопировать не туда, не то, не в том порядке, забыть перезапустить сервис, забыть про откат. CI/CD (Continuous Integration / Continuous Delivery — непрерывная интеграция и непрерывная доставка) — это способ сказать машине: «вот репозиторий, вот что в нём должно происходить при каждом изменении, сделай это одинаково и предсказуемо». Вы уже прошли Git (L1 №77–81 и L2 №85), Ansible (L2 №86), контейнеры (L2 №96) и Kubernetes (L2 №97). CI/CD — это клей, который соединяет всё это в один конвейер: разработчик пушит код → пайплайн собирает артефакт → пайплайн прогоняет тесты → пайплайн деплоит на сервер → вы получаете уведомление. После этой главы вы сможете написать минимальный пайплайн в GitHub Actions и в GitLab CI, объяснить разницу между CI и CD, развернуть статику на WEB01 через пайплайн и диагностировать типовые падения.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

CI/CD — это не программа, это практика, реализуемая «раннером» (runner) — агентом, который забирает задание из очереди и выполняет его на своей машине. У любого CI/CD-сервиса есть три части: **репозиторий** (где лежит код и файл-описание пайплайна), **сервер/контроллер** (принимает вебхук от Git-сервера, ставит задачу в очередь, показывает статус), **раннер** (исполняет шаги в изолированном окружении и возвращает результат).

```text
Разработчик/админ
      │ git push
      ▼
Git-сервер (GitHub / GitLab)
      │ webhook (HTTPS, POST, JSON)
      ▼
CI-контроллер (GitHub Actions / GitLab CI)
      │ ставит job в очередь
      ▼
Runner (агент)
      │ клонирует репозиторий, выполняет шаги
      ▼
Артефакт / деплой на целевой сервер (WEB01)
      │
      ▼
Уведомление (email, чат, статус в UI)
```

Ключевые понятия, которые надо знать наизусть:

- **Pipeline** — весь конвейер от пуша до деплоя. Состоит из **stages** (этапов: build → test → deploy).
- **Job** — одна задача внутри этапа (например, «собрать артефакт»). Job'ы одного этапа идут параллельно, этапы — последовательно.
- **Runner** — исполнитель. В GitHub Actions это «runner» (хостед или self-hosted), в GitLab CI — «GitLab Runner» (регистрируется на вашем сервере).
- **Artifact** — результат job'а, который передаётся в следующий этап (собранный файл, docker-образ, отчёт).
- **Trigger** — событие, запускающее пайплайн: `push`, `pull_request`, `tag`, расписание, ручной запуск.
- **Environment** — целевая среда (staging, production), к которой привязан деплой.

Файлы-описания: в GitHub Actions — `.github/workflows/<имя>.yml`, в GitLab CI — `.gitlab-ci.yml` в корне репозитория. Оба — YAML. Оба используют концепцию «секретов» (переменные, которые не видны в логах).

Порты и протоколы, которые вам встретятся: Git по SSH — TCP/22, Git по HTTPS — TCP/443, GitLab — TCP/80/443, вебхук от Git-сервера к CI — исходящий HTTPS, деплой по SSH на WEB01 — TCP/22. Всё это уже открыто на вашем стенде.

## 3. Аналогия из жизни

CI/CD — это конвейер на заводе. Раньше деталь (файл) носил мастер от станка к станку в руках: мог уронить, перепутать, забыть нажать кнопку. Теперь между станками стоит лента: положил заготовку в начале — она сама проехала через фрезер, покраску, контроль качества и приехала на склад. Если на каком-то этапе брак — лента останавливается и загорается красная лампа, а не «мастер заметит через неделю». Ломается аналогия в одном: на заводе лента одна и та же, а в CI/CD раннер может быть чужим (хостед у GitHub) или своим (self-hosted у вас), и от этого сильно зависит, что вообще доступно внутри job'а.

## 4. Практика и команды

### 4.1. Посмотреть, что уже есть в репозитории

```bash
cd ~/vektor-site
git log --oneline -5
ls -la .github/workflows/ 2>/dev/null
ls -la .gitlab-ci.yml 2>/dev/null
```

`git log --oneline` — короткий список коммитов. `ls` с `2>/dev/null` — чтобы не сыпать ошибкой, если файла нет. Смотрим: есть ли уже описание пайплайна, какой формат используется.

### 4.2. Минимальный GitHub Actions workflow

```yaml
# .github/workflows/build.yml
name: build-and-deploy
on:
  push:
    branches: [ main ]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Show files
        run: ls -la
      - name: Build artifact
        run: tar czf site.tar.gz index.html assets/
      - uses: actions/upload-artifact@v4
        with:
          name: site
          path: site.tar.gz
```

`on.push.branches` — триггер только на пуш в `main`. `runs-on: ubuntu-latest` — хостед-раннер GitHub (в РФ доступность может быть нестабильной — `[ПРОВЕРИТЬ]`; легальная альтернатива — self-hosted runner на вашей ВМ или GitLab CE на своём сервере). `actions/checkout@v4` — стандартный шаг «склонировать репозиторий». `upload-artifact@v4` — сохранить артефакт для следующих job'ов и для скачивания из UI.

### 4.3. Минимальный GitLab CI

```yaml
# .gitlab-ci.yml
stages: [build, deploy]

build:
  stage: build
  image: alpine:3.20
  script:
    - apk add --no-cache tar
    - tar czf site.tar.gz index.html assets/
  artifacts:
    paths: [ site.tar.gz ]

deploy:
  stage: deploy
  image: alpine:3.20
  script:
    - apk add --no-cache openssh-client
    - echo "$SSH_KEY" > /tmp/k && chmod 600 /tmp/k
    - scp -i /tmp/k -o StrictHostKeyChecking=no site.tar.gz adm.student@10.10.20.10:/tmp/
  only: [ main ]
```

`stages` — порядок этапов. `image` — docker-образ, в котором выполняется job (нужен GitLab Runner с docker-executor). `artifacts.paths` — что передать в следующий этап. `only: [main]` — деплой только с ветки `main`. `$SSH_KEY` — переменная из настроек проекта (Settings → CI/CD → Variables), помеченная как masked.

### 4.4. Локальная проверка YAML перед пушем

```bash
python3 -c "import yaml,sys; yaml.safe_load(open('.gitlab-ci.yml'))" && echo OK
```

Парсит YAML и падает с ошибкой, если отступы съехали. 90% «пайплайн не запустился» — это кривой YAML.

### 4.5. Проверить, что WEB01 доступен по SSH

```bash
ssh -o BatchMode=yes -o ConnectTimeout=5 adm.student@10.10.20.10 'hostname; uptime'
```

`BatchMode=yes` — не спрашивать пароль (для проверки ключа). `ConnectTimeout=5` — не висеть. Если ответа нет — деплой-этап упадёт именно здесь, и это первое, что надо проверять.

### 4.6. Ручной деплой «как раньше» — для сравнения

```bash
scp index.html adm.student@10.10.20.10:/var/www/sklad/
ssh adm.student@10.10.20.10 'sudo systemctl reload nginx'
```

Это то, что вы делали через WinSCP. Запомните эти две команды: пайплайн должен делать ровно то же самое, но без вас.

### 4.7. Запуск GitLab Runner (если ставите свой)

```bash
sudo apt install -y gitlab-runner
sudo gitlab-runner register
```

`register` интерактивно спросит URL GitLab, токен (из Settings → CI/CD → Runners), executor (выберите `shell` для простоты на стенде) и теги. На стенде `shell`-executor проще, но менее изолирован — в проде так не делают.

### 4.8. Посмотреть статус job'а из CLI

```bash
# GitHub CLI
gh run list --limit 5
gh run view <run-id> --log

# GitLab (если установлен glab)
glab ci status
```

`gh run list` — последние запуски, `gh run view --log` — полный лог. `glab` — аналог для GitLab. Если CLI нет — смотрите в веб-интерфейсе, вкладка Actions / CI/CD → Pipelines.

### 4.9. Проверить, что деплой реально доехал

```bash
curl -s http://10.10.20.10/ | head -5
curl -sI http://10.10.20.10/ | head -1
```

`curl -s` — тихо, без прогресса. `-I` — только заголовки. Смотрим код ответа (200 — ок, 502 — nginx не может достучаться до бэкенда, 404 — файла нет).

### 4.10. Откатить деплой

```bash
ssh adm.student@10.10.20.10 'sudo cp /var/www/sklad/index.html.bak /var/www/sklad/index.html && sudo systemctl reload nginx'
```

Правило: **перед каждым деплоем — бэкап**. В пайплайне это отдельный шаг `cp ... .bak` перед `scp`. Без этого откат — это «а у меня есть копия на ноутбуке?».

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L1 и L2 пройден целиком по хронологии. В частности: WEB01 (10.10.20.10, nginx, DMZ через GW01) существует с L2 №56; GIT01 (10.10.10.50, GitLab CE + runner) — с DevOps №17; UBU01 (10.10.10.30) с Docker и Ansible; WIN11-CL01 — рабочее место, с которого вы работаете.
- Домен `corp.vektor.lab` работает, учётка `adm.student` — доменный админ.
- На WEB01 в `/var/www/sklad/` лежит статика сайта склада (index.html + assets/), nginx отдаёт её на 80-м порту.
- На GIT01 заведён проект `vektor/sklad-site`, у `adm.student` есть права Maintainer.
- SSH-ключ `adm.student` с WIN11-CL01 уже настроен на WEB01 (из L2 №71).

### Снапшот

На хосте, в PowerShell:

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\WEB01\WEB01.vmx" before-l2-098
vmrun -T ws snapshot "C:\Lab\vektor\VMs\GIT01\GIT01.vmx" before-l2-098
```

WIN11-CL01 зашифрована (vTPM), поэтому для неё:

```powershell
vmrun -T ws -vp "Lab#2026-vektor" snapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-098
```

Проверка: `vmrun -T ws listSnapshots "C:\Lab\vektor\VMs\WEB01\WEB01.vmx"` — в списке должен быть `before-l2-098`.

### Шаги

1. **На WIN11-CL01** откройте PowerShell, перейдите в рабочую папку и склонируйте проект с GIT01:

    ```powershell
    cd C:\Lab\vektor
    git clone http://10.10.10.50/vektor/sklad-site.git
    cd sklad-site
    git status
    ```

    Ожидаемо: `On branch main`, `nothing to commit, working tree clean`.

2. **На WIN11-CL01** создайте файл `.gitlab-ci.yml` в корне проекта:

    ```yaml
    stages: [build, deploy]

    build:
      stage: build
      image: alpine:3.20
      script:
        - apk add --no-cache tar
        - tar czf site.tar.gz index.html assets/
      artifacts:
        paths: [ site.tar.gz ]

    deploy:
      stage: deploy
      image: alpine:3.20
      script:
        - apk add --no-cache openssh-client
        - echo "$SSH_KEY" > /tmp/k && chmod 600 /tmp/k
        - scp -i /tmp/k -o StrictHostKeyChecking=no site.tar.gz adm.student@10.10.20.10:/tmp/
        - ssh -i /tmp/k -o StrictHostKeyChecking=no adm.student@10.10.20.10 "sudo cp /var/www/sklad/index.html /var/www/sklad/index.html.bak && sudo tar xzf /tmp/site.tar.gz -C /var/www/sklad/ && sudo systemctl reload nginx"
      only: [ main ]
    ```

    Ожидаемо: файл создан, `git status` показывает `Untracked files: .gitlab-ci.yml`.

3. **На WIN11-CL01** проверьте YAML локально (если на машине есть Python; если нет — пропустите, GitLab всё равно проверит):

    ```powershell
    python -c "import yaml; yaml.safe_load(open('.gitlab-ci.yml'))" ; echo $LASTEXITCODE
    ```

    Ожидаемо: `0` — синтаксис ок.

4. **На GIT01** (через браузер с WIN11-CL01, `http://10.10.10.50/vektor/sklad-site`) заведите переменную: Settings → CI/CD → Variables → Add variable. Key: `SSH_KEY`, Type: File, Value: приватный ключ `adm.student` (тот, что уже работает на WEB01), Flags: Masked, Protected — снять. Ожидаемо: переменная в списке, значение скрыто.

5. **На WIN11-CL01** закоммитьте и запушьте:

    ```powershell
    git add .gitlab-ci.yml
    git commit -m "ci: add build and deploy pipeline"
    git push origin main
    ```

    Ожидаемо: `main -> main`, в выводе ссылка на merge request или просто успешный пуш.

6. **На GIT01** откройте CI/CD → Pipelines. Ожидаемо: новый пайплайн в статусе `running`, затем `passed`. В job'е `build` в логах видно `tar czf site.tar.gz ...`, в артефактах — `site.tar.gz`. В job'е `deploy` — `scp` и `ssh` без ошибок.

7. **На WIN11-CL01** проверьте, что сайт реально обновился:

    ```powershell
    curl.exe -sI http://10.10.20.10/ | Select-Object -First 1
    curl.exe -s http://10.10.20.10/ | Select-Object -First 3
    ```

    Ожидаемо: `HTTP/1.1 200 OK` и первые строки HTML из свежего коммита.

8. **На WEB01** (через SSH с WIN11-CL01) убедитесь, что бэкап создан:

    ```bash
    ssh adm.student@10.10.20.10 'ls -la /var/www/sklad/index.html.bak'
    ```

    Ожидаемо: файл есть, время создания — только что.

9. **На WIN11-CL01** сделайте «плохой» коммит — специально сломайте YAML (уберите отступ у `script:` в job'е `build`), запушьте, посмотрите, что пайплайн упал на этапе валидации, и верните как было:

    ```powershell
    git revert HEAD --no-edit
    git push origin main
    ```

    Ожидаемо: первый пайплайн — `failed` с сообщением вида `jobs:build:script config should be a string or a nested array of strings` (формулировка примерная), второй — `passed`.

10. **На WIN11-CL01** запишите в `C:\Lab\vektor\stand-log.md` строку: «L2 №98: на GIT01 добавлен пайплайн `.gitlab-ci.yml` в проект `vektor/sklad-site`; переменная `SSH_KEY` (File, masked); деплой на WEB01 через scp+ssh; бэкап `index.html.bak` перед каждым деплоем».

### Проверка

- [ ] Снапшоты `before-l2-098` есть на WEB01, GIT01, WIN11-CL01.
- [ ] `.gitlab-ci.yml` в репозитории, YAML валиден.
- [ ] Переменная `SSH_KEY` создана в GitLab, masked.
- [ ] Пайплайн зелёный, оба этапа (`build`, `deploy`) прошли.
- [ ] `curl -I http://10.10.20.10/` возвращает 200.
- [ ] На WEB01 есть `/var/www/sklad/index.html.bak`.
- [ ] Сломанный YAML даёт `failed` на этапе валидации, а не «тихо ничего не делает».
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка.** Пользователь: Сидоров Алексей (склад). ВМ: WIN11-CL01. Что написал: «Сайт склада открывается, но страница старая — вчерашняя. Иван говорил, что вы залили новую версию с новым отчётом, а её нет. Срочность: средняя».

**Как воспроизвести поломку.** На WIN11-CL01 в репозитории `sklad-site` поменяйте `index.html` (добавьте строку `<!-- v2 -->`), закоммитьте, запушьте. Пайплайн запустится, но упадёт на этапе `deploy` — например, потому что вы «случайно» удалили переменную `SSH_KEY` из настроек проекта (Settings → CI/CD → Variables → Delete). Симптом для пользователя: сайт отвечает 200, но контент старый — потому что `scp` не выполнился, а nginx продолжает отдавать предыдущий файл.

**Диагностика.**

1. На GIT01: CI/CD → Pipelines → последний запуск. Видим `deploy` в статусе `failed`, лог заканчивается на `echo "$SSH_KEY" > /tmp/k` — пустой файл, `scp` падает с `Permission denied (publickey)`.
2. Проверяем переменные: Settings → CI/CD → Variables — `SSH_KEY` отсутствует. Корневая причина найдена.
3. На WEB01 проверяем, что файл действительно старый: `ssh adm.student@10.10.20.10 'ls -la /var/www/sklad/index.html'` — время создания вчерашнее. Подтверждает: деплой не доехал.

**Решение.** Восстановить переменную `SSH_KEY` (Type: File, Masked, значение — приватный ключ `adm.student`), перезапустить пайплайн (CI/CD → Pipelines → Retry). Убедиться, что `deploy` зелёный, `curl -s http://10.10.20.10/ | Select-String 'v2'` находит маркер.

**Ответ пользователю.** «Алексей, проблема была в пайплайне деплоя: пропала переменная с ключом, из-за этого новая версия страницы не доехала до сервера. Восстановил, перезапустил, страница обновилась. Проверьте, пожалуйста, отчёт по отгрузкам — должен быть на месте. Если что-то ещё не так — пишите».

**Закрытие заявки.** Категория: CI/CD → деплой. Решение: восстановлена переменная `SSH_KEY`, пайплайн перезапущен. Профилактика: добавить в пайплайн шаг проверки `curl -sI http://10.10.20.10/ | grep 200` после деплоя, чтобы падение было видно сразу, а не через сутки. Запись в `stand-log.md`.

### Что изменилось на стенде

- GIT01: в проекте `vektor/sklad-site` появился файл `.gitlab-ci.yml`; в настройках проекта — переменная `SSH_KEY` (File, masked).
- WEB01: в `/var/www/sklad/` появился файл `index.html.bak` (создаётся пайплайном перед каждым деплоем); содержимое `index.html` обновлено через пайплайн.
- WIN11-CL01: локальная копия репозитория в `C:\Lab\vektor\sklad-site`.
- `C:\Lab\vektor\stand-log.md`: запись о пайплайне и переменной.
- Новых ВМ, ролей, учёток и адресов не появилось.

### Откат

На хосте, в PowerShell:

```powershell
vmrun -T ws stop "C:\Lab\vektor\VMs\WEB01\WEB01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\WEB01\WEB01.vmx" before-l2-098
vmrun -T ws start "C:\Lab\vektor\VMs\WEB01\WEB01.vmx"

vmrun -T ws stop "C:\Lab\vektor\VMs\GIT01\GIT01.vmx" hard
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\GIT01\GIT01.vmx" before-l2-098
vmrun -T ws start "C:\Lab\vektor\VMs\GIT01\GIT01.vmx"

vmrun -T ws -vp "Lab#2026-vektor" stop "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" hard
vmrun -T ws -vp "Lab#2026-vektor" revertToSnapshot "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx" before-l2-098
vmrun -T ws -vp "Lab#2026-vektor" start "C:\Lab\vektor\VMs\WIN11-CL01\WIN11-CL01.vmx"
```

После откатa локальную папку `C:\Lab\vektor\sklad-site` удалите вручную — она на хосте, снапшот её не вернёт.

## 6. Ошибки новичков и безопасность

1. **Ошибка:** хранить приватный SSH-ключ в репозитории или в открытом виде в переменной без маскировки. **К чему приводит:** ключ утекает в логи, в историю Git, в артефакты; любой, у кого есть доступ к репозиторию, получает доступ к серверу. **Как правильно:** переменные только через Settings → CI/CD → Variables с флагом Masked; ключи — отдельные, только для деплоя, с ограниченными правами на сервере.
2. **Ошибка:** деплой без бэкапа предыдущей версии. **К чему приводит:** откат невозможен, «а у меня была копия на ноутбуке» — не считается. **Как правильно:** шаг `cp ... .bak` перед каждым `scp`/`tar x`, либо деплой в новый каталог с переключением симлинка.
3. **Ошибка:** `StrictHostKeyChecking=no` в проде. **К чему приводит:** MITM-атака на деплой, подмена сервера. **Как правильно:** на стенде допустимо, в проде — `known_hosts` с зафиксированным fingerprint сервера.
4. **Ошибка:** деплой с любой ветки (`only` не указан). **К чему приводит:** случайный пуш в feature-ветку уезжает в прод. **Как правильно:** `only: [main]` или `rules: - if: $CI_COMMIT_BRANCH == "main"`.
5. **Ошибка:** `shell`-executor раннера на том же сервере, что и прод. **К чему приводит:** job получает доступ ко всей файловой системе сервера, компрометация пайплайна = компрометация сервера. **Как правильно:** docker-executor или отдельная ВМ-раннер.
6. **Ошибка:** секреты в логах (`echo $SSH_KEY`). **К чему приводит:** утечка в лог, который видят все с доступом к проекту. **Как правильно:** никогда не печатать секреты; если нужно отладить — печатать только длину или хеш.
7. **Ошибка:** «пайплайн зелёный — значит, работает». **К чему приводит:** деплой прошёл, но nginx не перезагрузился, или файл лёг не туда. **Как правильно:** финальный шаг — smoke-тест (`curl -sI` с проверкой кода 200).

**Безопасность.** В боевой среде нельзя: давать пайплайну прод-доступ без ревью (merge request + approve), запускать пайплайн из форков с доступом к секретам (в GitHub Actions это `pull_request_target` — отдельная ловушка), хранить секреты в `.gitlab-ci.yml` или в workflow-файле. Всё, что делает пайплайн, должно быть воспроизводимо и логируемо; «ручной запуск с ноутбука» — это не CI/CD, это тот же WinSCP, только с другой стороны.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем CI отличается от CD?**
Как задают: «Объясните разницу между continuous integration и continuous delivery/deployment».
Ответ: CI — это практика, при которой каждый пуш в общую ветку автоматически собирается и прогоняется через тесты; цель — как можно раньше поймать конфликты и регрессии. CD (delivery) — это когда артефакт после CI автоматически готов к деплою, но деплой в прод требует ручного подтверждения. CD (deployment) — когда и деплой в прод автоматический. На стенде у меня пайплайн в GitLab CI: этап `build` собирает `site.tar.gz`, этап `deploy` раскатывает на WEB01 — это ближе к continuous deployment, потому что ручного подтверждения нет, но только для ветки `main`.
Что хочет услышать интервьюер: чёткое разделение трёх понятий, понимание, что delivery ≠ deployment.
Красный флаг: «CI — это Jenkins, CD — это GitLab».

**Вопрос 2. Что такое runner и какие они бывают?**
Как задают: «Где выполняется job в GitLab CI / GitHub Actions?»
Ответ: runner — это агент, который забирает job из очереди и выполняет его. Бывают hosted (у GitHub — `ubuntu-latest` и другие, у GitLab — shared runners) и self-hosted (свой сервер, зарегистрированный в проекте или группе). Executor'ы: `shell` (job выполняется прямо на хосте раннера), `docker` (в контейнере), `kubernetes` (в поде). На стенде я ставил GitLab Runner с `shell`-executor'ом для простоты, но понимаю, что в проде так нельзя — нет изоляции.
Что хочет услышать интервьюер: понимание, что runner — отдельная сущность, и что изоляция важна.
Красный флаг: «Runner — это часть GitLab, отдельно не ставится».

**Вопрос 3. Как вы храните секреты в пайплайне?**
Как задают: «Разработчик закоммитил пароль в `.gitlab-ci.yml`. Что делать?»
Ответ: во-первых, немедленно ротировать пароль — он уже в истории Git. Во-вторых, вычистить историю (`git filter-repo` или BFG) и force-push, предупредив команду. В-третьих, перевести секрет в переменные CI/CD с флагом Masked (GitLab) или в GitHub Secrets, а лучше — во внешний vault (HashiCorp Vault, Yandex Lockbox — `[ПРОВЕРИТЬ]` актуальность). В-четвёртых, добавить pre-commit hook или secret scanning (GitLab Secret Detection, GitHub secret scanning), чтобы не повторилось.
Что хочет услышать интервьюер: порядок действий «ротация → очистка → перенос → профилактика», а не «просто удалю файл».
Красный флаг: «Удалю коммит и всё».

**Вопрос 4. Пайплайн упал на этапе deploy. Ваши действия?**
Как задают: «Покажите, как вы диагностируете упавший пайплайн».
Ответ: открываю лог job'а, смотрю последнюю успешную команду и первую упавшую. Типовые причины: секрет не задан или истёк, SSH-ключ не тот, целевой сервер недоступен, диск заполнен, nginx не перезагрузился. Проверяю по порядку: доступность сервера (`ssh -o ConnectTimeout=5`), наличие переменной, права на каталог, `systemctl status nginx` на цели. Если пайплайн «зелёный», а сайт старый — проверяю smoke-тест (`curl -sI`), потому что зелёный пайплайн не гарантирует, что изменения доехали.
Что хочет услышать интервьюер: системный подход, а не «перезапущу и посмотрю».
Красный флаг: «Перезапущу пайплайн, вдруг пройдёт».

**Вопрос 5. Зачем нужен smoke-тест после деплоя?**
Как задают: «Пайплайн зелёный, а пользователи жалуются. Как так?»
Ответ: пайплайн проверяет, что команды выполнились без ошибок, но не проверяет, что система работает. `scp` мог пройти, а nginx — не перезагрузиться; файл мог лечь не в тот каталог; конфиг мог быть синтаксически валиден, но семантически сломан. Smoke-тест — минимальная проверка «жив ли сервис»: `curl -sI http://10.10.20.10/ | grep 200`, проверка ключевого маркера в HTML, проверка, что процесс nginx запущен. Если smoke-тест падает — пайплайн красный, и это правильно: лучше откатить автоматически, чем ждать заявку от Сидорова.
Что хочет услышать интервьюер: понимание разницы между «команда выполнилась» и «сервис работает».
Красный флаг: «Зелёный пайплайн = всё хорошо».

## 8. Источники (официальная документация)

- GitHub Docs, домен `docs.github.com`, раздел «Actions» → «Quickstart» и «Workflow syntax for GitHub Actions». Поиск: `github actions workflow syntax`.
- GitLab Docs, домен `docs.gitlab.com`, раздел «CI/CD» → «Quick start» и «`.gitlab-ci.yml` reference». Поиск: `gitlab ci yml reference`.
- GitLab Docs, раздел «CI/CD» → «Runners» → «Registering runners». Поиск: `gitlab runner register`.
- GitHub Docs, раздел «Actions» → «Security hardening for GitHub Actions». Поиск: `github actions security hardening`.
- GitLab Docs, раздел «CI/CD» → «Variables» → «Mask a variable». Поиск: `gitlab ci masked variable`.
- Ansible Documentation, домен `docs.ansible.com`, раздел «Using Ansible in CI/CD» `[ПРОВЕРИТЬ точное название раздела]`. Поиск: `ansible ci cd pipeline`.
- Docker Documentation, домен `docs.docker.com`, раздел «CI/CD» → «Build and push». Поиск: `docker build push ci`.
- Nginx Documentation, домен `nginx.org`, раздел «Beginner's Guide» → «Serving Static Content». Поиск: `nginx serve static content`.
