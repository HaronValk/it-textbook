# Основы Kubernetes: pod, deployment, service, ingress, kubectl, minikube/k3s в лаборатории

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets` от Ивана Иванова (бухгалтерия, WIN11-CL01):

> «Здравствуйте! Вчера наш разработчик показывал нам новую версию внутреннего портала — говорит, теперь всё в контейнерах и "в кубере". Сегодня портал не открывается, в браузере "сайт недоступен". Нам к отчёту за квартал нужно. Срочно!»

Пока вы читаете эту заявку, в голове должно щёлкнуть: «контейнеры» — это Docker, который вы разбирали в L2 №96. А «кубер» — это Kubernetes, оркестратор контейнеров. В реальной работе L2-инженер всё чаще получает заявки вида «под не поднимается», «сервис не отвечает», «ingress отдаёт 502». Даже если Kubernetes администрирует отдельная команда DevOps, L2 должен уметь: зайти в кластер, посмотреть статус pod'а, прочитать логи, отличить «упал контейнер» от «не работает сеть» и «не тот образ задеплоен». Без этого вы будете перекидывать заявку в DevOps вслепую, а это плохой L2.

После этой главы вы будете: понимать архитектуру Kubernetes (control plane и worker), знать четыре главных объекта (pod, deployment, service, ingress), уверенно работать с `kubectl` (get, describe, logs, exec, port-forward), поднимать учебный кластер на уже существующей UBU01 через k3s и разбирать типовую аварию «сервис не отвечает» по слоям. Это мост к DevOps-треку, где Kubernetes станет рабочим инструментом.

## 2. Теория «под капотом» (как это работает: архитектура, протоколы)

Kubernetes (сокращённо K8s — «K», 8 букв, «s») — это оркестратор контейнеров. Он берёт ваши контейнеры (образы Docker, которые вы уже собирали в L2 №96) и следит, чтобы они работали: запускает нужное количество копий, перезапускает упавшие, распределяет по узлам, даёт им сетевые имена и балансирует трафик.

Кластер состоит из двух частей:

- **Control plane** — «мозг». Компоненты: `kube-apiserver` (единая точка входа, REST API на порту 6443), `etcd` (key-value хранилище состояния кластера), `kube-scheduler` (решает, на какой узел посадить pod), `kube-controller-manager` (следит за «желаемым состоянием»).
- **Worker nodes** — «руки». На каждом: `kubelet` (агент, запускает pod'ы), `kube-proxy` (правила сети для service), container runtime (containerd).

```text
       kubectl (с UBU01 или с WIN11-CL01)
              │  HTTPS :6443
              ▼
   ┌──────────────────────────────┐
   │  Control plane (UBU01)       │
   │  kube-apiserver              │
   │  etcd                        │
   │  scheduler, controller-mgr   │
   └──────────────┬───────────────┘
                  │  внутренняя сеть кластера
                  ▼
   ┌──────────────────────────────┐
   │  Worker node (UBU01 же)      │
   │  kubelet + containerd        │
   │  ┌────────┐  ┌────────┐      │
   │  │ pod A  │  │ pod B  │      │
   │  └────────┘  └────────┘      │
   └──────────────────────────────┘
