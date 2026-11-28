# Контейнеры: Docker глубже — образы, сети, тома, docker-compose, registries

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`:

> **Пользователь:** Сидоров Алексей (склад), через дежурного L1.
> **ВМ:** UBU01.
> **Что написал:** «На UBU01 в контейнере с тестовым веб-приложением пропали данные — после перезапуска контейнера все загруженные файлы исчезли. Плюс из соседнего контейнера не пингуется по имени. Помогите, у нас на этом тестовом стенде демонстрация для склада завтра».
> **Срочность:** средняя.

С Docker ты уже встречался в L1 №82 — поставил Docker Engine на UBU01 и запустил пару контейнеров. Но там ты работал как пользователь: `docker run`, `docker ps`, `docker stop`. На L2 ты уже отвечаешь за сервисы, которые в контейнерах живут, и за то, чтобы данные не терялись, сети работали предсказуемо, а образы собирались воспроизводимо. В этой главе ты разберёшься, как устроены слои образа и почему «пересобрал — а размер вырос втрое», как работают bridge-сети и почему два контейнера не видят друг друга по имени, как устроены тома и bind-mount и почему данные «исчезают» после `docker rm`, как описать многоконтейнерное приложение в `docker-compose.yml` и как выложить образ в реестр (registry) — свой или публичный. После главы ты сможешь по симптомам «данные пропали», «контейнер не видит сеть», «образ раздулся» находить корневую причину и чинить, а не перезапускать наугад.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Docker — это надстройка над возможностями ядра Linux: namespaces (изоляция: PID, NET, MNT, UTS, IPC, USER) и cgroups (ограничение CPU/RAM/IO). Сам контейнер — это процесс на хосте, которому ядро «показывает» отдельное пространство имён. Никакой «мини-ОС» внутри нет: ядро одно, хостовое.

Схема того, что мы разбираем:

```text
   docker CLI  ──(unix socket /var/run/docker.sock)──►  dockerd (демон)
                                                          │
                          ┌───────────────────────────────┼───────────────────────────────┐
                          ▼                               ▼                               ▼
                    IMAGES (слои)                    NETWORKS                       VOLUMES
              ┌──────────────────┐            ┌──────────────────┐           ┌──────────────────┐
              │ layer N (rw)     │            │ bridge docker0   │           │ named volume     │
              │ layer 3 (ro)     │            │ 172.17.0.0/16    │           │ /var/lib/docker/ │
              │ layer 2 (ro)     │            │ user bridge      │           │   volumes/<name> │
              │ layer 1 (ro base)│            │ host / none      │           │ bind-mount (хост)│
              └──────────────────┘            └──────────────────┘           └──────────────────┘
                     ▲                                ▲                               ▲
                     │                                │                               │
              registry (pull/push)            DNS 127.0.0.11 внутри user-bridge   монтируется в контейнер
