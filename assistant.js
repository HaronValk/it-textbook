/* ИИ-ассистент для учебника: DeepSeek напрямую из браузера.
   Ключ API хранится только в твоём браузере (localStorage), зашифрованным PIN-кодом (PBKDF2 + AES-GCM).
   В репозитории и на сервере ключа нет. */
(function () {
  "use strict";
  if (window.__vaLoaded) return;
  window.__vaLoaded = true;

  var LS_CFG = "va_cfg", LS_ENC = "va_key_enc", LS_PLAIN = "va_key_plain";
  var cfg = Object.assign(
    { endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-flash", thinking: false, page: true },
    loadJson(LS_CFG) || {}
  );
  var apiKey = null, history = [], abortCtl = null, busy = false, standText = null;
  try { apiKey = sessionStorage.getItem("va_sess_key"); history = JSON.parse(sessionStorage.getItem("va_hist")) || []; } catch (e) { /* нет sessionStorage */ }
  function persist() { try { sessionStorage.setItem("va_hist", JSON.stringify(history.slice(-40))); } catch (e) {} }
  function setKey(k) { apiKey = k; try { sessionStorage.setItem("va_sess_key", k); } catch (e) {} }
  function lock() { apiKey = null; history = []; try { sessionStorage.removeItem("va_sess_key"); sessionStorage.removeItem("va_hist"); } catch (e) {} }
  var hasCrypto = !!(window.crypto && window.crypto.subtle);

  function loadJson(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function saveCfg() { localStorage.setItem(LS_CFG, JSON.stringify(cfg)); }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k.indexOf("on") === 0) n[k] = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }

  /* ---------- шифрование ключа PIN-кодом ---------- */
  function b64(buf) { var s = ""; new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); }); return btoa(s); }
  function unb64(s) { var a = atob(s), u = new Uint8Array(a.length); for (var i = 0; i < a.length; i++) u[i] = a.charCodeAt(i); return u; }
  async function deriveKey(pin, salt) {
    var base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: salt, iterations: 250000, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encryptKey(key, pin) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    var k = await deriveKey(pin, salt);
    var ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, k, new TextEncoder().encode(key));
    return { salt: b64(salt), iv: b64(iv), data: b64(ct) };
  }
  async function decryptKey(blob, pin) {
    var k = await deriveKey(pin, unb64(blob.salt));
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, k, unb64(blob.data));
    return new TextDecoder().decode(pt);
  }

  /* ---------- интерфейс ---------- */
  var fab = el("button", { id: "va-fab", type: "button", title: "ИИ-ассистент", "aria-label": "ИИ-ассистент" }, ["ИИ"]);
  var title = el("strong", {}, ["ИИ-ассистент"]);
  var btnSettings = el("button", { type: "button", title: "Настройки", "aria-label": "Настройки" }, ["⚙"]);
  var btnClear = el("button", { type: "button", title: "Очистить диалог", "aria-label": "Очистить диалог" }, ["🗑"]);
  var btnLock = el("button", { type: "button", title: "Заблокировать (выйти)", "aria-label": "Заблокировать" }, ["🔒"]);
  var btnClose = el("button", { type: "button", title: "Закрыть", "aria-label": "Закрыть" }, ["✕"]);
  var head = el("div", { id: "va-head" }, [title, el("span", { class: "va-spacer" }), btnSettings, btnClear, btnLock, btnClose]);
  var body = el("div", { id: "va-body" });
  var panel = el("div", { id: "va-panel", role: "dialog" }, [head, body]);

  function mount() { document.body.appendChild(fab); document.body.appendChild(panel); }
  if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);

  function setView(nodes) { body.textContent = ""; nodes.forEach(function (n) { body.appendChild(n); }); }
  function note(text, cls) { return el("p", { class: "va-note " + (cls || "") }, [text]); }

  function showSetup(msg) {
    var keyIn = el("input", { type: "password", placeholder: "API-ключ DeepSeek (sk-...)", autocomplete: "off" });
    var pinIn = el("input", { type: "password", placeholder: "Придумай PIN / пароль", autocomplete: "new-password" });
    var out = note(msg || "", "va-err");
    var save = el("button", { type: "button", class: "va-btn", onclick: async function () {
      var k = keyIn.value.trim(), p = pinIn.value;
      if (!k) { out.textContent = "Введи API-ключ."; return; }
      if (hasCrypto) {
        if (p.length < 4) { out.textContent = "PIN минимум 4 символа."; return; }
        localStorage.setItem(LS_ENC, JSON.stringify(await encryptKey(k, p)));
        localStorage.removeItem(LS_PLAIN);
      } else {
        localStorage.setItem(LS_PLAIN, k);
      }
      setKey(k); showChat();
    } }, ["Сохранить"]);
    var lines = [note("Ключ хранится только в этом браузере" + (hasCrypto ? ", зашифрованный твоим PIN. PIN не сохраняется." :
      ". ВНИМАНИЕ: страница открыта без https, шифрование недоступно, ключ лежит открытым текстом.")), keyIn];
    if (hasCrypto) lines.push(pinIn);
    lines.push(save, out);
    setView(lines);
  }

  function showUnlock(msg) {
    var pinIn = el("input", { type: "password", placeholder: "PIN / пароль", autocomplete: "current-password" });
    var out = note(msg || "", "va-err");
    async function go() {
      try { setKey(await decryptKey(loadJson(LS_ENC), pinIn.value)); showChat(); }
      catch (e) { out.textContent = "Неверный PIN."; pinIn.value = ""; }
    }
    pinIn.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
    setView([note("Введи PIN, чтобы разблокировать ассистента."), pinIn, el("button", { type: "button", class: "va-btn", onclick: go }, ["Открыть"]), out]);
    setTimeout(function () { pinIn.focus(); }, 0);
  }

  function showSettings() {
    var ep = el("input", { type: "text", value: cfg.endpoint });
    var md = el("input", { type: "text", value: cfg.model });
    var th = el("input", { type: "checkbox" }); th.checked = !!cfg.thinking;
    var pg = el("input", { type: "checkbox" }); pg.checked = !!cfg.page;
    setView([
      el("label", {}, ["Адрес API", ep]),
      el("label", {}, ["Модель", md]),
      el("label", { class: "va-check" }, [th, " Рассуждение (дороже и медленнее)"]),
      el("label", { class: "va-check" }, [pg, " Передавать текст текущей страницы"]),
      el("button", { type: "button", class: "va-btn", onclick: function () {
        cfg.endpoint = ep.value.trim() || cfg.endpoint; cfg.model = md.value.trim() || cfg.model;
        cfg.thinking = th.checked; cfg.page = pg.checked; saveCfg(); showChat();
      } }, ["Сохранить"]),
      el("button", { type: "button", class: "va-btn va-danger", onclick: function () {
        localStorage.removeItem(LS_ENC); localStorage.removeItem(LS_PLAIN); lock(); showSetup("Ключ удалён. Введи новый.");
      } }, ["Забыть ключ / сменить PIN"]),
      el("button", { type: "button", class: "va-btn", onclick: showChat }, ["Назад"])
    ]);
  }

  function renderMd(node, text) {
    node.textContent = "";
    text.split("```").forEach(function (part, i) {
      if (i % 2 === 1) {
        var nl = part.indexOf("\n");
        node.appendChild(el("pre", {}, [el("code", {}, [(nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, "")])]));
      } else if (part.trim()) {
        part.split(/\n{2,}/).forEach(function (par) {
          if (!par.trim()) return;
          var p = el("p", {});
          par.split(/(`[^`\n]+`)/).forEach(function (s) {
            if (s.length > 2 && s[0] === "`" && s.slice(-1) === "`") p.appendChild(el("code", {}, [s.slice(1, -1)]));
            else p.appendChild(document.createTextNode(s));
          });
          node.appendChild(p);
        });
      }
    });
  }

  var list, input, sendBtn;
  function addMsg(role, text) {
    var b = el("div", { class: "va-msg va-" + role });
    if (role === "assistant") renderMd(b, text); else b.textContent = text;
    list.appendChild(b); list.scrollTop = list.scrollHeight; return b;
  }

  function showChat() {
    list = el("div", { id: "va-list" });
    input = el("textarea", { id: "va-input", rows: "2", placeholder: "Вопрос по главе… (Enter — отправить, Shift+Enter — перенос)" });
    sendBtn = el("button", { type: "button", id: "va-send", class: "va-btn", onclick: function () { if (busy) stop(); else send(); } }, ["➤"]);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
    setView([list, el("div", { id: "va-foot" }, [input, sendBtn])]);
    if (!history.length) list.appendChild(note("Спроси про шаг, ошибку или команду. Выдели текст на странице, и он уйдёт вместе с вопросом."));
    history.forEach(function (m) { addMsg(m.role, m.content); });
    setTimeout(function () { input.focus(); }, 0);
  }

  async function getStand() {
    if (standText !== null) return standText;
    try {
      var base = (window.__md_scope && window.__md_scope.href) || new URL(".", location.href).href;
      var r = await fetch(new URL("assets/stand.txt", base).href);
      standText = r.ok ? (await r.text()).slice(0, 9000) : "";
    } catch (e) { standText = ""; }
    return standText;
  }

  async function systemPrompt() {
    var s = "Ты — личный ассистент-наставник по учебнику ИТ (L1 Helpdesk → L2 → сисадмин → DevOps) для одного читателя из Москвы. " +
      "Отвечай по-русски, коротко и по делу, с конкретными командами. Не выдумывай ключи команд, параметры и пункты меню; если не уверен, " +
      "так и скажи и предложи, как проверить. Если в тексте главы, возможно, ошибка или она расходится со стендом, укажи это. " +
      "Источник истины по стенду — описание ниже.\n\n=== СТЕНД ===\n" + (await getStand());
    if (cfg.page) {
      var art = document.querySelector("article");
      s += "\n\n=== ТЕКУЩАЯ СТРАНИЦА: " + document.title + " ===\n" + (art ? art.innerText : "").slice(0, 30000);
    }
    return s;
  }

  function stop() { if (abortCtl) abortCtl.abort(); }

  async function send() {
    var q = input.value.trim();
    if (!q || busy) return;
    var sel = String(window.getSelection ? window.getSelection() : "").trim();
    var content = sel ? "Выделенный фрагмент страницы:\n" + sel.slice(0, 4000) + "\n\nВопрос: " + q : q;
    input.value = ""; busy = true; sendBtn.textContent = "■";
    if (list.querySelector(".va-note")) list.textContent = "";
    addMsg("user", q);
    history.push({ role: "user", content: content }); persist();
    var bubble = addMsg("assistant", "…"), acc = "";
    abortCtl = new AbortController();
    try {
      var msgs = [{ role: "system", content: await systemPrompt() }].concat(history.slice(-12));
      var reqBody = { model: cfg.model, messages: msgs, stream: true, max_tokens: cfg.thinking ? 8000 : 2000 };
      if (cfg.thinking) { reqBody.thinking = { type: "enabled" }; reqBody.reasoning_effort = "high"; }
      else { reqBody.thinking = { type: "disabled" }; reqBody.temperature = 0.3; }
      var resp = await fetch(cfg.endpoint, {
        method: "POST", signal: abortCtl.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + apiKey },
        body: JSON.stringify(reqBody)
      });
      if (!resp.ok) {
        var hint = resp.status === 401 ? "Неверный ключ API." : resp.status === 402 ? "На балансе DeepSeek не хватает средств." :
          resp.status === 429 ? "Слишком много запросов, подожди." : "Ошибка " + resp.status + ".";
        throw new Error(hint + " " + (await resp.text()).slice(0, 200));
      }
      var reader = resp.body.getReader(), dec = new TextDecoder(), buf = "";
      for (;;) {
        var r = await reader.read();
        if (r.done) break;
        buf += dec.decode(r.value, { stream: true });
        var lines = buf.split("\n"); buf = lines.pop();
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i].trim();
          if (ln.indexOf("data:") !== 0) continue;
          var data = ln.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            var d = JSON.parse(data).choices[0].delta;
            if (d && d.content) { acc += d.content; renderMd(bubble, acc); list.scrollTop = list.scrollHeight; }
          } catch (e) { /* неполный кусок */ }
        }
      }
      history.push({ role: "assistant", content: acc || "(пустой ответ)" }); persist();
      if (!acc) renderMd(bubble, "(пустой ответ)");
    } catch (e) {
      if (e.name === "AbortError") {
        history.push({ role: "assistant", content: acc || "(остановлено)" }); persist();
        if (!acc) renderMd(bubble, "(остановлено)");
      } else {
        history.pop(); persist();
        var msg = (e instanceof TypeError)
          ? "Не удалось связаться с API (сеть или CORS). Проверь интернет; если ошибка повторяется, браузер блокирует прямой запрос, и нужен прокси (настройки → адрес API)."
          : e.message;
        bubble.classList.add("va-error"); bubble.textContent = msg;
      }
    } finally { busy = false; abortCtl = null; sendBtn.textContent = "➤"; }
  }

  function openPanel() {
    panel.style.display = "flex"; fab.style.display = "none";
    if (apiKey) { if (!list || !list.isConnected) showChat(); return; }
    if (localStorage.getItem(LS_ENC) && hasCrypto) showUnlock();
    else if (localStorage.getItem(LS_PLAIN)) { setKey(localStorage.getItem(LS_PLAIN)); showChat(); }
    else showSetup();
  }
  function closePanel() { stop(); panel.style.display = "none"; fab.style.display = ""; }

  fab.onclick = openPanel; btnClose.onclick = closePanel;
  btnLock.onclick = function () { lock(); closePanel(); };
  btnSettings.onclick = function () { if (apiKey) showSettings(); };
  btnClear.onclick = function () { history = []; persist(); if (apiKey) showChat(); };
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && panel.style.display === "flex") closePanel(); });
})();
