# Секреты, артефакты и безопасность пайплайнов: Vault, Nexus/Harbor, подпись образов

## 1. Введение (зачем это нужно в реальной работе)

Заявка в `C:\Support\Tickets`, тема «CI падает после смены пароля БД», от петровой (Мария Петрова, HR — она у нас временно курирует пилот автоматизации, потому что у неё есть доступ к репозиторию с тестовым пайплайном):

> «Пользователь: petrova. ВМ: GIT01. Что написала: вчера сменили пароль сервисной учётки для тестовой БД, сегодня ночной пайплайн упал на шаге деплоя с ошибкой авторизации. В логах job вижу строку `password=Lab#2026-vektor` — это же не должно быть видно всем? Срочность: высокая, завтра демо.»

Два сигнала в одной заявке: пайплайн сломался (классическая L2-задача) и **секрет утёк в лог** (это уже инцидент ИБ, урок 79). В реальной работе такие заявки приходят постоянно, потому что почти все первые пайплайны пишутся «на коленке»: пароль вписан в YAML, токен лежит в переменной репозитория, образ собирается из `latest` и никто не проверяет, что в нём. После этой главы ты будешь уметь: хранить секреты отдельно от кода (Vault, переменные CI), держать артефакты в реестре с контролем доступа (Harbor), проверять, что образ именно тот, что собрал твой пайплайн (подпись/дайджест), и разбирать инцидент «секрет в логе» по шагам. Всё это — прямой мостик к DevOps/SRE: там эти три темы (секреты, артефакты, целостность) — база, без которой пайплайн в прод не пускают.

## 2. Теория «под капотом»

Три кита безопасности пайплайна:

**Секреты.** Пароли, токены, ключи, сертификаты. Правило: секрет живёт в хранилище секретов, а пайплайн получает его во время выполнения, в память, и никогда не пишет в лог. Хранилища бывают: встроенные (переменные CI/CD в GitLab, «secrets» в GitHub Actions), файловые (Ansible Vault, `ansible-vault` — ты его уже видел в уроке 86) и выделенные (HashiCorp Vault, российские аналоги — например, «КриптоПро Secret Storage» [ПРОВЕРИТЬ актуальность названия], а также модули секретов в СУБД и KMS облаков). Vault — это сервер с API: клиент аутентифицируется (токен, AppRole, Kubernetes SA), получает секрет по пути `secret/data/...`, у секрета есть TTL (время жизни) и версии. Ключевая идея — **динамические секреты**: Vault сам создаёт пользователя в БД на 1 час и удаляет его. На стенде мы это делать не будем (нет БД под управлением Vault), но знать надо.

**Артефакты.** Результат сборки: jar, zip, deb, Docker-образ. Их нельзя «передавать по почте» или складывать в папку на билд-агенте — нужен репозиторий артефактов с версиями, правами и retention (сроком хранения). Для пакетов — Nexus, Artifactory (платные редакции), российские «Атлант»/«Сфера» [ПРОВЕРИТЬ]. Для Docker-образов — registry: Docker Registry (голый), Harbor (registry + RBAC + сканирование уязвимостей + подпись), российский аналог — «Сфера.Реестр» [ПРОВЕРИТЬ]. Harbor у нас уже есть — GIT01 и HARBOR01 появились в DevOps-треке, но в этом треке мы их не трогаем как готовые; в лабораторной работаем на GIT01, потому что он уже стоит и на нём есть GitLab CE + runner.

**Целостность образа.** Docker-образ идентифицируется **дайджестом** — SHA256 от манифеста, вида `sha256:abc...`. Тег `latest` — это просто ярлык, его можно перевесить на другой образ. Подпись образа (cosign/Notation, или Docker Content Trust на базе Notary) привязывает дайджест к ключу подписанта: если образ подменили, подпись не сойдётся, и admission controller (Kyverno, OPA Gatekeeper) не пустит его в кластер. На стенде admission controller нет (кластер k8s — DevOps-трек, урок 34), поэтому подпись проверим вручную через `cosign verify`.

Схема потока:

```text
разработчик --> git push --> GIT01 (GitLab CE)
                                  |
                                  v
                          runner (job)
                          |            |
                   secrets|            |build
                          v            v
                    Vault/CI vars   registry (Harbor)
                          |            |
                          +--> deploy -+
                                       |
                                  verify signature
                                  (cosign verify)
```