```

**Образ (image)** — набор read-only слоёв + метаданные (entrypoint, cmd, env, exposed ports). Каждая инструкция `Dockerfile` (`RUN`, `COPY`, `ADD`) создаёт новый слой. Слои кэшируются: если строка не изменилась — берётся из кэша. Отсюда правило «сначала то, что меняется редко».

**Контейнер** — тонкий read-write слой поверх образа. Удалил контейнер — слой ушёл, данные внутри — тоже.

**Сеть.** По умолчанию контейнер попадает в bridge `docker0` (обычно `172.17.0.0/16`). В user-defined bridge (созданной через `docker network create`) работает встроенный DNS по адресу `127.0.0.11` — контейнеры резолвят друг друга по имени. В дефолтном `docker0` DNS нет, только IP. Порты наружу публикуются через NAT (`-p host:container`).

**Тома.** Named volume — каталог в `/var/lib/docker/volumes/<name>/_data`, управляется Docker. Bind-mount — просто путь хоста, примонтированный в контейнер. Данные в томе переживают `docker rm`; данные в writable-слое — нет.

**Registry** — HTTP(S)-сервер с образами. Публичный — Docker Hub (`registry-1.docker.io`). Свой — `registry:2` (официальный образ). Аутентификация — Basic auth или токен. `docker login`, `docker push`, `docker pull`.

**docker-compose** — YAML-описание нескольких сервисов, сетей и томов. Один файл — одна команда `docker compose up -d`. Compose сам создаёт user-defined bridge с именем проекта и DNS между сервисами.

## 3. Аналогия из жизни

Представь заводской цех. **Образ** — это чертёж изделия и набор заготовок на складе: одинаковые, менять нельзя. **Контейнер** — конкретная единица, собранная по чертежу: её можно разобрать, но чертёж останется. **Слой** — этап сборки: если первый этап не менялся, его не переделывают (кэш). **Том** — сейф, который выкатывают из цеха вместе с содержимым, даже если саму единицу утилизировали. **Bind-mount** — сейф, который стоит не в цеху, а в соседнем здании: цех может сгореть, сейф останется, но и порядок в нём — не твоя забота. **Сеть bridge** — внутренний телефонный коммутатор цеха: по короткому номеру (имени) коллегу найти можно, но только внутри этого цеха. **Registry** — общий склад чертежей: любой цех может взять чертёж оттуда. Аналогия ломается, когда речь заходит о безопасности: в реальном цеху сейф защищён, а bind-mount по умолчанию даёт контейнеру те же права на файлы хоста, что и у пользователя, от которого запущен демон.

## 4. Практика и команды

Все команды — на UBU01, пользователь `adm.student`, через `sudo` там, где нужно (обычно Docker настроен так, что `adm.student` в группе `docker` — если нет, добавь `sudo` перед `docker`).

**1. Слои образа и размер.**
```bash
docker image history nginx:alpine
docker image inspect nginx:alpine --format '{{.Size}}'
```
`history` показывает слои и их размер. Смотри, какой слой «съел» больше всего — обычно это `RUN apt-get install ...` без очистки кэша. `inspect --format` даёт общий размер в байтах.

**2. Сборка с кэшем и без.**
```bash
docker build -t vektor/web:1.0 .
docker build --no-cache -t vektor/web:1.0 .
```
`-t` — тег `repo:version`. `--no-cache` — пересобрать все слои. Сравни время: если `--no-cache` в разы дольше, значит кэш работает и его стоит беречь (не менять первые строки Dockerfile без нужды).

**3. Список сетей и создание user-defined bridge.**
```bash
docker network ls
docker network create vektor-net
docker network inspect vektor-net --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}'
```
`network ls` покажет `bridge`, `host`, `none` и созданную `vektor-net`. `inspect` вернёт подсеть (примерно `172.18.0.0/16` — Docker выдаёт следующую свободную).

**4. Запуск двух контейнеров в одной сети и проверка DNS.**
```bash
docker run -d --name web1 --network vektor-net nginx:alpine
docker run --rm --network vektor-net alpine:3.20 sh -c "apk add --no-cache curl >/dev/null && curl -s -o /dev/null -w '%{http_code}\n' http://web1"
```
Ожидаемо: `200`. В `docker0` (без `--network`) тот же `curl http://web1` вернёт ошибку резолва — DNS там нет.

**5. Тома: named volume vs bind-mount.**
```bash
docker volume create vektor-data
docker run -d --name web2 --network vektor-net -v vektor-data:/usr/share/nginx/html nginx:alpine
docker run --rm -v vektor-data:/data alpine:3.20 sh -c "echo hello > /data/index.html"
docker exec web2 cat /usr/share/nginx/html/index.html
```
`-v имя:/путь` — named volume. `docker volume ls` покажет `vektor-data`. `docker volume inspect vektor-data` — реальный путь на хосте (`/var/lib/docker/volumes/vektor-data/_data`).

**6. Удаление контейнера и проверка, что данные живы.**
```bash
docker rm -f web2
docker run -d --name web3 --network vektor-net -v vektor-data:/usr/share/nginx/html nginx:alpine
docker exec web3 cat /usr/share/nginx/html/index.html
```
Файл `hello` на месте. А если бы ты писал в контейнер без `-v`, после `docker rm` файла бы не было.