```

Четыре объекта, которые надо знать наизусть:

- **Pod** — минимальная единица. Один или несколько контейнеров, живущих вместе, с общим IP и общим volume. Pod смертен: упал — Kubernetes создаст новый с другим IP. Поэтому pod'ы напрямую не адресуют.
- **Deployment** — «сколько копий pod'а должно быть и из какого образа». Декларативно: «хочу 3 реплики nginx:1.27». Deployment сам создаёт ReplicaSet, тот — pod'ы, следит за их числом, умеет rolling update.
- **Service** — стабильная точка входа к группе pod'ов. Даёт постоянный ClusterIP и DNS-имя, балансирует трафик между pod'ами. Типы: `ClusterIP` (только внутри кластера), `NodePort` (порт на каждой ноде), `LoadBalancer` (внешний балансировщик, в учебном кластере обычно нет).
- **Ingress** — HTTP/HTTPS-маршрутизация снаружи внутрь по домену и пути. Требует **Ingress Controller** (например, ingress-nginx) — это отдельный pod, который читает объекты Ingress и настраивает nginx.

Порты и протоколы, которые надо помнить: API-сервер — TCP 6443; kubelet — TCP 10250; NodePort — по умолчанию 30000–32767; DNS внутри кластера — CoreDNS на 53.

## 3. Аналогия из жизни

Kubernetes — это крупный ресторан. **Pod** — повар на кухне: конкретный человек, который в данный момент готовит блюдо. Уволился — на его место приходит другой, с другим лицом (другим IP), но блюдо то же. **Deployment** — менеджер зала, который говорит: «на смене всегда должно быть три повара». Один ушёл — менеджер зовёт нового. **Service** — стойка администратора с постоянным телефоном: гости звонят по одному номеру, а администратор переключает на свободного повара, не заставляя гостя звонить каждому лично. **Ingress** — швейцар у входа: смотрит, по какому адресу пришёл гость («на обед» — налево, «на банкет» — направо), и провожает в нужный зал. Где аналогия ломается: повара в ресторане не «пересоздаются» каждые несколько минут, а pod'ы в Kubernetes — постоянно, и это норма, а не авария.

## 4. Практика и команды

Все команды — с UBU01 (там будет стоять k3s) или с WIN11-CL01, если там поставите `kubectl` (в лабораторной поставим только на UBU01, чтобы не плодить сущности). Синтаксис `kubectl` одинаковый.

**1. Проверить, что кластер жив и посмотреть узлы.**

```bash
kubectl cluster-info
kubectl get nodes -o wide
```

`cluster-info` показывает адрес API-сервера. `get nodes -o wide` — список узлов, их статус (`Ready`), версию, внутренний IP. Если узел `NotReady` — проблема с kubelet или сетью.

**2. Посмотреть все pod'ы во всех namespace.**

```bash
kubectl get pods -A
kubectl get pods -n kube-system
```

`-A` = `--all-namespaces`. Namespace — логическое разделение кластера (как OU в AD, только для объектов). Системные pod'ы живут в `kube-system`. Смотрим колонки `STATUS` (`Running`, `Pending`, `CrashLoopBackOff`, `ImagePullBackOff`) и `RESTARTS`.

**3. Разобрать проблемный pod через describe.**

```bash
kubectl describe pod <имя-pod> -n <namespace>
```

Вывод большой, но важны блоки `Events` в конце (там причины: `FailedScheduling`, `Failed to pull image`, `Back-off restarting`) и `State`/`Last State` в `Containers`. Это первое, что смотрят при аварии.

**4. Логи контейнера.**

```bash
kubectl logs <имя-pod> -n <namespace>
kubectl logs <имя-pod> -n <namespace> --previous
kubectl logs -f <имя-pod> -n <namespace>
```

`--previous` — логи предыдущего (упавшего) контейнера, если pod перезапускался. `-f` — потоком, как `tail -f`. Если в pod'е несколько контейнеров, добавьте `-c <имя-контейнера>`.

**5. Зайти внутрь контейнера.**

```bash
kubectl exec -it <имя-pod> -n <namespace> -- /bin/sh
kubectl exec <имя-pod> -- env
```

`-it` — интерактивно с TTY. `--` отделяет команду kubectl от команды внутри. Полезно проверить, что контейнер видит DNS, файлы, переменные окружения.

**6. Проброс порта на локальную машину (для отладки).**

```bash
kubectl port-forward pod/<имя-pod> 8080:80 -n <namespace>
```

Пробрасывает локальный порт 8080 на порт 80 внутри pod'а. Удобно, когда service/ingress не работают, а надо проверить, что приложение само по себе живо. Открывайте `http://127.0.0.1:8080` в браузере или `curl`.