Порты: GitLab CE — 80/443, SSH git — 22; Harbor — 443 (API `/api/v2.0/...`); Vault — 8200 (HTTP API); Docker registry — 443/5000.

## 3. Аналогия из жизни

Представь заводской цех. **Vault** — это сейф в кабинете начальника: чтобы получить ключ от станка, ты приходишь с пропуском, расписываешься, и ключ выдаётся на смену, а потом возвращается. **Harbor** — это склад готовой продукции с пломбами и накладными: каждая коробка имеет номер партии (тег) и штрих-код (дайджест), а кладовщик пускает только тех, у кого есть допуск. **Подпись образа** — это пломба на коробке: если пломба сорвана или номер не совпадает с накладной, коробку на сборку не берут. Аналогия ломается на динамических секретах: в реальном цехе ключ не изготавливают заново под каждого рабочего, а в Vault — именно так.

## 4. Практика и команды

Все команды — на GIT01 (Ubuntu Server, GitLab CE + runner, 10.10.10.50), под `adm.student`. Пароль стенда `Lab#2026-vektor`.

**1. Посмотреть переменные CI в проекте через API GitLab.**

```bash
curl --silent --header "PRIVATE-TOKEN: <твой_токен>" \
  "http://10.10.10.50/api/v4/projects/1/variables" | jq .
```

`PRIVATE-TOKEN` — personal access token, создаётся в UI: аватар → Preferences → Access Tokens, scope `api`. `jq` — утилита форматирования JSON (`sudo apt install jq`). В выводе смотри `key`, `masked`, `protected`: `masked: true` значит значение скрывается в логах, `protected: true` — переменная доступна только на защищённых ветках. Пример вывода (примерный):

```json
[{"key":"DB_PASSWORD","value":"[MASKED]","masked":true,"protected":true}]
```

**2. Создать masked-переменную через API.**

```bash
curl --request POST --header "PRIVATE-TOKEN: <токен>" \
  --form "key=DB_PASSWORD" --form "value=Lab#2026-vektor" \
  --form "masked=true" --form "protected=true" \
  "http://10.10.10.50/api/v4/projects/1/variables"
```

Требования к masked-значению в GitLab: минимум 8 символов, только base64-совместимые символы [ПРОВЕРИТЬ точный набор в твоей версии]. Наш пароль содержит `#` — это может не пройти маскирование; тогда храни его в Vault, а не в переменной.

**3. Запустить Vault в dev-режиме на GIT01 (только для стенда!).**

```bash
wget -q https://releases.hashicorp.com/vault/1.17.2/vault_1.17.2_linux_amd64.zip
sudo apt install -y unzip
unzip vault_1.17.2_linux_amd64.zip
sudo mv vault /usr/local/bin/
vault server -dev -dev-root-token-id=root -dev-listen-address=127.0.0.1:8200 &
export VAULT_ADDR='http://127.0.0.1:8200'
export VAULT_TOKEN='root'
vault status
```

`-dev` — режим в памяти, без TLS, с предсказуемым root-токеном; **в проде так нельзя** (это прямо в документации HashiCorp). Версия 1.17.2 — пример, проверь актуальную на releases.hashicorp.com [ПРОВЕРИТЬ доступность из РФ; при недоступности — зеркала или российский аналог]. `vault status` покажет `Seal Type: shamir`, `Storage: inmem`.

**4. Записать и прочитать секрет.**

```bash
vault kv put secret/vektor/db password='Lab#2026-vektor' user='svc_pipeline'
vault kv get secret/vektor/db
vault kv get -field=password secret/vektor/db
```

`kv put` — запись в KV v2 (по умолчанию в dev), `-field` — вытащить одно поле (удобно в скриптах). В выводе `vault kv get` смотри `Version` (растёт при каждой записи) и `metadata` — историю версий можно откатить `vault kv rollback`.

**5. Политика минимальных прав.**

```bash
cat > /tmp/policy.hcl <<'EOF'
path "secret/data/vektor/db" {
  capabilities = ["read"]
}
EOF
vault policy write pipeline-ro /tmp/policy.hcl
vault token create -policy=pipeline-ro -ttl=1h
```

`capabilities` — список разрешённых действий (`read`, `list`, `create`, `update`, `delete`). Токен с TTL 1 час — то, что должен получать runner, а не root-токен. В выводе `vault token create` смотри `token` и `token_duration`.

**6. Проверить, что секрет не утекает в лог GitLab.** В `.gitlab-ci.yml`:

```yaml
deploy:
  script:
    - echo "deploying with user $DB_USER"
    - test -n "$DB_PASSWORD" || (echo "secret missing"; exit 1)
```

Никогда не пиши `echo $DB_PASSWORD` и не передавай секрет аргументом в `docker build --build-arg` — он попадёт в историю образа (`docker history`). В логе job значение masked-переменной будет `[MASKED]`.

**7. Собрать образ и получить дайджест.**

```bash
docker build -t 10.10.10.50/vektor/demo:1.0 .
docker push 10.10.10.50/vektor/demo:1.0
docker inspect --format='{{index .RepoDigests 0}}' 10.10.10.50/vektor/demo:1.0
```

`RepoDigests` — строка вида `10.10.10.50/vektor/demo@sha256:...`. Именно дайджест, а не тег, гарантирует, что ты запускаешь тот же образ. (Harbor на 10.10.10.55 в этом треке не поднят — используем локальный registry на GIT01 или `docker save`/`load`; если registry нет, шаг 7 делаем с `docker save` в tar и `sha256sum`.)

**8. Подписать и проверить образ cosign.**

```bash
cosign generate-key-pair
cosign sign --key cosign.key 10.10.10.50/vektor/demo@sha256:<digest>
cosign verify --key cosign.pub 10.10.10.50/vektor/demo@sha256:<digest>
```

`cosign` — утилита проекта Sigstore, ставится бинарником с github.com/sigstore/cosign/releases [ПРОВЕРИТЬ доступность]. `generate-key-pair` создаёт `cosign.key` (приватный, с паролем) и `cosign.pub`. `verify` возвращает JSON с `critical.identity` и `optional` — если подпись не сходится, exit code ≠ 0. В проде ключ хранят в KMS/Vault, а не в файле рядом с пайплайном.

**9. Проверить, что в образе нет секретов.**

```bash
docker history --no-trunc 10.10.10.50/vektor/demo:1.0 | grep -i -E 'password|token|secret'
```

Если что-то нашлось — секрет запечён в слой, его надо считать скомпрометированным и ротировать. Дополнительно — `trivy image` (сканер уязвимостей, ставится бинарником) [ПРОВЕРИТЬ].

**10. Ротация секрета (главное действие при утечке).**

```bash
vault kv put secret/vektor/db password='<новый_пароль>'
```

Затем обновить пароль в самой БД (у нас — тестовая БД на SRV1C01, если развёрнута; иначе пропустить), перезапустить пайплайн, убедиться, что старый пароль больше нигде не используется: `grep -r 'Lab#2026-vektor' /path/to/repo` — должен быть пусто.

## 5. Лабораторная работа

### Предусловия

- Стенд L1 готов целиком, стенд L2 пройден до урока 101 включительно.
- GIT01 (10.10.10.50, Ubuntu Server, GitLab CE + runner) — работает, есть проект `vektor/demo` с простым `.gitlab-ci.yml` (создан в уроке 98).
- UBU01 (10.10.10.30) — рабочий, `adm.student` с sudo, SSH.
- DC01 (10.10.10.10) — домен `corp.vektor.lab` работает, `adm.student` — доменный админ (для проверки, что секреты не лежат в SYSVOL — необязательный шаг).
- HARBOR01 (10.10.10.55) — **в этом треке не поднят**, поэтому registry — локальный на GIT01 или `docker save`.
- Vault — ставим впервые на GIT01 в dev-режиме (только для лабораторной).

### Снапшот

На GIT01 и UBU01: `before-l2-102`. На DC01 — тоже, если планируешь трогать SYSVOL (не обязательно).

```powershell
vmrun -T ws snapshot "C:\Lab\vektor\VMs\GIT01\GIT01.vmx" before-l2-102
vmrun -T ws snapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-102
```

### Шаги

1. **На GIT01** залогинься в GitLab CE (`http://10.10.10.50`), открой проект `vektor/demo`, Settings → CI/CD → Variables. Создай `DB_USER=svc_pipeline` (masked, protected) и `DB_PASSWORD=Lab#2026-vektor` (masked, protected). Ожидаемо: обе переменные в списке, у `DB_PASSWORD` зелёная галочка Masked. Если GitLab отказывается маскировать из-за `#` — оставь без masked, но тогда **не логируй** её в скриптах.