**7. docker-compose: минимальный стек.**
```yaml
# /home/adm.student/compose/docker-compose.yml
services:
  web:
    image: nginx:alpine
    ports:
      - "8080:80"
    volumes:
      - vektor-data:/usr/share/nginx/html
    networks:
      - vektor-net
  probe:
    image: alpine:3.20
    command: sh -c "sleep 3600"
    networks:
      - vektor-net
volumes:
  vektor-data:
    external: true
networks:
  vektor-net:
    external: true
```
```bash
cd /home/adm.student/compose
docker compose up -d
docker compose ps
docker compose exec probe sh -c "apk add --no-cache curl >/dev/null && curl -s http://web"
```
`external: true` — использовать уже созданные том и сеть, а не создавать новые с префиксом проекта. `docker compose ps` покажет оба сервиса `running`.

**8. Свой registry и push.**
```bash
docker run -d --name registry -p 5000:5000 --restart unless-stopped registry:2
docker tag nginx:alpine 10.10.10.30:5000/vektor/nginx:alpine
docker push 10.10.10.30:5000/vektor/nginx:alpine
curl -s http://10.10.10.30:5000/v2/_catalog
```
`_catalog` вернёт JSON со списком репозиториев. По умолчанию `registry:2` работает по HTTP — Docker-демон на UBU01 должен разрешать insecure registry. Правка в `/etc/docker/daemon.json`:
```json
{ "insecure-registries": ["10.10.10.30:5000"] }
```
и `sudo systemctl restart docker`. В боевой среде так нельзя — только HTTPS с валидным сертификатом.

**9. Логи и ресурсы контейнера.**
```bash
docker logs --tail 50 web1
docker stats --no-stream
```
`logs` — stdout/stderr контейнера. `stats` — CPU, MEM, NET I/O. Полезно, когда «контейнер тормозит».

**10. Очистка.**
```bash
docker system df
docker image prune -f
docker volume prune -f
```
`system df` — сколько занимают образы, контейнеры, тома, кэш сборки. `prune` удаляет неиспользуемое. Осторожно с `volume prune`: удалит все тома, не привязанные к контейнерам.

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- UBU01 (10.10.10.30, Ubuntu Server 24.04) — работает, SSH доступен, `adm.student` в группе `docker` (проверь `id`).
- Docker Engine установлен (L1 №82). `docker version` отвечает.
- Сети и тома, созданные в разделе 4, можно пересоздать — лабораторная начинается с чистого листа по контейнерам.
- На хосте `C:\Lab\vektor\stand-log.md` открыт для записи.

### Снапшот

В VMware Workstation на UBU01: `VM` → `Snapshot` → `Take Snapshot`, имя `before-l2-096`. Других ВМ лабораторная не затрагивает.

### Шаги

1. **На UBU01, по SSH.** Убеждаемся, что Docker жив и группа настроена.
    ```bash
    docker version
    id
    ```
    Ожидаемо: `Server: Docker Engine` с версией, в `id` — группа `docker`.

2. **Чистим предыдущие артефакты раздела 4.**
    ```bash
    docker rm -f web1 web2 web3 registry probe 2>/dev/null
    docker compose -f /home/adm.student/compose/docker-compose.yml down 2>/dev/null
    docker network rm vektor-net 2>/dev/null
    docker volume rm vektor-data 2>/dev/null
    ```
    Ожидаемо: часть команд вернёт «No such ...» — это нормально.

3. **Собираем свой образ.** Создаём каталог и Dockerfile.
    ```bash
    mkdir -p /home/adm.student/build && cd /home/adm.student/build
    cat > Dockerfile <<'EOF'
    FROM alpine:3.20
    RUN apk add --no-cache curl
    COPY index.html /usr/share/nginx/html/index.html
    CMD ["sleep", "3600"]
    EOF
    echo "vektor-l2-096" > index.html
    docker build -t vektor/lab:1.0 .
    ```
    Ожидаемо: сборка проходит, в конце `Successfully tagged vektor/lab:1.0`.

4. **Смотрим слои.**
    ```bash
    docker image history vektor/lab:1.0
    ```
    Ожидаемо: 4–5 строк, у `RUN apk add` — заметный размер, у `COPY` — маленький.

5. **Создаём сеть и том.**
    ```bash
    docker network create vektor-net
    docker volume create vektor-data
    docker network inspect vektor-net --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}'
    ```
    Ожидаемо: подсеть вида `172.18.0.0/16` (или следующая свободная).