**7. Посмотреть deployment, service, ingress.**

```bash
kubectl get deploy,svc,ing -n <namespace>
kubectl describe svc <имя-svc> -n <namespace>
kubectl get endpoints <имя-svc> -n <namespace>
```

`get endpoints` — критично: если у service пустой `ENDPOINTS`, значит селектор не находит pod'ы (несовпадение label'ов или pod'ы не `Ready`). Это причина №1 «сервис не отвечает».

**8. Применить манифест и удалить.**

```bash
kubectl apply -f deployment.yaml
kubectl delete -f deployment.yaml
kubectl rollout status deploy/<имя> -n <namespace>
kubectl rollout undo deploy/<имя> -n <namespace>
```

`apply` — декларативно «сделай так, как в файле». `rollout status` — ждать, пока раскатка завершится. `rollout undo` — откат к предыдущей ревизии (аналог снапшота для deployment).

**9. События кластера (общий поток).**

```bash
kubectl get events -A --sort-by=.lastTimestamp
```

Показывает последние события по всем namespace, отсортированные по времени. Часто быстрее, чем `describe` каждого pod'а.

**10. Установка k3s на UBU01 (одной командой).**

```bash
curl -sfL https://get.k3s.io | sh -
sudo systemctl status k3s
sudo k3s kubectl get nodes
```

k3s — облегчённый дистрибутив Kubernetes (один бинарник, встроенный containerd, Traefik как ingress по умолчанию). Ставится на одну ноду — идеально для лаборатории. `k3s kubectl` — встроенный kubectl; можно также скопировать `/etc/rancher/k3s/k3s.yaml` в `~/.kube/config` и пользоваться обычным `kubectl`. Скрипт `get.k3s.io` может быть недоступен из РФ — тогда скачайте релиз с GitHub вручную или используйте `minikube` (тоже требует загрузки бинарника) [ПРОВЕРИТЬ доступность зеркал].

## 5. Лабораторная работа (пошаговый сценарий на виртуалке)

### Предусловия

- Стенд L2 готов по хронологии: UBU01 (10.10.10.30, Ubuntu Server 24.04, SSH, `adm.student`), DC01, WIN11-CL01, WIN10-CL02, FS01, GW01, MON01, PVE01, WEB01 — все на месте.
- Docker Engine на UBU01 уже стоит (L2 №96). k3s будет использовать containerd, но Docker пригодится для сборки тестового образа.
- Домен `corp.vektor.lab` работает, DNS на DC01. На UBU01 есть интернет через GW01 (NAT).
- На WIN11-CL01 — браузер и `curl` (в Windows 11 `curl.exe` встроен).

### Снапшот

В VMware Workstation на UBU01 (и на WIN11-CL01, если будете её трогать) сделайте снапшот с именем `before-l2-097`.

```text
VM → Snapshot → Take Snapshot → Name: before-l2-097
```

### Шаги

1. **На UBU01 по SSH заходим под `adm.student`.** Проверяем, что Docker работает и есть интернет.

    ```bash
    ssh adm.student@10.10.10.30
    docker version
    curl -sI https://get.k3s.io | head -1
    ```

    Ожидаемо: Docker отвечает версией, `curl` возвращает `HTTP/2 200` (или `301`). Если `curl` не отвечает — проверьте маршрут через GW01 (`ip route`, `ping 10.10.10.3`).

2. **Ставим k3s.**

    ```bash
    curl -sfL https://get.k3s.io | sh -
    sudo systemctl status k3s --no-pager
    ```

    Ожидаемо: служба `k3s` в состоянии `active (running)`. Если упала — `sudo journalctl -u k3s -n 50`.

