# DevOps-инженер


## МОДУЛЬ 0. Что такое DevOps и как им стать

- [1. Кто такой DevOps-инженер в 2026 году: обязанности, зарплатная вилка в Москве, отличие от сисадмина, SRE, Platform Engineer и разработчика](001.md)
- [2. Культура и философия DevOps: CALMS, DORA-метрики, жизненный цикл поставки ПО, shift-left](002.md)
- [3. Стенд для курса: схема лаборатории (VMware/Proxmox, GitLab, Kubernetes-кластер, мониторинг, реестр образов, облако) и план её поэтапного развёртывания](003.md)
- [4. Рабочее место DevOps: Linux/WSL2, терминал, zsh, tmux, VS Code/Neovim, SSH-конфиги, менеджеры паролей](004.md)
- [5. Как учиться DevOps без коммерческого опыта: pet-проекты, документация в Git, портфолио на GitHub/GitLab](005.md)

## МОДУЛЬ 1. Фундамент: Linux, сети, протоколы

- [6. Linux для DevOps: процессы, сигналы, права, namespaces, cgroups, файловые дескрипторы](006.md)
- [7. Продвинутая работа в shell: Bash-скрипты, pipefail, trap, getopts, jq, yq, sed, awk](007.md)
- [8. systemd и управление сервисами: юниты, таймеры, зависимости, journald, sandboxing](008.md)
- [9. Сети для DevOps: TCP/IP, DNS, HTTP/1.1/2/3, TLS, NAT, маршрутизация, диагностика (ss, tcpdump, curl, dig)](009.md)
- [10. Балансировка и прокси: Nginx, HAProxy, Envoy, L4 vs L7, health checks, sticky sessions](010.md)
- [11. TLS и PKI на практике: сертификаты, цепочки, mTLS, Let's Encrypt, ACME, cert-manager](011.md)
- [12. SSH глубже: ключи, bastion/jump-хосты, туннели, ProxyJump, SSH CA](012.md)
- [13. Linux под нагрузкой: профилирование (perf, strace, ltrace), анализ памяти, диска, сети, OOM-killer](013.md)

## МОДУЛЬ 2. Git, процессы разработки, стратегии релизов

- [14. Git глубже: rebase, cherry-pick, reflog, bisect, hooks, submodules, монорепо](014.md)
- [15. Ветвление и релизные процессы: Trunk-Based Development, GitFlow, GitHub Flow, семантическое версионирование](015.md)
- [16. Code review и качество: pull/merge request, линтеры, pre-commit, conventional commits, CODEOWNERS](016.md)
- [17. GitLab self-hosted: установка, администрирование, runners, группы, права, бэкапы (актуальный выбор в РФ)](017.md)
- [18. Gitea/Forgejo и российские аналоги: лёгкие самохостинговые Git-решения](018.md)
- [19. Agile, Scrum и Kanban для инженера: спринты, эстимейты, работа с продуктовыми командами](019.md)

## МОДУЛЬ 3. Языки автоматизации

- [20. Python для DevOps: venv, poetry/uv, работа с файлами, процессами, REST API, парсинг логов](020.md)
- [21. Python: написание CLI-утилит, boto3-подобные SDK, тесты (pytest), упаковка](021.md)
- [22. Go для инфраструктуры: основы языка, горутины, сборка бинарников, написание exporter'ов и операторов](022.md)
- [23. YAML, JSON, TOML, HCL, Jsonnet: форматы конфигураций и работа с ними (yq, jq, kustomize)](023.md)
- [24. Регулярные выражения, шаблонизация (Jinja2, Go templates), генерация конфигураций](024.md)
- [25. Make, Taskfile, Just: автоматизация рутинных операций проекта](025.md)

## МОДУЛЬ 4. Контейнеризация

- [26. Контейнеры под капотом: namespaces, cgroups, overlayfs, runc, containerd, OCI](026.md)
- [27. Docker: образы, слои, Dockerfile, multi-stage сборка, кэширование, оптимизация размера](027.md)
- [28. Docker Compose: многоконтейнерные приложения, сети, тома, healthchecks, профили](028.md)
- [29. Podman, Buildah, Kaniko: бесдемонная сборка и rootless-контейнеры](029.md)
- [30. Безопасность контейнеров: non-root, distroless, read-only FS, capabilities, seccomp, Trivy/Grype](030.md)
- [31. Registry образов: Harbor, GitLab Container Registry, Nexus — установка, репликация, политики, подпись (Cosign)](031.md)
- [32. Контейнеры в РФ-реалиях: зеркала Docker Hub, Yandex Container Registry, VK Cloud, локальные прокси-кэши](032.md)

## МОДУЛЬ 5. Kubernetes

- [33. Архитектура Kubernetes: control plane, etcd, kubelet, kube-proxy, CRI/CNI/CSI](033.md)
- [34. Развёртывание кластера: kubeadm, k3s, kind, minikube, на VMware/Proxmox в лаборатории](034.md)
- [35. Основные объекты: Pod, Deployment, StatefulSet, DaemonSet, Job, CronJob, Service, Ingress](035.md)
- [36. Конфигурация и секреты: ConfigMap, Secret, Sealed Secrets, External Secrets, SOPS](036.md)
- [37. Сети в Kubernetes: CNI (Calico, Cilium, Flannel), NetworkPolicy, Service Mesh (обзор)](037.md)
- [38. Ingress и Gateway API: Nginx Ingress, Traefik, Envoy Gateway, cert-manager](038.md)
- [39. Хранилище: PV/PVC, StorageClass, CSI, Longhorn, Ceph/Rook, NFS](039.md)
- [40. Планирование и ресурсы: requests/limits, QoS, affinity, taints/tolerations, HPA/VPA, PodDisruptionBudget](040.md)
- [41. RBAC и безопасность кластера: ServiceAccount, Pod Security Standards, OPA/Kyverno, Falco](041.md)
- [42. Helm: чарты, values, шаблоны, репозитории, тестирование, helmfile](042.md)
- [43. Kustomize и управление конфигурациями окружений](043.md)
- [44. Операторы и CRD: принцип работы, kubebuilder/operator-sdk (введение)](044.md)
- [45. Диагностика Kubernetes: kubectl debug, события, логи, CrashLoopBackOff, ImagePullBackOff, OOMKilled](045.md)
- [46. Обновление и обслуживание кластера: версии, drain/cordon, бэкап etcd, DR](046.md)
- [47. Российские Kubernetes-платформы: Deckhouse, Яндекс Managed Kubernetes, VK Cloud Containers, Cloud.ru — особенности и выбор](047.md)

## МОДУЛЬ 6. CI/CD

- [48. Принципы CI/CD: непрерывная интеграция, доставка и развёртывание, артефакты, окружения](048.md)
- [49. GitLab CI/CD: .gitlab-ci.yml, stages, runners, cache, artifacts, include, rules, environments](049.md)
- [50. GitHub Actions и Jenkins: сравнение подходов, shared libraries, Jenkinsfile, self-hosted runners](050.md)
- [51. Сборка и тестирование: матрицы, параллелизм, линтеры, unit/integration/e2e в пайплайне](051.md)
- [52. Менеджеры артефактов: Nexus, Artifactory, GitLab Package Registry — Maven, npm, PyPI, Docker, Helm](052.md)
- [53. Безопасность пайплайна (DevSecOps): SAST, DAST, SCA, secret scanning, SBOM, подпись артефактов](053.md)
- [54. Стратегии деплоя: Rolling, Blue/Green, Canary, Feature Flags, A/B, автоматический откат](054.md)
- [55. GitOps: ArgoCD и Flux — декларативное развёртывание, синхронизация, управление окружениями](055.md)
- [56. Progressive Delivery: Argo Rollouts, Flagger, анализ метрик при выкатке](056.md)
- [57. Мультиокружения: dev/stage/prod, promote-политики, управление конфигурациями и секретами](057.md)
- [58. Производительность пайплайнов: кэширование, DinD vs Kaniko, ускорение сборок, FinOps CI](058.md)

## МОДУЛЬ 7. Infrastructure as Code

- [59. Принципы IaC: декларативный и императивный подходы, идемпотентность, дрейф конфигурации](059.md)
- [60. Ansible: инвентари, роли, коллекции, Vault, тестирование (Molecule), AWX/Semaphore](060.md)
- [61. Terraform/OpenTofu: провайдеры, state, remote backend, модули, workspaces, import](061.md)
- [62. Terraform на практике: Yandex Cloud, VK Cloud, Selectel, Proxmox, VMware vSphere](062.md)
- [63. Packer и Cloud-Init: golden images, автоматическая сборка образов ВМ](063.md)
- [64. Pulumi и CDK: IaC на языках программирования (обзор)](064.md)
- [65. Тестирование и политика-как-код: terratest, tflint, checkov, OPA/Conftest, Sentinel-подход](065.md)
- [66. Управление секретами в IaC: Vault, SOPS, age, External Secrets Operator, Lockbox](066.md)
- [67. Crossplane и платформенный подход: управление инфраструктурой через Kubernetes API](067.md)

## МОДУЛЬ 8. Облака и гибридная инфраструктура

- [68. Основы облаков: IaaS/PaaS/SaaS, регионы, зоны, модель ответственности, FinOps](068.md)
- [69. Яндекс Облако: Compute, VPC, Managed Kubernetes, Object Storage, IAM, Managed DB](069.md)
- [70. VK Cloud, Selectel, Cloud.ru: сравнение сервисов, цены, особенности, миграция между провайдерами](070.md)
- [71. Основы AWS/GCP/Azure: ключевые сервисы и аналоги в российских облаках (для понимания рынка и документации)](071.md)
- [72. Сети в облаке: VPC, подсети, NAT, VPN, peering, Load Balancer, WAF, DDoS-защита](072.md)
- [73. Облачное хранение: S3-совместимые хранилища, политики жизненного цикла, шифрование, версионирование](073.md)
- [74. Serverless и функции: Cloud Functions, API Gateway, события, ограничения и применимость](074.md)
- [75. Гибридные и мультиоблачные схемы: on-premise + облако, миграция, отказоустойчивость](075.md)
- [76. FinOps: учёт затрат, теги, бюджеты, оптимизация ресурсов, rightsizing, spot/preemptible](076.md)

## МОДУЛЬ 9. Мониторинг, логи и наблюдаемость

- [77. Три столпа наблюдаемости: метрики, логи, трейсы, события, SLI/SLO/SLA, error budget](077.md)
- [78. Prometheus: архитектура, PromQL, экспортеры, service discovery, recording/alerting rules](078.md)
- [79. Grafana: дашборды, переменные, алерты, provisioning как код, Grafana Operator](079.md)
- [80. Alertmanager и политики оповещений: маршрутизация, подавление, эскалации, on-call (Telegram, PagerDuty-аналоги)](080.md)
- [81. Масштабирование метрик: VictoriaMetrics, Thanos, Mimir, долгосрочное хранение, федерация](081.md)
- [82. Централизованные логи: Loki, ELK/OpenSearch, Graylog, Vector/Fluent Bit — сбор, парсинг, ретеншн](082.md)
- [83. Трейсинг: OpenTelemetry, Jaeger, Tempo — инструментирование и анализ задержек](083.md)
- [84. Мониторинг Kubernetes: kube-state-metrics, node-exporter, cAdvisor, kube-prometheus-stack](084.md)
- [85. Блэкбокс-мониторинг и синтетика: blackbox exporter, uptime-проверки, SLO-дашборды](085.md)
- [86. Zabbix в гибридной среде: когда он лучше Prometheus и как их сочетать](086.md)

## МОДУЛЬ 10. SRE-практики и надёжность

- [87. Основы SRE: SLI/SLO, error budget, toil, автоматизация, надёжность как продукт](087.md)
- [88. Управление инцидентами: роли, severity, коммуникации, war room, постмортемы без поиска виноватых](088.md)
- [89. On-call: ротации, runbook'и, снижение шума алертов, эскалации, MTTD/MTTR](089.md)
- [90. Capacity planning и нагрузочное тестирование: k6, Locust, JMeter, поиск узких мест](090.md)
- [91. Chaos Engineering: Chaos Mesh, Litmus, game days, проверка отказоустойчивости](091.md)
- [92. Disaster Recovery и бэкапы: Velero, Restic, Kopia, регулярные учения по восстановлению](092.md)
- [93. Отказоустойчивые архитектуры: репликация БД, кворум, split-brain, multi-AZ, graceful degradation](093.md)
- [94. Управление изменениями и релизами: change management, feature flags, freeze-периоды, rollback-планы](094.md)

## МОДУЛЬ 11. Безопасность (DevSecOps)

- [95. Безопасность в жизненном цикле разработки: threat modeling, security by design, shift-left](095.md)
- [96. Секреты и доступы: HashiCorp Vault (и аналоги), динамические секреты, PKI, ротация](096.md)
- [97. Supply Chain Security: SBOM, SLSA, подпись Cosign, зависимости, зеркала репозиториев](097.md)
- [98. Сканирование: Trivy, Grype, Semgrep, SonarQube, Gitleaks, OWASP ZAP в пайплайне](098.md)
- [99. Безопасность Kubernetes: CIS Benchmarks, kube-bench, Pod Security, NetworkPolicy, runtime-защита](099.md)
- [100. Zero Trust, mTLS и Service Mesh: Istio/Linkerd (обзор), идентичность сервисов](100.md)
- [101. Нормативные требования РФ: 152-ФЗ, 187-ФЗ, ФСТЭК, сертификация российских средств, ГОСТ-криптография в CI/CD](101.md)
- [102. Импортозамещение в DevOps-стеке: GitLab, Harbor, Vault-аналоги, отечественные облака, Deckhouse, риски и планы миграции](102.md)

## МОДУЛЬ 12. Платформенная инженерия и продвинутые темы

- [103. Platform Engineering: внутренняя платформа разработчика (IDP), Backstage, золотые пути, self-service](103.md)
- [104. Service Mesh на практике: Istio/Linkerd/Cilium Mesh — трафик, наблюдаемость, безопасность](104.md)
- [105. Message brokers для DevOps: Kafka, RabbitMQ, NATS — установка, мониторинг, типовые проблемы](105.md)
- [106. Базы данных в эксплуатации: PostgreSQL (Patroni, pgBouncer), Redis, ClickHouse, MongoDB — бэкапы, репликация, оператор в K8s](106.md)
- [107. Edge и CDN: кэширование, WAF, балансировка трафика, Anycast, DDoS-защита](107.md)
- [108. Архитектура приложений для DevOps: монолит vs микросервисы, 12-factor app, API gateway, event-driven](108.md)
- [109. Основы eBPF: Cilium, Pixie, bpftrace — продвинутая диагностика и наблюдаемость](109.md)
- [110. AI/ML в инженерной практике: MLOps основы, LLM-инструменты для DevOps, автоматизация рутины](110.md)

## МОДУЛЬ 13. Soft skills и карьера

- [111. Коммуникация с разработчиками, QA, продуктом и бизнесом: как объяснять и обосновывать технические решения](111.md)
- [112. Документирование: ADR, runbook'и, диаграммы (C4, Mermaid), онбординг-гайды](112.md)
- [113. Управление приоритетами, дежурствами и профилактика выгорания](113.md)
- [114. Наставничество, ревью, развитие инженерной культуры в команде](114.md)
- [115. Английский для DevOps: документация, Stack Overflow, issue'ы, собеседования, технические диалоги](115.md)

## МОДУЛЬ 14. Комплексные проекты и трудоустройство

- [116. Проект №1: Полный CI/CD — приложение на GitLab → сборка → Harbor → деплой в Kubernetes через ArgoCD](116.md)
- [117. Проект №2: IaC-платформа — Terraform + Ansible + Packer, развёртывание инфраструктуры в облаке и на on-premise одной командой](117.md)
- [118. Проект №3: Production-grade Kubernetes — HA-кластер, Ingress, cert-manager, мониторинг, логи, бэкапы, Network Policies](118.md)
- [119. Проект №4: Наблюдаемость — Prometheus/Grafana/Loki/Tempo, SLO-дашборды, алерты, on-call-процесс](119.md)
- [120. Проект №5: DevSecOps — пайплайн со сканированием уязвимостей, Vault, подписью образов, политиками безопасности](120.md)
- [121. Проект №6: Миграция монолита в контейнеры и Kubernetes с zero-downtime и canary-выкаткой](121.md)
- [122. Проект №7: Disaster Recovery — полное восстановление инфраструктуры из кода и бэкапов](122.md)
- [123. Резюме и портфолио DevOps: GitHub/GitLab, README проектов, схемы, метрики, кейсы](123.md)
- [124. Подготовка к собеседованию: теоретические вопросы, live-coding, system design, troubleshooting-кейсы](124.md)
- [125. Сборник вопросов с собеседований DevOps/SRE: 200+ вопросов с ответами по всем модулям](125.md)
- [126. Сертификации и обучение: CKA/CKAD/CKS, RHCSA/RHCE, Terraform Associate, отечественные курсы — что ценится в РФ](126.md)
- [127. Карьерный трек: Junior DevOps → Middle → Senior → SRE/Platform Engineer → Tech Lead/Architect, план на 3-5 лет](127.md)