6. **Поднимаем два контейнера в сети.**
    ```bash
    docker run -d --name web1 --network vektor-net -v vektor-data:/data vektor/lab:1.0
    docker run -d --name probe --network vektor-net vektor/lab:1.0
    docker exec probe sh -c "curl -s -o /dev/null -w '%{http_code}\n' http://web1:5000 || true"
    ```
    Ожидаемо: `000` — потому что `web1` не слушает порт. Проверяем DNS иначе:
    ```bash
    docker exec probe getent hosts web1
    ```
    Ожидаемо: строка с IP `web1` в `172.18.0.x`. DNS работает.

7. **Проверяем, что том переживает удаление.**
    ```bash
    docker exec web1 sh -c "echo persist > /data/marker"
    docker rm -f web1
    docker run -d --name web1b --network vektor-net -v vektor-data:/data vektor/lab:1.0
    docker exec web1b cat /data/marker
    ```
    Ожидаемо: `persist`.

8. **Compose-стек.** Создаём файл.
    ```bash
    mkdir -p /home/adm.student/compose && cd /home/adm.student/compose
    cat > docker-compose.yml <<'EOF'
    services:
      web:
        image: nginx:alpine
        ports:
          - "8080:80"
        networks:
          - vektor-net
      probe:
        image: vektor/lab:1.0
        networks:
          - vektor-net
    networks:
      vektor-net:
        external: true
    EOF
    docker compose up -d
    docker compose ps
    ```
    Ожидаемо: два сервиса `running`, `web` слушает `0.0.0.0:8080`.

9. **Проверяем доступ с хоста и изнутри.**
    ```bash
    curl -s -o /dev/null -w '%{http_code}\n' http://10.10.10.30:8080
    docker compose exec probe sh -c "curl -s -o /dev/null -w '%{http_code}\n' http://web"
    ```
    Ожидаемо: `200` и `200`.

10. **Свой registry.**
    ```bash
    docker run -d --name registry -p 5000:5000 --restart unless-stopped registry:2
    docker tag vektor/lab:1.0 10.10.10.30:5000/vektor/lab:1.0
    ```
    Если push падает с `http: server gave HTTP response to HTTPS client` — добавь `10.10.10.30:5000` в `insecure-registries` в `/etc/docker/daemon.json` и `sudo systemctl restart docker`.
    ```bash
    docker push 10.10.10.30:5000/vektor/lab:1.0
    curl -s http://10.10.10.30:5000/v2/_catalog
    ```
    Ожидаемо: JSON `{"repositories":["vektor/lab"]}`.

11. **Записываем в журнал.** В `C:\Lab\vektor\stand-log.md` — что создано (сеть `vektor-net`, том `vektor-data`, образ `vektor/lab:1.0`, registry на `10.10.10.30:5000`, compose-проект в `/home/adm.student/compose`).

### Проверка

- [ ] `docker image history vektor/lab:1.0` показывает отдельные слои.
- [ ] `docker network inspect vektor-net` возвращает подсеть.
- [ ] `docker exec probe getent hosts web1` резолвит имя.
- [ ] После `docker rm` и пересоздания контейнера файл `/data/marker` на месте.
- [ ] `docker compose ps` — оба сервиса `running`.
- [ ] `curl http://10.10.10.30:8080` возвращает `200`.
- [ ] `curl http://10.10.10.30:5000/v2/_catalog` возвращает `vektor/lab`.
- [ ] Запись в `stand-log.md` сделана.

### Сломай и почини

**Заявка:**
> **Пользователь:** Сидоров Алексей (склад), через L1.
> **ВМ:** UBU01.
> **Что написал:** «Тестовое приложение на compose-стенде перестало открываться по `http://10.10.10.30:8080`. Вчера работало. Плюс из контейнера `probe` не пингуется `web` по имени. Демонстрация через час».
> **Срочность:** высокая.