3. **Настраиваем kubectl для `adm.student`.**

    ```bash
    mkdir -p ~/.kube
    sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
    sudo chown adm.student:adm.student ~/.kube/config
    chmod 600 ~/.kube/config
    kubectl get nodes -o wide
    ```

    Ожидаемо: один узел (имя UBU01), статус `Ready`, роль `control-plane,master`. Если `kubectl` не установлен отдельно, используйте `sudo k3s kubectl ...` — работает так же.

4. **Создаём namespace `vektor-portal`.**

    ```bash
    kubectl create namespace vektor-portal
    kubectl get ns
    ```

    Ожидаемо: namespace в списке, статус `Active`.

5. **Пишем манифест Deployment.** Создаём файл `~/portal-deploy.yaml`:

    ```yaml
    apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: portal
      namespace: vektor-portal
    spec:
      replicas: 2
      selector:
        matchLabels:
          app: portal
      template:
        metadata:
          labels:
            app: portal
        spec:
          containers:
          - name: web
            image: nginx:1.27
            ports:
            - containerPort: 80
    ```

    Применяем:

    ```bash
    kubectl apply -f ~/portal-deploy.yaml
    kubectl get pods -n vektor-portal -w
    ```

    Ожидаемо: два pod'а `portal-xxxxx` переходят в `Running`. `-w` — watch, обновляется в реальном времени (Ctrl+C для выхода). Если `ImagePullBackOff` — проверьте доступность Docker Hub из РФ [ПРОВЕРИТЬ]; при недоступности замените образ на локально собранный и запушенный в локальный registry (см. L2 №96).

6. **Создаём Service типа ClusterIP.** Файл `~/portal-svc.yaml`:

    ```yaml
    apiVersion: v1
    kind: Service
    metadata:
      name: portal-svc
      namespace: vektor-portal
    spec:
      selector:
        app: portal
      ports:
      - port: 80
        targetPort: 80
    ```

    ```bash
    kubectl apply -f ~/portal-svc.yaml
    kubectl get svc -n vektor-portal
    kubectl get endpoints portal-svc -n vektor-portal
    ```

    Ожидаемо: у service есть ClusterIP (например, `10.43.x.x`), в `ENDPOINTS` — два IP pod'ов с портом 80. Если `ENDPOINTS` пустой — селектор не совпадает с label'ами pod'ов.

7. **Проверяем доступность изнутри кластера.** Запускаем временный pod с `curl`:

    ```bash
    kubectl run curl-test --rm -it --image=curlimages/curl --restart=Never -n vektor-portal -- \
      curl -s http://portal-svc.vektor-portal.svc.cluster.local
    ```

    Ожидаемо: HTML-страница «Welcome to nginx!». DNS-имя `<svc>.<ns>.svc.cluster.local` — стандартный шаблон.

8. **Пробрасываем порт на UBU01 и проверяем с WIN11-CL01.**

    ```bash
    kubectl port-forward svc/portal-svc 8080:80 -n vektor-portal
    ```

    На WIN11-CL01 в PowerShell:

    ```powershell
    curl.exe http://10.10.10.30:8080
    ```

    Ожидаемо: HTML nginx. Это доказывает, что приложение и service работают, а проблема (если есть) — во внешнем доступе.

9. **Создаём Ingress.** В k3s по умолчанию стоит Traefik как ingress controller. Файл `~/portal-ing.yaml`:

    ```yaml
    apiVersion: networking.k8s.io/v1
    kind: Ingress
    metadata:
      name: portal-ing
      namespace: vektor-portal
    spec:
      rules:
      - host: portal.vektor.lab
        http:
          paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: portal-svc
                port:
                  number: 80
    ```

    ```bash
    kubectl apply -f ~/portal-ing.yaml
    kubectl get ingress -n vektor-portal
    ```

    Ожидаемо: ingress создан, в колонке `ADDRESS` может быть пусто (у Traefik в k3s так бывает) [ПРОВЕРИТЬ]. Проверка — через `curl` с заголовком `Host`:

    ```bash
    curl -s -H "Host: portal.vektor.lab" http://127.0.0.1
    ```

    Ожидаемо: HTML nginx. Если `404` — ingress controller не видит объект (проверьте `kubectl get pods -n kube-system | grep traefik`).

