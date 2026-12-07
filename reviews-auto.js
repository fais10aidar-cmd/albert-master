/**
 * reviews-auto.js — автообновление отзывов с Авито для сайта Мастера Альберта.
 *
 * Как работает:
 * 1. При открытии сайта скрипт смотрит в кэш браузера (localStorage).
 *    Если кэшу меньше 48 часов — отзывы показываются из кэша, запросов нет.
 * 2. Если кэш старше двух суток — скрипт забирает свежие отзывы со страницы
 *    бренда на Авито через публичный CORS-прокси и обновляет блок.
 * 3. Если Авито или прокси недоступны — на сайте остаются те отзывы,
 *    что вшиты ниже (FALLBACK), блок никогда не пустеет.
 *
 * Обновить отзывы вручную = поправить массив FALLBACK и перезалить этот файл.
 */
(function () {
  "use strict";

  var AVITO_URL = "https://www.avito.ru/brands/eb6c83981636d6b3795a57fbe4f02b77";
  var LIMIT = 3;                    // сколько последних отзывов показывать
  var TTL = 48 * 60 * 60 * 1000;    // обновлять раз в 48 часов
  var CACHE_KEY = "albertAvitoReviews";

  // Запасные отзывы (последние на момент 05.12). Показываются, если Авито недоступно.
  var FALLBACK = [
    { name: "Женя Анатольевич", date: "5 декабря", text: "«Очистили и нашли проблему»" },
    { name: "Александр Пищаев", date: "3 декабря", text: "«Договорились ко времени — приехал даже пораньше. Работа была выполнена на 100%. Благодарю за работу. Советую 👍»" },
    { name: "Дарья", date: "30 ноября", text: "«Работа выполнена. Все хорошо»" }
  ];

  /* ---------- Рендер ---------- */

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function cardHtml(r) {
    var letter = (r.name || "К").trim().charAt(0).toUpperCase();
    var meta = r.date ? r.date + " · Сделка состоялась" : "Сделка состоялась";
    return '<div class="review-card">' +
      '<div class="review-head">' +
        '<div class="review-avatar">' + esc(letter) + "</div>" +
        "<div>" +
          '<div class="review-name">' + esc(r.name) + "</div>" +
          '<div class="review-meta">' + esc(meta) + "</div>" +
        "</div>" +
      "</div>" +
      '<div class="review-stars">★★★★★</div>' +
      '<div class="review-text">«' + esc(String(r.text).replace(/^[«"]|[»"]$/g, "")) + "»</div>" +
    "</div>";
  }

  function render(list) {
    var grid = document.querySelector(".reviews-grid");
    if (!grid || !list || !list.length) return;
    grid.innerHTML = list.slice(0, LIMIT).map(cardHtml).join("");
  }

  /* ---------- Кэш ---------- */

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !data.list || !data.list.length) return null;
      return data;
    } catch (e) { return null; }
  }

  function writeCache(list) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), list: list }));
    } catch (e) { /* приватный режим — не страшно */ }
  }

  /* ---------- Парсинг страницы Авито ---------- */

  // Пытаемся вытащить window.__initialState__ = {...} целиком
  function extractInitialState(html) {
    var marker = /window\.__initialState__\s*=\s*/.exec(html);
    if (!marker) return null;
    var i = marker.index + marker[0].length;
    if (html[i] !== "{") return null;
    var depth = 0, inStr = false, escNext = false;
    for (var j = i; j < html.length && j - i < 3000000; j++) {
      var c = html[j];
      if (escNext) { escNext = false; continue; }
      if (c === "\\") { if (inStr) escNext = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") depth++;
      else if (c === "}") { depth--; if (depth === 0) return html.slice(i, j + 1); }
    }
    return null;
  }

  function tryParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }

  function looksLikeReview(o) {
    var text = null, name = null, rating = null, ts = null;
    for (var k in o) {
      if (typeof o[k] !== "string" && typeof o[k] !== "number") continue;
      var lk = k.toLowerCase();
      if (text === null && typeof o[k] === "string" &&
          ["text", "message", "reviewtext", "content", "body"].indexOf(lk) !== -1 &&
          o[k].trim().length >= 8) text = o[k];
      if (name === null && typeof o[k] === "string" &&
          ["name", "username", "author", "nickname", "user"].indexOf(lk) !== -1 &&
          o[k].trim().length >= 2 && o[k].trim().length <= 60) name = o[k];
      if (rating === null && typeof o[k] === "number" &&
          ["rating", "score", "stars", "value"].indexOf(lk) !== -1 &&
          o[k] >= 1 && o[k] <= 5) rating = o[k];
      if (ts === null && typeof o[k] === "number" && o[k] > 1e12) ts = o[k]; // метка времени в мс
    }
    if (text === null) return null;
    // отсекаем служебные тексты: слишком длинные или без кириллицы
    if (text.length > 600) return null;
    if (!/[а-яё]/i.test(text)) return null;
    return {
      name: name || "Клиент",
      text: text,
      rating: rating === null ? 5 : rating,
      ts: ts
    };
  }

  function collectReviews(obj, out) {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
      for (var i = 0; i < obj.length; i++) collectReviews(obj[i], out);
      return;
    }
    var r = looksLikeReview(obj);
    if (r) out.push(r);
    for (var k in obj) collectReviews(obj[k], out);
  }

  // Запасной вариант: ищем пары "text" в JSON-подобных кусках страницы
  function extractByTextRegex(html) {
    var out = [];
    var re = /"text"\s*:\s*"((?:[^"\\]|\\.){8,600})"/g, m;
    while ((m = re.exec(html)) !== null) {
      var t;
      try { t = JSON.parse('"' + m[1] + '"'); } catch (e) { continue; }
      if (!/[а-яё]/i.test(t)) continue;
      out.push({ name: "Клиент", text: t, rating: 5, ts: null });
    }
    return out;
  }

  function parsePage(html) {
    var stateStr = extractInitialState(html);
    var found = [];
    if (stateStr) {
      var st = tryParse(stateStr);
      if (st) collectReviews(st, found);
    }
    if (!found.length) found = extractByTextRegex(html);
    if (!found.length) return null;
    // убираем дубли по тексту
    var seen = {}, uniq = [];
    found.forEach(function (r) {
      var key = r.text.trim().slice(0, 80);
      if (seen[key]) return;
      seen[key] = 1; uniq.push(r);
    });
    // свежие вперёд
    uniq.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    return uniq;
  }

  /* ---------- Загрузка через публичные CORS-прокси ---------- */

  var PROXIES = [
    function (url) { return "https://api.allorigins.win/raw?url=" + encodeURIComponent(url); },
    function (url) { return "https://corsproxy.io/?url=" + encodeURIComponent(url); }
  ];

  function fetchViaProxy(make, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (ctl) ctl.abort(); reject(new Error("timeout"));
      }, timeoutMs || 15000);
      fetch(make(AVITO_URL), ctl ? { signal: ctl.signal } : {})
        .then(function (resp) {
          clearTimeout(timer);
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          return resp.text();
        })
        .then(function (html) { resolve(html); })
        .catch(function (err) { clearTimeout(timer); reject(err); });
    });
  }

  function loadFresh() {
    var i = 0;
    function attempt() {
      if (i >= PROXIES.length) return Promise.reject(new Error("все прокси недоступны"));
      return fetchViaProxy(PROXIES[i++], 15000).then(function (html) {
        var list = parsePage(html);
        if (!list || !list.length) throw new Error("отзывы не найдены в разметке");
        return list;
      }).catch(attempt);
    }
    return attempt();
  }

  /* ---------- Форматирование даты ---------- */

  var MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря"];

  function fmtDate(ts) {
    if (!ts) return "";
    var d = new Date(ts);
    return d.getDate() + " " + MONTHS[d.getMonth()];
  }

  /* ---------- Запуск ---------- */

  function beautify(list) {
    return list.slice(0, LIMIT).map(function (r) {
      return {
        name: r.name,
        text: r.text,
        date: fmtDate(r.ts) || r.date || ""
      };
    });
  }

  function start() {
    var cache = readCache();
    if (cache && Date.now() - cache.t < TTL) {
      render(beautify(cache.list));
      return;
    }
    loadFresh().then(function (list) {
      var pretty = beautify(list);
      render(pretty);
      writeCache(pretty);
    }).catch(function () {
      // сеть/разметка недоступны: показываем то, что есть
      if (cache) render(beautify(cache.list));
      else render(FALLBACK);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