2. **На GIT01** установи Vault (команды из п.4.3). Ожидаемо: `vault status` показывает `Seal Type shamir`, `Storage Type inmem`, `Version 1.17.x`.

3. **На GIT01** запиши секрет и создай политику (п.4.4–4.5). Ожидаемо: `vault kv get secret/vektor/db` возвращает `password` и `user`, `Version 1`; `vault token create -policy=pipeline-ro -ttl=1h` возвращает токен с `token_duration 1h`.

4. **На GIT01** проверь, что токен с политикой `pipeline-ro` не может писать:

    ```bash
    VAULT_TOKEN=<токен_из_шага_3> vault kv put secret/vektor/db password='x'
    ```

    Ожидаемо: `Error making API request ... 403 ... permission denied`. Это и есть принцип минимальных прав.

5. **На GIT01** в `.gitlab-ci.yml` добавь job `deploy` (см. п.4.6) и запусти пайплайн (CI/CD → Pipelines → Run pipeline). Ожидаемо: job зелёный, в логе `deploying with user svc_pipeline`, пароль нигде не виден.

6. **На GIT01** собери образ и получи дайджест (п.4.7). Ожидаемо: строка `10.10.10.50/vektor/demo@sha256:...`. Запиши дайджест в `C:\Lab\vektor\docs\l2-102-digest.txt` на хосте.

7. **На GIT01** сгенерируй ключи cosign, подпиши и проверь (п.4.8). Ожидаемо: `cosign verify` возвращает JSON с `critical.identity.docker-reference` = твой образ и `optional` с ключом подписи; exit code 0.

8. **На GIT01** проверь образ на запечённые секреты (п.4.9). Ожидаемо: пусто. Если что-то нашлось — пересобери образ без `--build-arg` с секретом.

9. **На UBU01** проверь, что секретов нет в общедоступных местах:

    ```bash
    sudo grep -r 'Lab#2026-vektor' /etc /opt /srv 2>/dev/null | head
    ```

    Ожидаемо: пусто (или только твои учебные файлы, которые ты сам создал). Это регулярная проверка при аудите.

10. **На хосте** запиши в `C:\Lab\vektor\stand-log.md`: «L2-102: на GIT01 установлен Vault (dev), созданы secret/vektor/db, политика pipeline-ro; в проекте vektor/demo добавлены masked-переменные DB_USER/DB_PASSWORD; образ demo:1.0 подписан cosign, дайджест сохранён в docs/l2-102-digest.txt».

### Проверка

- [ ] `vault status` на GIT01 отвечает, `Storage Type inmem`.
- [ ] `vault kv get secret/vektor/db` возвращает пароль и пользователя.
- [ ] Токен с политикой `pipeline-ro` получает 403 на запись.
- [ ] Пайплайн `vektor/demo` зелёный, в логе нет открытого пароля.
- [ ] `docker inspect` возвращает `RepoDigests` с `sha256:`.
- [ ] `cosign verify` возвращает exit code 0.
- [ ] `docker history` не содержит `password`/`token`/`secret`.
- [ ] `stand-log.md` обновлён.

### Сломай и почини

**Заявка.** Пользователь: petrova. ВМ: GIT01. Что написала: «Ночной пайплайн `vektor/demo` упал на шаге `deploy` с ошибкой `secret missing`. Вчера всё работало. В логе job вижу `deploying with user ` (пусто). Срочность: высокая, демо завтра».

**Как воспроизвести.** На GIT01 в GitLab UI: Settings → CI/CD → Variables → у переменной `DB_USER` сними галочку **Protected**. Затем запусти пайплайн из ветки `main` (защищённой). Job `deploy` упадёт на `test -n "$DB_PASSWORD"` или покажет пустой `$DB_USER` — потому что protected-переменные не отдаются незащищённым веткам, а мы сняли флаг именно с `DB_USER`; если ветка `main` защищённая, то наоборот — переменная без protected не отдаётся защищённой ветке [ПРОВЕРИТЬ поведение в твоей версии GitLab: правило «protected variable доступна только на protected branch» — ключевое]. Симптом в заявке совпадает: пустой `$DB_USER` и «secret missing».

**Диагностика.**

1. Открыть job → лог: `deploying with user ` (пусто) и `secret missing`. Значит переменная не пришла в окружение.
2. Settings → CI/CD → Variables: проверить `DB_USER` — снят Protected. Сравнить с `DB_PASSWORD` — Protected стоит.
3. Settings → Repository → Protected branches: `main` защищена. Вывод: переменная без Protected не отдаётся на защищённую ветку.
4. Проверить через API (п.4.1): `protected: false` у `DB_USER`.