10. **Смотрим события и логи.**

    ```bash
    kubectl get events -n vektor-portal --sort-by=.lastTimestamp
    kubectl logs -l app=portal -n vektor-portal --tail=20
    ```

    Ожидаемо: события `Scheduled`, `Pulled`, `Created`, `Started` для pod'ов; в логах nginx — строки доступа.

11. **Записываем в `C:\Lab\vektor\stand-log.md`:**

    ```text
    ## L2 №97 — Kubernetes
    - UBU01: установлен k3s (single-node), kubectl настроен для adm.student
    - Namespace vektor-portal, deployment portal (2 реплики nginx:1.27), svc portal-svc, ingress portal-ing (host portal.vektor.lab)
    - Проверено: curl через port-forward и через ingress с Host-заголовком
    ```

### Проверка

- [ ] `kubectl get nodes` показывает UBU01 в статусе `Ready`.
- [ ] `kubectl get pods -n vektor-portal` — два pod'а `Running`, `RESTARTS` = 0.
- [ ] `kubectl get endpoints portal-svc -n vektor-portal` — два IP.
- [ ] `curl` через port-forward отдаёт HTML nginx.
- [ ] `curl -H "Host: portal.vektor.lab"` через ingress отдаёт HTML nginx.
- [ ] В `stand-log.md` записаны изменения.

### Сломай и почини

**Заявка.**

> **Пользователь:** Иван Иванов (бухгалтерия)
> **ВМ:** WIN11-CL01
> **Что написал:** «Портал по адресу portal.vektor.lab не открывается, браузер пишет "сайт недоступен". Вчера работал. Нам к отчёту, срочно!»
> **Срочность:** Высокая

**Как воспроизвести поломку.** На UBU01 меняем селектор в service на несуществующий label:

```bash
kubectl patch svc portal-svc -n vektor-portal -p '{"spec":{"selector":{"app":"portal-old"}}}'
```

Pod'ы живы, deployment в порядке, ingress на месте — но service больше не находит pod'ы, `ENDPOINTS` пустой, ingress отдаёт `503`.

**Диагностика по слоям (сверху вниз).**

1. С WIN11-CL01: `curl.exe -v http://portal.vektor.lab` — видим `503 Service Temporarily Unavailable`. Значит, DNS и ingress работают, проблема глубже.
2. На UBU01: `kubectl get pods -n vektor-portal` — pod'ы `Running`, `RESTARTS` = 0. Приложение живо.
3. `kubectl get endpoints portal-svc -n vektor-portal` — `ENDPOINTS` пустой. Вот и корень.
4. `kubectl describe svc portal-svc -n vektor-portal` — в `Selector: app=portal-old`.
5. `kubectl get pods -n vektor-portal --show-labels` — у pod'ов `app=portal`. Селектор не совпадает.

**Решение.**

```bash
kubectl patch svc portal-svc -n vektor-portal -p '{"spec":{"selector":{"app":"portal"}}}'
kubectl get endpoints portal-svc -n vektor-portal
curl -s -H "Host: portal.vektor.lab" http://127.0.0.1 | head -3
```

`ENDPOINTS` снова заполнен, `curl` отдаёт HTML.

**Ответ пользователю:** «Иван, портал снова работает. Причина — при последнем изменении конфигурации сервиса был указан неверный селектор, из-за чего трафик не доходил до приложения. Исправили, проверили доступность. Если снова увидите ошибку — пишите, разберёмся».

**Закрытие заявки:** категория «Kubernetes / Service», приоритет «Высокий», решение — «Исправлен селектор service, восстановлена маршрутизация». Время — 15 минут.