**Как воспроизвести поломку** (на UBU01, от `adm.student`):
```bash
cd /home/adm.student/compose
docker compose down
docker network rm vektor-net
docker compose up -d
```
Что произойдёт: `docker compose up` упадёт с ошибкой вида `network vektor-net declared as external, but could not be found`. Если сеть пересоздать вручную с тем же именем, но контейнеры уже подняты в старой — DNS между ними не работает. Порт `8080` тоже не откроется, потому что `web` не стартовал.

**Диагностика по шагам:**
1. `docker compose ps` — пусто или `exited`. Значит, сервисы не поднялись.
2. `docker compose up -d` вручную — видим ошибку про `external network`.
3. `docker network ls` — сети `vektor-net` нет.
4. `docker ps -a` — старые контейнеры `web`/`probe` в статусе `exited` или отсутствуют.
5. `ss -ltnp | grep 8080` — порт не слушается, подтверждает, что `web` не работает.

**Решение:**
```bash
docker network create vektor-net
cd /home/adm.student/compose
docker compose up -d
docker compose ps
curl -s -o /dev/null -w '%{http_code}\n' http://10.10.10.30:8080
docker compose exec probe sh -c "getent hosts web"
```
Ожидаемо: `200`, `web` резолвится. Корневая причина — сеть была объявлена `external: true`, но её удалили. Правильно: либо не удалять внешние сети, либо убрать `external: true` и дать Compose управлять сетью самому (тогда имя будет с префиксом проекта, например `compose_vektor-net`).

**Ответ пользователю:** «Стенд поднят, `http://10.10.10.30:8080` отвечает 200, DNS между контейнерами восстановлен. Причина — была удалена общая сеть `vektor-net`, на которую ссылался compose-файл. Чтобы не повторилось, сеть теперь создаётся самим compose».

**Закрытие заявки:** категория «Контейнеры / сеть», решение — пересоздание сети, ссылка на runbook в базе знаний.

### Что изменилось на стенде

- На UBU01 создан образ `vektor/lab:1.0`.
- Создана сеть `vektor-net` (user-defined bridge).
- Создан том `vektor-data`.
- Запущен контейнер `registry` (`registry:2`) на порту `5000`, в него загружен образ `10.10.10.30:5000/vektor/lab:1.0`.
- Создан compose-проект в `/home/adm.student/compose` (сервисы `web`, `probe`).
- В `/etc/docker/daemon.json` (если потребовалось) добавлен `insecure-registries: ["10.10.10.30:5000"]`.
- Запись в `C:\Lab\vektor\stand-log.md`.

### Откат

В VMware Workstation на UBU01: `VM` → `Snapshot` → `Snapshot Manager` → выбрать `before-l2-096` → `Go to`. Все контейнеры, образы, сети, тома и compose-проект исчезнут вместе с изменениями в `/etc/docker/daemon.json`.

## 6. Ошибки новичков и безопасность

1. **Хранить данные в writable-слое контейнера.** → После `docker rm` или `docker compose down -v` данные исчезают. → Всегда монтировать том или bind-mount для того, что должно пережить контейнер.
2. **Использовать `docker0` для связи контейнеров.** → DNS не работает, приходится хардкодить IP, который меняется при перезапуске. → Создавать user-defined bridge (`docker network create`) и подключать контейнеры к нему.
3. **`docker system prune -a --volumes` «на всякий случай».** → Удаляет все неиспользуемые образы и тома, включая чужие. → Сначала `docker system df`, потом точечно `docker image prune`, `docker volume prune`.
4. **`COPY . .` в начале Dockerfile.** → Любое изменение файла в каталоге ломает кэш всех последующих слоёв, сборка становится медленной. → Сначала `COPY` только манифестов зависимостей, `RUN install`, потом `COPY` кода.
5. **`latest` как тег.** → Непонятно, какая версия развёрнута, откат невозможен. → Тегировать по версии или git-хешу.
6. **`--privileged` «чтобы работало».** → Контейнер получает почти все права хоста, изоляция рушится. → Разбираться, какое конкретное устройство или capability нужно, давать точечно.
7. **`insecure-registries` в боевой среде.** → Трафик с образами идёт по HTTP, можно подменить образ. → Только HTTPS с валидным сертификатом, аутентификация в registry.