**Решение.** Вернуть галочку Protected у `DB_USER`. Перезапустить пайплайн. Убедиться, что job зелёный и в логе `deploying with user svc_pipeline`.

**Ответ пользователю.** «Мария, причина — у переменной `DB_USER` был снят флаг Protected, а ветка `main` защищённая, поэтому GitLab не отдавал переменную в job. Вернул флаг, пайплайн зелёный. На будущее: при смене пароля/учётки меняем значение переменной, а не флаги; флаги Protected/Masked трогаем только осознанно.»

**Закрытие.** Категория «CI/CD», приоритет «Высокий», решение в базе знаний: «Protected variables и protected branches — правило соответствия». Ссылка на runbook.

### Что изменилось на стенде

- GIT01: установлен Vault (dev-режим, in-memory), создан `secret/vektor/db`, политика `pipeline-ro`, временный токен.
- GIT01: в проекте `vektor/demo` добавлены переменные `DB_USER`, `DB_PASSWORD` (masked, protected).
- GIT01: собран и подписан образ `10.10.10.50/vektor/demo:1.0`, дайджест сохранён в `C:\Lab\vektor\docs\l2-102-digest.txt`.
- GIT01: созданы ключи `cosign.key`/`cosign.pub` (учебные, в репозиторий не коммитить).
- UBU01: без изменений (только проверка grep).
- DC01: без изменений.
- `stand-log.md`: запись L2-102.

### Откат

```powershell
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\GIT01\GIT01.vmx" before-l2-102
vmrun -T ws revertToSnapshot "C:\Lab\vektor\VMs\UBU01\UBU01.vmx" before-l2-102
```

Vault в dev-режиме после отката исчезнет вместе с секретами — это нормально для стенда. В проде так нельзя: там Vault с persistent storage (Raft/Consul) и бэкапами (см. урок 49).

## 6. Ошибки новичков и безопасность

1. **Секрет в YAML/скрипте.** → Утечка в git-историю, ротация не помогает (история остаётся). → Только переменные CI/Vault, `.gitignore` для `.env`, pre-commit hook с `gitleaks` [ПРОВЕРИТЬ].
2. **`echo $PASSWORD` для отладки.** → Секрет в логе job, доступен всем с правом `Reporter`. → `test -n "$PASSWORD"` вместо печати; masked-переменные.
3. **`docker build --build-arg PASSWORD=...`.** → Секрет в слое образа, виден в `docker history`. → BuildKit secrets (`--secret`), multi-stage build.
4. **Тег `latest` в проде.** → Непонятно, что запущено; откат невозможен. → Дайджест `@sha256:...` или иммутабельные теги с версией.
5. **Подпись, но без проверки.** → Подпись есть, но никто её не верифицирует — бесполезно. → `cosign verify` в пайплайне перед деплоем, admission controller в кластере.
6. **Vault в dev-режиме в проде.** → Данные в памяти, root-токен известен, TLS нет. → Persistent storage, TLS, AppRole/Kubernetes auth, аудит-лог.
7. **Один root-токен на всех.** → Нет разграничения, компрометация = полный доступ. → Политики по путям, TTL, отдельные токены на каждый сервис.

**Безопасность.** В боевой среде: не хранить секреты в git (даже в приватном), не логировать их, не давать пайплайну больше прав, чем нужно для деплоя, ротировать при любом подозрении на утечку, включать аудит Vault (`vault audit enable file file_path=/var/log/vault_audit.log`). В РФ дополнительно — требования 152-ФЗ и приказов ФСТЭК к защите информации (урок 78), а для ГОСТ-криптографии — КриптоПро (урок 77). Учебный пароль `Lab#2026-vektor` в проде — грубейшее нарушение.

## 7. Вопросы на собеседовании

**Вопрос 1. Где хранить секреты для CI/CD и почему не в переменных репозитория?**
Ответ: «Переменные CI — минимальный уровень: они masked и protected, но живут в GitLab и доступны всем с правом Maintainer. Для серьёзных секретов — выделенное хранилище: HashiCorp Vault или аналог, с политиками по путям, TTL и аудитом. Пайплайн аутентифицируется в Vault (AppRole, Kubernetes SA), получает секрет в память на время job. На стенде я поднимал Vault в dev-режиме, создавал `secret/vektor/db` и политику `pipeline-ro` с правом только `read` — токен с этой политикой получал 403 на запись».
Что хочет услышать: понимание разницы между «переменной» и «хранилищем», принцип минимальных прав, TTL.
Красный флаг: «Пароли храню в YAML, репозиторий приватный».