### Что изменилось на стенде

- **UBU01:** установлен k3s (single-node control plane + worker), настроен `~/.kube/config` для `adm.student`.
- **UBU01:** создан namespace `vektor-portal`, deployment `portal` (2 реплики `nginx:1.27`), service `portal-svc` (ClusterIP), ingress `portal-ing` (host `portal.vektor.lab`).
- **WIN11-CL01:** без изменений (только проверка через `curl.exe`).
- **DC01, FS01, GW01, MON01, PVE01, WEB01:** без изменений.
- **stand-log.md:** добавлена запись L2 №97.

### Откат

1. Остановить k3s: `sudo systemctl stop k3s`.
2. Удалить k3s (если нужно полностью): `sudo /usr/local/bin/k3s-uninstall.sh`.
3. В VMware Workstation на UBU01: `VM → Snapshot → Snapshot Manager → before-l2-097 → Revert`. На WIN11-CL01 — то же, если делали снапшот.

## 6. Ошибки новичков и безопасность

- **Ошибка:** смотреть только `kubectl get pods` и делать вывод «всё работает». **К чему приводит:** пропускаете пустой `ENDPOINTS`, неверный селектор, не тот образ. **Как правильно:** всегда проверять цепочку pod → service → endpoints → ingress.
- **Ошибка:** лезть в pod через `kubectl exec` и «править на месте». **К чему приводит:** изменения теряются при пересоздании pod'а, состояние расходится с манифестом. **Как правильно:** менять манифест и `kubectl apply`, а `exec` — только для диагностики.
- **Ошибка:** удалять pod'ы вручную, чтобы «перезапустить». **К чему приводит:** deployment тут же создаёт новые, но если проблема в образе или конфиге — цикл повторяется. **Как правильно:** `kubectl rollout restart deploy/<имя>` или `rollout undo`.
- **Ошибка:** ставить `replicas: 1` в проде и удивляться простою при обновлении. **К чему приводит:** rolling update не может идти без простоя. **Как правильно:** минимум 2 реплики + `strategy` с `maxUnavailable: 0`.
- **Ошибка:** использовать `latest` в теге образа. **К чему приводит:** непредсказуемые обновления, невозможно откатиться. **Как правильно:** фиксированные теги (`nginx:1.27`), а лучше — digest.
- **Ошибка:** открывать API-сервер (6443) в интернет. **К чему приводит:** компрометация кластера. **Как правильно:** API — только из внутренней сети, доступ через VPN/bastion.
- **Ошибка:** хранить секреты в манифестах в Git. **К чему приводит:** утечка паролей и токенов. **Как правильно:** Secret-объекты, внешние хранилища секретов (подробнее в L2 №102).

**Безопасность.** На стенде мы ставим k3s «как есть», с самоподписанным сертификатом и без RBAC-настройки — это удобно для учёбы, но в боевой среде так нельзя: нужны RBAC-роли, NetworkPolicy, PodSecurityStandards, аудит API-сервера, регулярные обновления. Пароль `Lab#2026-vektor` — только для стенда. Никогда не запускайте `kubectl` с правами cluster-admin на рабочей машине без понимания, что делаете: одна опечатка в `delete` может снести namespace с продакшеном.

## 7. Вопросы на собеседовании

**Вопрос 1. Чем pod отличается от deployment и зачем нужны оба?**

Ответ: Pod — минимальная единица запуска, один или несколько контейнеров с общим IP и volume. Pod смертен: упал — создаётся новый с другим IP. Deployment — декларация «сколько реплик и из какого образа», он управляет ReplicaSet, а тот — pod'ами, следит за числом, умеет rolling update и откат. Deployment нужен, чтобы не работать с pod'ами напрямую: pod'ы эфемерны, deployment обеспечивает желаемое состояние.