**Безопасность.** В боевой среде нельзя: запускать контейнеры от root без необходимости (`--user`), монтировать `/var/run/docker.sock` внутрь контейнера (это фактически root на хосте), открывать Docker API (`2375/tcp`) в сеть, использовать образы из непроверенных источников без сканирования (`trivy`, `grype`). На стенде `insecure-registries` и запуск от root допустимы только потому, что это изолированная учебная среда.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем образ отличается от контейнера?**
Ответ: образ — read-only набор слоёв и метаданных, контейнер — запущенный процесс с тонким writable-слоем поверх образа. Один образ — много контейнеров. Удалил контейнер — writable-слой пропал, образ остался.
*Что хочет услышать интервьюер:* что ты понимаешь слоистую природу и не путаешь «удалил контейнер» с «удалил образ».
*Красный флаг:* «образ — это как виртуалка, только легче».

**Вопрос 2. Почему два контейнера в дефолтной bridge-сети не видят друг друга по имени, а в user-defined — видят?**
Ответ: в user-defined bridge Docker поднимает встроенный DNS на `127.0.0.11`, который резолвит имена контейнеров этой сети. В дефолтном `docker0` DNS нет, только IP. Поэтому для связи по имени нужна своя сеть.
*Что хочет услышать интервьюер:* знание про `127.0.0.11` и разницу между `docker0` и user-defined bridge.
*Красный флаг:* «надо прописать в `/etc/hosts`».

**Вопрос 3. Данные в контейнере пропали после перезапуска. Что проверять?**
Ответ: смотреть `docker inspect <name>` — есть ли `Mounts`. Если нет — данные писались в writable-слой и ушли вместе с контейнером. Проверить `docker volume ls`, `docker volume inspect`. Правильно — монтировать named volume или bind-mount.
*Что хочет услышать интервьюер:* что ты сразу идёшь в `inspect`, а не перезапускаешь.
*Красный флаг:* «пересоздам контейнер, вдруг появится».

**Вопрос 4. Зачем нужен свой registry и как обеспечить его безопасность?**
Ответ: свой registry нужен, когда нельзя тянуть образы из Docker Hub (закрытый контур, требования ИБ, скорость). Безопасность: HTTPS с валидным сертификатом, аутентификация (htpasswd или токен), ограничение сети, регулярное сканирование образов, подпись (cosign/notary).
*Что хочет услышать интервьюер:* что ты не оставишь `registry:2` на HTTP в проде.
*Красный флаг:* «поставим `registry:2` и всё».

**Вопрос 5. Как уменьшить размер образа?**
Ответ: базовый минимальный образ (`alpine`, `distroless`), multi-stage build (сборочные зависимости не попадают в финальный слой), очистка кэша пакетов в том же `RUN` (`apt-get clean && rm -rf /var/lib/apt/lists/*`), `.dockerignore`, порядок инструкций для кэша.
*Что хочет услышать интервьюер:* что ты знаешь multi-stage и `.dockerignore`.
*Красный флаг:* «поставлю `--squash`» без понимания, что это не всегда помогает.

## 8. Источники (официальная документация)

- Docker Docs, домен `docs.docker.com`: разделы «Get started», «Engine / Storage», «Engine / Networking», «Compose file reference», «Registry». Поиск: `docker docs storage volumes`, `docker docs bridge network`, `docker compose file reference`.
- Docker Hub, домен `hub.docker.com`: официальные образы `nginx`, `alpine`, `registry`. Поиск: `docker hub official images`.
- Distribution (registry) — GitHub-репозиторий `distribution/distribution`, домен `github.com`. Раздел «Configuration». Поиск: `distribution registry configuration`.
- OCI Image Spec, домен `github.com/opencontainers/image-spec`. Поиск: `OCI image spec layers`.
- Compose Specification, домен `compose-spec.io`. Поиск: `compose spec services networks volumes`.
- Документация Alpine Linux, домен `wiki.alpinelinux.org`: раздел «Alpine package keeper (apk)». Поиск: `alpine apk add no-cache`.

Доступность Docker Hub и `registry-1.docker.io` из РФ может быть нестабильной `[ПРОВЕРИТЬ]`; легальная альтернатива — свой registry на UBU01 (как в лабораторной) или зеркала, разрешённые политикой компании.