**Вопрос 2. Чем тег отличается от дайджеста и зачем подписывать образы?**
Ответ: «Тег — изменяемый ярлык, его можно перевесить на другой образ. Дайджест — SHA256 от манифеста, он неизменен. Подпись (cosign) привязывает дайджест к ключу: если образ подменили, `cosign verify` упадёт. В пайплайне я собирал образ, получал `RepoDigests` через `docker inspect`, подписывал `cosign sign` и проверял `cosign verify` — exit code 0 означал, что образ тот самый».
Что хочет услышать: понимание иммутабельности, целостности, места проверки в пайплайне.
Красный флаг: «Подпись — это просто хеш, и так сойдёт».

**Вопрос 3. Как поймать утечку секрета в пайплайне?**
Ответ: «Три уровня: pre-commit (`gitleaks`), сканирование истории репозитория, проверка логов job на паттерны. Плюс `docker history` для образов. Если утечка случилась — секрет считается скомпрометированным: ротация в источнике (Vault/БД), обновление переменных, перезапуск пайплайна, проверка, что старый секрет нигде не используется (`grep` по конфигам). На стенде я проверял `docker history` и `grep` по `/etc /opt /srv` на UBU01».
Что хочет услышать: «утечка = ротация», а не «удалю коммит и всё».
Красный флаг: «Удалю коммит из истории — и всё».

**Вопрос 4. Что такое репозиторий артефактов и чем Harbor отличается от голого registry?**
Ответ: «Репозиторий артефактов хранит результаты сборки с версиями и retention. Harbor — registry с RBAC (проекты, роли), сканированием уязвимостей (Trivy), подписью (cosign/Notation), репликацией между инстансами и webhook'ами. Голый Docker Registry умеет только push/pull. В РФ есть аналоги, но на стенде Harbor не поднят — я работал с локальным registry на GIT01».
Что хочет услышать: понимание, что registry — это не «папка с образами», а сервис с политиками.
Красный флаг: «Harbor — это просто Docker Hub на своём сервере».

**Вопрос 5. Как связаны секреты, артефакты и подпись в безопасности пайплайна?**
Ответ: «Это три опоры: секреты не должны попадать в код и логи (Vault/CI vars), артефакты должны быть версионированы и с контролем доступа (Harbor/Nexus), целостность артефакта подтверждается подписью (cosign) и проверяется перед деплоем. Если любая опора отсутствует — пайплайн можно скомпрометировать: подменить образ, вытащить секрет из лога или подсунуть чужой артефакт».
Что хочет услышать: системное мышление, а не три разрозненных факта.
Красный флаг: «Это три разные темы, они не связаны».

## 8. Источники (официальная документация)

- HashiCorp Vault — домен `developer.hashicorp.com`, раздел «Vault / Docs / Concepts» (Secrets engines, Policies, Auth methods); поиск: `vault kv secrets engine policies`.
- GitLab Docs — домен `docs.gitlab.com`, раздел «CI/CD / Variables» (masked, protected) и «CI/CD / Pipelines»; поиск: `gitlab ci protected variables`.
- Sigstore cosign — домен `docs.sigstore.dev`, раздел «Signing containers / Keyless»; поиск: `cosign sign verify container`.
- Harbor — домен `goharbor.io`, раздел «Docs / User guide» (Projects, RBAC, Vulnerability scanning); поиск: `harbor project rbac scanning`.
- Docker — домен `docs.docker.com`, раздел «Engine / Reference / Command line / docker inspect» и «Build / BuildKit secrets»; поиск: `docker buildkit secrets`.
- NIST SP 800-204D «Strategies for the Integration of Software Supply Chain Security» — домен `csrc.nist.gov` [ПРОВЕРИТЬ актуальную редакцию]; поиск: `NIST software supply chain security 800-204D`.
- Российские аналоги (для общего развития, детали `[ПРОВЕРИТЬ]`): «КриптоПро Secret Storage», «Сфера.Реестр» — официальные сайты производителей; поиск: `российский реестр образов контейнеров ГОСТ`.