*Что хочет услышать интервьюер:* понимание иерархии Deployment → ReplicaSet → Pod и того, что pod'ы не адресуют напрямую.

*Красный флаг:* «Deployment — это то же самое, что pod, только больше».

**Вопрос 2. Service не отвечает, pod'ы Running. С чего начнёте?**

Ответ: С `kubectl get endpoints <svc>`. Если `ENDPOINTS` пустой — селектор service не совпадает с label'ами pod'ов или pod'ы не `Ready`. Дальше `kubectl describe svc` (посмотреть `Selector`), `kubectl get pods --show-labels` (сравнить), `kubectl describe pod` (проверить `Readiness probe`). Если endpoints есть, но не отвечает — смотреть ingress controller, NetworkPolicy, порты.

*Что хочет услышать интервьюер:* системную диагностику по слоям, а не «перезапустить pod».

*Красный флаг:* «Сразу удалю pod'ы и посмотрю».

**Вопрос 3. Что такое ingress и зачем нужен ingress controller?**

Ответ: Ingress — объект с правилами HTTP/HTTPS-маршрутизации по хосту и пути. Сам по себе он ничего не делает: нужен ingress controller (nginx, Traefik, HAProxy) — pod, который читает объекты Ingress и настраивает реальный прокси. Без контроллера Ingress — просто YAML в etcd.

*Что хочет услышать интервьюер:* понимание, что Ingress — декларация, а контроллер — исполнение.

*Красный флаг:* «Ingress — это балансировщик».

**Вопрос 4. Как откатить неудачный деплой?**

Ответ: `kubectl rollout history deploy/<имя>` — список ревизий; `kubectl rollout undo deploy/<имя>` — откат к предыдущей; `kubectl rollout undo deploy/<имя> --to-revision=N` — к конкретной. Если деплой «завис» — `kubectl rollout status` покажет, на каком шаге. В проде перед деплоем — проверка `readiness probe`, `maxUnavailable: 0`, канареечные релизы.

*Что хочет услышать интервьюер:* знание `rollout` и понимание, что откат — штатная операция, а не аварийная.

*Красный флаг:* «Пересоберу образ и задеплою заново».

**Вопрос 5. Зачем L2 знать Kubernetes, если кластером занимается DevOps?**

Ответ: L2 — первая линия по заявкам «сервис не работает». Без базового понимания pod/service/ingress инженер не сможет отличить «упал контейнер» от «не работает сеть» и «не тот образ», будет перекидывать заявку вслепую. Минимальный набор: `get`, `describe`, `logs`, `exec`, `port-forward`, `get endpoints`. Этого достаточно, чтобы собрать факты и передать DevOps с готовой диагностикой.

*Что хочет услышать интервьюер:* понимание границ ответственности и того, что L2 собирает факты, а не «чинит Kubernetes».

*Красный флаг:* «Kubernetes — не моя зона, пусть DevOps разбирается».

## 8. Источники (официальная документация)

- Kubernetes Documentation, домен `kubernetes.io`. Разделы: «Concepts → Workloads → Pods», «Deployments», «Services», «Ingress». Поиск: `kubernetes pods concepts`, `kubernetes service endpoints`.
- Kubernetes Documentation, «Tasks → Access Applications in a Cluster → Use Port Forwarding». Поиск: `kubectl port-forward`.
- k3s Documentation, домен `docs.k3s.io`. Раздел «Quick-Start». Поиск: `k3s quick start single node`.
- kubectl Reference, домен `kubernetes.io`. Раздел «kubectl commands». Поиск: `kubectl cheat sheet`.
- Traefik Documentation, домен `doc.traefik.io`. Раздел «Kubernetes Ingress». Поиск: `traefik kubernetes ingress` [ПРОВЕРИТЬ актуальность раздела].
- Minikube Documentation, домен `minikube.sigs.k8s.io`. Раздел «Start». Поиск: `minikube start` [ПРОВЕРИТЬ доступность из РФ].
