/* Вайб-квиз v3 — движок тренажёра терминов, английского в коде и вайб-кодинга.
 * Без фреймворков и сборки: vanilla JS, localStorage, офлайн PWA.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "vibe-quiz.progress.v1";
  var BOX_INTERVALS_DAYS = [0, 1, 2, 4, 8, 16];
  var REQUEUE_OFFSET = 3;
  var QUICK_SIZE = 10, EXAM_SIZE = 20, WEAK_SIZE = 10, PHRASE_SIZE = 12,
      SCENARIO_SIZE = 10, BUILDER_SIZE = 8, CRITIQUE_SIZE = 10, TYPING_SIZE = 10, LISTENING_SIZE = 10;
  var SESSIONS_KEPT = 50;
  var KIND_LABELS = {
    quick: "Быстрая сессия",
    english: "Английский в коде",
    builder: "Конструктор EN-промпта",
    critique: "Улучши промпт",
    typing: "Ввод команды / термина",
    listening: "Аудирование EN",
    scenarios: "Практика: ситуации",
    category: "По категории",
    workflow: "Цепочка вайб-кодинга",
    weak: "Слабые места",
    exam: "Экзамен",
    phrases: "Фразы для агента",
  };

  // ---------- Утилиты ----------

  function $(id) { return document.getElementById(id); }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rnd) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function dayIndex(ts) { return Math.floor(ts / 86400000); }

  function todayLocal() {
    var d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function fmtDate(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit" }) +
      " " + d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var canSpeak = (typeof window !== "undefined") && ("speechSynthesis" in window) &&
    (typeof SpeechSynthesisUtterance === "function");

  function speakEn(text, rate) {
    if (!canSpeak || !text) return;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(String(text));
      u.lang = "en-US";
      u.rate = rate || 0.95;
      window.speechSynthesis.speak(u);
    } catch (e) { /* браузер без голосов */ }
  }

  function audioBtnHtml(text, label, rate) {
    if (!canSpeak || !text) return "";
    return '<button type="button" class="mini-btn" data-speak="' + escapeHtml(text) + '"' +
      (rate ? ' data-rate="' + rate + '"' : "") +
      ' aria-label="Озвучить на английском">🔊 ' + escapeHtml(label || "EN") + "</button>";
  }

  function copyText(text, btn) {
    var done = function () {
      if (!btn) return;
      var orig = btn.dataset.origLabel || btn.textContent;
      btn.dataset.origLabel = orig;
      btn.textContent = "Скопировано ✓";
      setTimeout(function () { btn.textContent = orig; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        fallbackCopy(text);
        done();
      });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    } catch (e) { /* игнор */ }
  }

  function cleanSpeakTerm(termStr) {
    return String(termStr || "").split(" или ")[0].replace(/\s*\([^)]*\)/g, "").trim();
  }

  function normAnswer(s) {
    return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function acceptedTypingAnswers(termObj) {
    var raw = String(termObj.term || "");
    var parts = raw.split(" или ");
    var set = [];
    parts.forEach(function (p) {
      var n = normAnswer(p);
      if (n && set.indexOf(n) === -1) set.push(n);
      var noParen = normAnswer(p.replace(/\s*\([^)]*\)/g, ""));
      if (noParen && set.indexOf(noParen) === -1) set.push(noParen);
      if (p.indexOf("/") !== -1) {
        p.split("/").forEach(function (sub) {
          var ns = normAnswer(sub);
          if (ns.length >= 2 && set.indexOf(ns) === -1) set.push(ns);
        });
      }
    });
    (termObj.aliases || []).forEach(function (a) {
      var na = normAnswer(a);
      if (na && set.indexOf(na) === -1) set.push(na);
    });
    return set;
  }

  // ---------- Состояние ----------

  var bank = null;
  var termsById = {};
  var settings = defaultSettings();
  var progress = { terms: {}, items: {}, favorites: {}, sessions: [], daily: {} };
  var storageOk = true;
  var session = null;
  var studyState = { tab: "terms", query: "", category: "all", filter: "all", phraseCat: "all", onlyFavs: false };

  function defaultSettings() {
    return { options: 2, direction: "term-def", dailyGoal: 20, phraseLang: "en", theme: "light" };
  }

  function applyTheme() {
    var dark = settings.theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    var btn = $("btn-theme");
    if (btn) btn.textContent = dark ? "☀️" : "🌙";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0D1724" : "#16324F");
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.terms && parsed.sessions) {
          progress = {
            terms: parsed.terms,
            items: parsed.items || {},
            favorites: parsed.favorites || {},
            sessions: parsed.sessions.slice(-SESSIONS_KEPT),
            daily: parsed.daily || {},
          };
        }
      }
      var s = localStorage.getItem(STORAGE_KEY + ".settings");
      if (s) {
        var ps = JSON.parse(s);
        var def = defaultSettings();
        for (var k in def) {
          if (ps && ps[k] !== undefined) settings[k] = ps[k];
        }
      }
    } catch (e) {
      storageOk = false;
    }
    applyTheme();
    if (!storageOk) {
      var warn = $("storage-warn");
      warn.innerHTML = '<div class="warn-banner">Прогресс не сохранится: браузер в приватном режиме или localStorage недоступен.</div>';
    }
  }

  function saveState() {
    if (!storageOk) return;
    try {
      progress.sessions = progress.sessions.slice(-SESSIONS_KEPT);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
      localStorage.setItem(STORAGE_KEY + ".settings", JSON.stringify(settings));
    } catch (e) {
      if (e && /quota|security/i.test(String(e))) storageOk = false;
    }
  }

  function initStorageDefensively() {
    try {
      localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      storageOk = false;
      return;
    }
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) JSON.parse(raw);
    } catch (e) {
      try {
        localStorage.setItem(STORAGE_KEY + ".bak", raw);
        localStorage.removeItem(STORAGE_KEY);
      } catch (e2) { /* пусто */ }
    }
  }

  function termState(id) {
    if (!progress.terms[id]) {
      progress.terms[id] = { box: 0, due: 0, seen: 0, correct: 0, wrong: 0, lastSeen: 0 };
    }
    return progress.terms[id];
  }

  function itemState(id) {
    if (!progress.items[id]) {
      progress.items[id] = { box: 0, due: 0, seen: 0, correct: 0, wrong: 0, lastSeen: 0 };
    }
    return progress.items[id];
  }

  function applySrsToBucket(bucketFn, id, correct) {
    var s = bucketFn(id);
    s.seen++;
    s.lastSeen = Date.now();
    if (correct) {
      s.correct++;
      s.box = Math.min(BOX_INTERVALS_DAYS.length - 1, s.box + 1);
      s.due = todayLocal() + BOX_INTERVALS_DAYS[s.box] * 86400000;
    } else {
      s.wrong++;
      s.box = 0;
      s.due = Date.now();
    }
  }

  function applySrs(termId, correct) { applySrsToBucket(termState, termId, correct); }
  function applyItemSrs(itemId, correct) { applySrsToBucket(itemState, itemId, correct); }

  function sortDueFirst(list, bucketFn, rnd) {
    var now = Date.now();
    var copy = list.slice();
    shuffle(copy, rnd); // разнообразие среди равных по приоритету
    copy.sort(function (a, b) {
      var sa = bucketFn(a.id), sb = bucketFn(b.id);
      if (sa.due <= now && sb.due <= now) return sa.box - sb.box;
      if (sa.due <= now) return -1;
      if (sb.due <= now) return 1;
      return sa.due - sb.due;
    });
    return copy;
  }

  // ---------- Банк ----------

  function loadBank(done) {
    if (window.VIBE_BANK) {
      done(window.VIBE_BANK);
      return;
    }
    fetch("assets/data/terms.json", { cache: "no-cache" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(done)
      .catch(function (e) { showFatal(e); });
  }

  function showFatal(e) {
    document.querySelectorAll(".screen").forEach(function (s) { s.classList.remove("active"); });
    $("screen-error").classList.add("active");
    $("error-text").textContent = "Файл assets/data/terms.json не прочитан: " + (e && e.message ? e.message : e);
  }

  function indexBank() {
    termsById = {};
    bank.terms.forEach(function (t) { termsById[t.id] = t; });
  }

  // ---------- Дистракторы ----------

  function tokens(text) {
    return text.toLowerCase().split(/[^a-zа-яё0-9+]+/).filter(function (t) { return t.length > 1; });
  }

  function similarity(a, b) {
    var ta = tokens(a.term), tb = tokens(b.term);
    var setA = {}, i;
    for (i = 0; i < ta.length; i++) setA[ta[i]] = true;
    var shared = 0;
    for (i = 0; i < tb.length; i++) if (setA[tb[i]]) shared++;
    var union = ta.length + tb.length - shared;
    var score = union ? shared / union : 0;
    if (a.kind === b.kind) score += 0.15;
    var la = a.term.length, lb = b.term.length;
    score += Math.max(0, 1 - Math.abs(la - lb) / Math.max(la, lb)) * 0.1;
    if (a.term.split(" ")[0] === b.term.split(" ")[0]) score += 0.3;
    return score;
  }

  function pickDistractors(answer, count, rnd, pool) {
    var candidates = pool.filter(function (t) { return t.id !== answer.id; });
    if (candidates.length < count) {
      candidates = bank.terms.filter(function (t) { return t.id !== answer.id; });
    }
    candidates.sort(function (x, y) {
      return similarity(answer, y) - similarity(answer, x);
    });
    var top = candidates.slice(0, Math.max(count * 3, count + 4));
    shuffle(top, rnd);
    return top.slice(0, count);
  }

  function pickPhraseDistractors(answer, count, rnd) {
    var sameCat = bank.phrases.filter(function (p) { return p.id !== answer.id && p.category === answer.category; });
    var other = bank.phrases.filter(function (p) { return p.id !== answer.id && p.category !== answer.category; });
    shuffle(sameCat, rnd);
    shuffle(other, rnd);
    return sameCat.concat(other).slice(0, count);
  }

  // ---------- Набор карточек сессии ----------

  function buildTermQueue(mode, arg) {
    var pool = bank.terms;
    if (mode === "category") {
      pool = pool.filter(function (t) { return t.category === arg; });
    } else if (mode === "workflow") {
      var wf = (bank.workflows || []).filter(function (w) { return w.id === arg; })[0];
      if (!wf) return [];
      return wf.termIds.map(function (id) { return termsById[id]; }).filter(Boolean);
    } else if (mode === "english") {
      pool = pool.filter(function (t) { return !!t.enCloze; });
    } else if (mode === "typing") {
      // Приоритет командам и коротким ключевым терминам
      var cmds = pool.filter(function (t) { return t.kind === "command" || cleanSpeakTerm(t.term).length <= 16; });
      if (cmds.length >= TYPING_SIZE) pool = cmds;
    }

    var rnd = session.rnd;
    if (mode === "weak") {
      var scored = pool.map(function (t) {
        var s = termState(t.id);
        var bad = s.wrong / (s.seen || 1);
        return { t: t, key: s.seen === 0 ? -1 : bad };
      }).sort(function (a, b) { return b.key - a.key; });
      return shuffle(scored.slice(0, WEAK_SIZE).map(function (x) { return x.t; }), rnd);
    }

    var sorted = sortDueFirst(pool, termState, rnd);
    if (mode === "category") return sorted;
    var size = mode === "exam" ? EXAM_SIZE
      : mode === "typing" ? TYPING_SIZE
      : mode === "listening" ? LISTENING_SIZE
      : QUICK_SIZE;
    return sorted.slice(0, size);
  }

  // ---------- Сессия ----------

  function startSession(mode, arg) {
    session = {
      mode: mode,
      arg: arg || null,
      rnd: mulberry32((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0),
      queue: [],
      answered: 0,
      totalPlanned: 0,
      correct: 0,
      wrongIds: {},
      byCategory: {},
      examLog: [],
      current: null,
      locked: false,
      builderState: null,
      typingHintLevel: 0,
    };

    if (mode === "phrases") {
      var phrases = sortDueFirst(bank.phrases, itemState, session.rnd);
      session.queue = phrases.slice(0, PHRASE_SIZE).map(function (p) { return { phrase: p }; });
    } else if (mode === "builder") {
      var chunked = bank.phrases.filter(function (p) { return p.chunks && p.chunks.length >= 3; });
      var orderedB = sortDueFirst(chunked, itemState, session.rnd);
      session.queue = orderedB.slice(0, BUILDER_SIZE).map(function (p) { return { builder: p }; });
    } else if (mode === "critique") {
      var pcs = sortDueFirst(bank.promptCritiques || [], itemState, session.rnd);
      session.queue = pcs.slice(0, CRITIQUE_SIZE).map(function (pc) { return { critique: pc }; });
    } else if (mode === "scenarios") {
      var scs = sortDueFirst(bank.scenarios || [], itemState, session.rnd);
      session.queue = scs.slice(0, SCENARIO_SIZE).map(function (sc) { return { scenario: sc }; });
    } else {
      session.queue = buildTermQueue(mode, arg).map(function (t) { return { term: t }; });
    }

    if (session.queue.length === 0) { showScreen("home"); return; }
    session.totalPlanned = session.queue.length;
    showScreen("session");
    nextCard();
  }

  function nextCard() {
    var card = session.queue.shift();
    if (!card) { finishSession(); return; }
    session.current = card;
    session.locked = false;
    session.builderState = null;
    session.typingHintLevel = 0;
    renderCard(card);
  }

  function effectiveDirection() {
    if (session.mode === "english") return "en-cloze";
    return settings.direction;
  }

  function updateSessionHeader(catTitle) {
    $("session-info").textContent =
      (KIND_LABELS[session.mode] || session.mode) +
      (catTitle && session.mode !== "category" ? " · " + catTitle : "") +
      " · " + (session.answered + 1) + " / " + session.totalPlanned;
    var pct = Math.round((session.answered / session.totalPlanned) * 100);
    var bar = $("session-bar");
    bar.setAttribute("aria-valuenow", String(pct));
    bar.firstElementChild.style.width = pct + "%";
  }

  function renderCard(card) {
    var snippetEl = $("q-snippet");
    snippetEl.hidden = true;
    snippetEl.className = "snippet";
    snippetEl.textContent = "";
    $("interactive-slot").innerHTML = "";
    $("options").innerHTML = "";
    $("feedback-slot").innerHTML = "";
    $("q-audio-slot").innerHTML = "";
    $("q-meta").innerHTML = "";
    $("q-text").className = "q-text";

    if (card.builder) { renderBuilderCard(card.builder); return; }
    if (card.critique) { renderCritiqueCard(card.critique); return; }
    if (session.mode === "typing" && card.term) { renderTypingCard(card.term); return; }
    if (session.mode === "listening" && card.term) { renderListeningCard(card.term); return; }

    var isPhrase = !!card.phrase;
    var isScenario = !!card.scenario;
    var opts = settings.options;
    var dir = effectiveDirection();
    var questionText = "", kindLabel = "", metaHtml = "", audioHtml = "";
    var choices = [];
    var catTitle = "";

    if (isScenario) {
      var sc = card.scenario;
      kindLabel = "Практика · " + sc.category;
      questionText = sc.situation;
      snippetEl.textContent = sc.snippet;
      snippetEl.hidden = false;
      catTitle = sc.category;
      choices = sc.options.map(function (text, idx) {
        return { id: String(idx), label: text, isRight: idx === sc.correctIndex };
      });
      shuffle(choices, session.rnd);
    } else if (isPhrase) {
      var p = card.phrase;
      var pl = settings.phraseLang || "en";
      catTitle = p.category;
      if (pl === "ru-en") {
        kindLabel = "Фраза для агента · RU → EN";
        questionText = p.text;
        metaHtml = '<span class="note">Ситуация: ' + escapeHtml(p.use) + "</span>";
      } else if (pl === "en") {
        kindLabel = "Фраза для агента · Ситуация → EN";
        questionText = "Когда пригодится: " + p.use;
      } else {
        kindLabel = "Фраза для агента · Ситуация → RU";
        questionText = "Когда пригодится: " + p.use;
      }
      var pDist = pickPhraseDistractors(p, opts - 1, session.rnd);
      var pAll = pDist.concat([p]);
      shuffle(pAll, session.rnd);
      choices = pAll.map(function (item) {
        return { id: item.id, label: pl === "ru" ? item.text : item.en, isRight: item.id === p.id };
      });
    } else {
      var t = card.term;
      var cat = bank.categories.filter(function (c) { return c.id === t.category; })[0];
      catTitle = cat ? cat.title : "";

      if (dir === "en-cloze" && t.enCloze) {
        kindLabel = "Английский в коде · Вставь термин";
        questionText = t.enCloze;
        metaHtml = '<span class="note">Перевод смысла: ' + escapeHtml(t.enUsageRu || t.definition) + "</span>";
        $("q-text").className = "q-text en-cloze";
      } else if (dir === "def-term") {
        kindLabel = "Определение → термин";
        questionText = t.definition;
      } else {
        kindLabel = "Термин → определение";
        questionText = t.term;
        if (t.enPron) metaHtml = '<span class="pron">' + escapeHtml(t.enPron) + "</span>";
        audioHtml = audioBtnHtml(cleanSpeakTerm(t.term), "Произношение");
        $("q-text").className = "q-text" + (t.kind === "command" ? " mono" : "");
      }

      var poolSame = bank.terms.filter(function (x) { return x.category === t.category; });
      var dist = pickDistractors(t, opts - 1, session.rnd, poolSame);
      var allT = dist.concat([t]);
      shuffle(allT, session.rnd);
      choices = allT.map(function (item) {
        return {
          id: item.id,
          label: (dir === "def-term" || dir === "en-cloze") ? item.term : item.definition,
          isRight: item.id === t.id,
          mono: (dir === "def-term" || dir === "en-cloze") && item.kind === "command",
        };
      });
    }

    $("q-kind").textContent = kindLabel;
    $("q-text").textContent = questionText;
    $("q-audio-slot").innerHTML = audioHtml;
    $("q-meta").innerHTML = metaHtml;
    updateSessionHeader(catTitle);
    renderChoiceButtons(choices);
  }

  function renderChoiceButtons(choices) {
    var box = $("options");
    box.innerHTML = "";
    choices.forEach(function (choice, i) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "option";
      btn.innerHTML = '<span class="key">' + (i + 1) + '</span><span' +
        (choice.mono ? ' class="mono"' : "") + ">" + escapeHtml(choice.label) + "</span>";
      btn.dataset.answerId = choice.id;
      btn.dataset.isRight = choice.isRight ? "1" : "0";
      btn.addEventListener("click", function () { answerPicked(btn, choice); });
      box.appendChild(btn);
    });
  }

  // ---------- Конструктор EN-промпта (Builder) ----------

  function renderBuilderCard(p) {
    $("q-kind").textContent = "Конструктор EN-промпта · " + p.category;
    $("q-text").textContent = p.text;
    $("q-meta").innerHTML = '<span class="note">Ситуация: ' + escapeHtml(p.use) + "</span>";
    updateSessionHeader(p.category);

    var bankTiles = p.chunks.map(function (text, idx) { return { id: idx, text: text }; });
    shuffle(bankTiles, session.rnd);
    // Убеждаемся, что порядок реально перемешан
    if (bankTiles.every(function (x, i) { return x.id === i; }) && bankTiles.length > 1) {
      var tmp = bankTiles[0]; bankTiles[0] = bankTiles[1]; bankTiles[1] = tmp;
    }

    session.builderState = { target: p.chunks, bank: bankTiles, chosen: [] };
    drawBuilderUi();
  }

  function drawBuilderUi() {
    var st = session.builderState;
    var slot = $("interactive-slot");
    var chosenHtml = st.chosen.length
      ? st.chosen.map(function (tile, idx) {
          return '<button type="button" class="tile tile-placed" data-builder-remove="' + idx + '">' +
            escapeHtml(tile.text) + "</button>";
        }).join("")
      : '<span class="note">Нажимай на английские блоки ниже по порядку…</span>';

    var bankHtml = st.bank.map(function (tile, idx) {
      var used = st.chosen.some(function (c) { return c.id === tile.id; });
      return '<button type="button" class="tile" data-builder-add="' + idx + '"' +
        (used ? " disabled" : "") + ">" + escapeHtml(tile.text) + "</button>";
    }).join("");

    slot.innerHTML =
      '<div class="builder-zone" id="builder-answer" aria-label="Собранный промпт">' + chosenHtml + "</div>" +
      '<div class="builder-bank" id="builder-bank">' + bankHtml + "</div>" +
      '<div class="next-row">' +
        '<button type="button" class="btn" id="btn-builder-check"' +
          (st.chosen.length === st.target.length ? "" : " disabled") + ">Проверить</button>" +
        '<button type="button" class="btn ghost" id="btn-builder-hint">Подсказка</button>' +
        '<button type="button" class="btn ghost" id="btn-builder-clear"' +
          (st.chosen.length ? "" : " disabled") + ">Сбросить</button>" +
      "</div>";

    slot.querySelectorAll("[data-builder-add]").forEach(function (b) {
      b.addEventListener("click", function () {
        if (session.locked) return;
        st.chosen.push(st.bank[parseInt(b.dataset.builderAdd, 10)]);
        drawBuilderUi();
      });
    });
    slot.querySelectorAll("[data-builder-remove]").forEach(function (b) {
      b.addEventListener("click", function () {
        if (session.locked) return;
        st.chosen.splice(parseInt(b.dataset.builderRemove, 10), 1);
        drawBuilderUi();
      });
    });
    $("btn-builder-clear").addEventListener("click", function () {
      if (session.locked) return;
      st.chosen = [];
      drawBuilderUi();
    });
    $("btn-builder-hint").addEventListener("click", function () {
      if (session.locked) return;
      // Находим первый индекс, где ответ расходится с эталоном, и ставим верный блок
      var pos = 0;
      while (pos < st.chosen.length && st.chosen[pos].id === pos) pos++;
      st.chosen = st.chosen.slice(0, pos);
      var nextTile = st.bank.filter(function (t) { return t.id === pos; })[0];
      if (nextTile) st.chosen.push(nextTile);
      drawBuilderUi();
    });
    $("btn-builder-check").addEventListener("click", function () {
      if (session.locked) return;
      var ok = st.chosen.length === st.target.length &&
        st.chosen.every(function (t, i) { return t.text === st.target[i]; });
      completeInteractiveCard(ok, "phrases", session.current.builder.id, true);
    });
  }

  // ---------- Улучши промпт (Critique) ----------

  function renderCritiqueCard(pc) {
    $("q-kind").textContent = "Улучши промпт · " + pc.missingTag;
    $("q-text").textContent = pc.context;
    var snippetEl = $("q-snippet");
    snippetEl.textContent = "Слабый промпт:\n\"" + pc.weakPrompt + "\"";
    snippetEl.className = "snippet weak-snippet";
    snippetEl.hidden = false;
    updateSessionHeader(pc.missingTag);

    var choices = pc.options.map(function (text, idx) {
      return { id: String(idx), label: text, isRight: idx === pc.correctIndex };
    });
    shuffle(choices, session.rnd);
    renderChoiceButtons(choices);
  }

  // ---------- Ввод команды / термина (Typing) ----------

  function renderTypingCard(t) {
    var cat = bank.categories.filter(function (c) { return c.id === t.category; })[0];
    $("q-kind").textContent = "Ввод · " + (t.kind === "command" ? "Набери команду" : "Набери термин");
    $("q-text").textContent = t.definition;
    if (t.enCloze) {
      $("q-meta").innerHTML = '<span class="note">Контекст EN: ' + escapeHtml(t.enCloze) + "</span>";
    }
    updateSessionHeader(cat ? cat.title : "");

    var slot = $("interactive-slot");
    slot.innerHTML =
      '<div class="typing-box">' +
        '<input type="text" id="typing-input" class="search-input mono" autocomplete="off" spellcheck="false" placeholder="Введи английский термин или команду...">' +
        '<div id="typing-hint-line" class="note"></div>' +
        '<div class="next-row">' +
          '<button type="button" class="btn" id="btn-typing-check">Проверить</button>' +
          '<button type="button" class="btn ghost" id="btn-typing-hint">Подсказка</button>' +
          '<button type="button" class="btn ghost" id="btn-typing-giveup">Не знаю</button>' +
        "</div>" +
      "</div>";

    var inp = $("typing-input");
    inp.focus();

    function submitTyping(giveUp) {
      if (session.locked) return;
      var val = normAnswer(inp.value);
      var accepted = acceptedTypingAnswers(t);
      var ok = !giveUp && accepted.indexOf(val) !== -1;
      inp.disabled = true;
      $("btn-typing-check").disabled = true;
      $("btn-typing-hint").disabled = true;
      $("btn-typing-giveup").disabled = true;
      completeInteractiveCard(ok, t.category, t.id, false);
    }

    $("btn-typing-check").addEventListener("click", function () { submitTyping(false); });
    $("btn-typing-giveup").addEventListener("click", function () { submitTyping(true); });
    $("btn-typing-hint").addEventListener("click", function () {
      session.typingHintLevel++;
      var clean = cleanSpeakTerm(t.term);
      var show = Math.min(clean.length - 1, Math.max(2, session.typingHintLevel * 2));
      var masked = clean.slice(0, show) + clean.slice(show).replace(/[^\s]/g, "•");
      $("typing-hint-line").innerHTML = 'Подсказка: <span class="mono">' + escapeHtml(masked) + "</span>" +
        (t.enPron ? ' · <span class="pron">' + escapeHtml(t.enPron) + "</span>" : "");
      inp.focus();
    });
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        submitTyping(false);
      }
    });
  }

  // ---------- Аудирование EN (Listening) ----------

  function renderListeningCard(t) {
    var cat = bank.categories.filter(function (c) { return c.id === t.category; })[0];
    var spoken = cleanSpeakTerm(t.term);
    $("q-kind").textContent = "Аудирование EN · Услышь и выбери смысл";
    $("q-text").textContent = canSpeak ? "Прослушай английский термин:" : "Озвучка недоступна в этом браузере — открой текст ниже:";
    updateSessionHeader(cat ? cat.title : "");

    $("interactive-slot").innerHTML =
      '<div class="listen-box">' +
        (canSpeak
          ? '<button type="button" class="btn" id="btn-listen-play">🔊 Прослушать</button> ' +
            '<button type="button" class="btn secondary" id="btn-listen-slow">🐢 Медленно</button> '
          : "") +
        '<button type="button" class="btn ghost" id="btn-listen-reveal">Показать текст</button>' +
        '<div id="listen-revealed" class="listen-revealed" hidden>' +
          '<span class="mono">' + escapeHtml(t.term) + "</span>" +
          (t.enPron ? ' <span class="pron">' + escapeHtml(t.enPron) + "</span>" : "") +
        "</div>" +
      "</div>";

    if (canSpeak) {
      $("btn-listen-play").addEventListener("click", function () { speakEn(spoken, 0.95); });
      $("btn-listen-slow").addEventListener("click", function () { speakEn(spoken, 0.72); });
      speakEn(spoken, 0.95);
    }
    $("btn-listen-reveal").addEventListener("click", function () {
      $("listen-revealed").hidden = false;
    });

    var opts = settings.options;
    var poolSame = bank.terms.filter(function (x) { return x.category === t.category; });
    var dist = pickDistractors(t, opts - 1, session.rnd, poolSame);
    var allT = dist.concat([t]);
    shuffle(allT, session.rnd);
    renderChoiceButtons(allT.map(function (item) {
      return { id: item.id, label: item.definition, isRight: item.id === t.id };
    }));
  }

  // ---------- Обработка ответа ----------

  function completeInteractiveCard(correct, catId, srsId, isItemBucket) {
    session.locked = true;
    session.answered++;
    var day = String(dayIndex(Date.now()));
    progress.daily[day] = (progress.daily[day] || 0) + 1;
    if (!session.byCategory[catId]) session.byCategory[catId] = { correct: 0, total: 0 };
    session.byCategory[catId].total++;

    if (correct) {
      session.correct++;
      session.byCategory[catId].correct++;
    } else {
      session.wrongIds[srsId] = true;
      var at = Math.min(REQUEUE_OFFSET, session.queue.length);
      session.queue.splice(at, 0, session.current);
      session.totalPlanned++;
    }
    if (isItemBucket) applyItemSrs(srsId, correct);
    else applySrs(srsId, correct);
    saveState();
    renderFeedback(session.current, correct);
  }

  function answerPicked(btn, choice) {
    if (session.locked) return;
    session.locked = true;
    var card = session.current;
    var isPhrase = !!card.phrase;
    var isScenario = !!card.scenario;
    var isCritique = !!card.critique;
    var correct = !!choice.isRight;

    session.answered++;
    var day = String(dayIndex(Date.now()));
    progress.daily[day] = (progress.daily[day] || 0) + 1;

    var catId = isPhrase ? "phrases"
      : isScenario ? "scenarios"
      : isCritique ? "critique"
      : card.term.category;
    if (!session.byCategory[catId]) session.byCategory[catId] = { correct: 0, total: 0 };
    session.byCategory[catId].total++;

    var itemId = isPhrase ? card.phrase.id
      : isScenario ? card.scenario.id
      : isCritique ? card.critique.id
      : card.term.id;

    if (session.mode === "exam") {
      session.examLog.push({ card: card, chosenId: choice.id, correct: correct });
      if (correct) {
        session.correct++;
        session.byCategory[catId].correct++;
      } else {
        session.wrongIds[itemId] = true;
      }
      if (!isPhrase && !isScenario && !isCritique) applySrs(itemId, correct);
      else applyItemSrs(itemId, correct);
      saveState();
      setTimeout(nextCard, 120);
      return;
    }

    var buttons = Array.prototype.slice.call(document.querySelectorAll("#options .option"));
    buttons.forEach(function (b) {
      b.disabled = true;
      if (b.dataset.isRight === "1") b.classList.add("correct");
      else if (b === btn) b.classList.add("wrong");
      else b.classList.add("dim");
    });

    if (correct) {
      session.correct++;
      session.byCategory[catId].correct++;
      renderFeedback(card, true);
    } else {
      session.wrongIds[itemId] = true;
      renderFeedback(card, false);
      var at = Math.min(REQUEUE_OFFSET, session.queue.length);
      session.queue.splice(at, 0, card);
      session.totalPlanned++;
    }
    if (!isPhrase && !isScenario && !isCritique) applySrs(itemId, correct);
    else applyItemSrs(itemId, correct);
    saveState();
  }

  function relatedChipsHtml(ids) {
    if (!ids || !ids.length) return "";
    var chips = ids.map(function (id) {
      var rel = termsById[id];
      if (!rel) return "";
      return '<button type="button" class="rel-chip" data-open-term="' + escapeHtml(rel.id) + '">' +
        escapeHtml(rel.term) + "</button>";
    }).filter(Boolean).join("");
    if (!chips) return "";
    return '<div class="rel-row"><span class="rel-label">Связанные термины:</span> ' + chips + "</div>";
  }

  function termBreakdownHtml(t) {
    var rows = [];
    rows.push(["Определение", escapeHtml(t.definition)]);
    if (t.explanation) rows.push(["Простыми словами", escapeHtml(t.explanation)]);
    if (t.why) rows.push(["Зачем тебе", escapeHtml(t.why)]);
    if (t.enPron) {
      rows.push(["Произношение", '<span class="pron">' + escapeHtml(t.enPron) + "</span> " +
        audioBtnHtml(cleanSpeakTerm(t.term), "Слушать")]);
    }
    if (t.collocations && t.collocations.length) {
      rows.push(["Коллокации (как говорят в коде)",
        t.collocations.map(function (c) { return '<span class="tag-en">' + escapeHtml(c) + "</span>"; }).join(" ")]);
    }
    if (t.enUsage) {
      rows.push(["В реальном английском",
        '<div class="en-quote">' + escapeHtml(t.enUsage) + " " + audioBtnHtml(t.enUsage, "Слушать") +
        "</div>" + (t.enUsageRu ? '<div class="note">' + escapeHtml(t.enUsageRu) + "</div>" : "")]);
    }
    if (t.example) rows.push(["Пример", "<code>" + escapeHtml(t.example) + "</code>"]);
    if (t.pitfall) rows.push(["Частая ошибка", escapeHtml(t.pitfall)]);

    var dl = '<dl class="explain">' + rows.map(function (r) {
      return "<dt>" + r[0] + "</dt><dd>" + r[1] + "</dd>";
    }).join("") + "</dl>";
    return dl + relatedChipsHtml(t.related);
  }

  function renderPhraseFeedbackBody(p, correct) {
    var isFav = !!progress.favorites[p.id];
    return '<div class="feedback ' + (correct ? "ok" : "bad") + '"><h3>' + (correct ? "Верно" : "Эталонная фраза") + "</h3>" +
      '<div class="phrase-pair">' +
      '<p><b>EN:</b> <span class="en-phrase">' + escapeHtml(p.en) + "</span></p>" +
      '<p><b>RU:</b> ' + escapeHtml(p.text) + "</p>" +
      (p.why ? '<p class="note"><b>Почему работает:</b> ' + escapeHtml(p.why) + "</p>" : "") +
      '<div class="mini-actions">' +
      '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.en) + '">📋 Копировать EN</button> ' +
      '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.text) + '">📋 Копировать RU</button> ' +
      '<button type="button" class="mini-btn" data-fav="' + escapeHtml(p.id) + '">' + (isFav ? "★ В избранном" : "☆ В избранное") + "</button> " +
      audioBtnHtml(p.en, "Слушать EN") +
      "</div></div></div>";
  }

  function renderFeedback(card, correct) {
    var slot = $("feedback-slot");
    var html = "";

    if (card.builder) {
      html = renderPhraseFeedbackBody(card.builder, correct);
    } else if (card.critique) {
      var pc = card.critique;
      var bestEn = pc.options[pc.correctIndex];
      html = '<div class="feedback ' + (correct ? "ok" : "bad") + '"><h3>' + (correct ? "Сильный промпт!" : "Разбор промпта") + "</h3>" +
        '<div class="en-quote"><b>Сильный EN-промпт:</b> ' + escapeHtml(bestEn) + "</div>" +
        "<p>" + escapeHtml(pc.explanation) + "</p>" +
        '<div class="mini-actions">' +
          '<button type="button" class="mini-btn" data-copy="' + escapeHtml(bestEn) + '">📋 Копировать EN</button> ' +
          audioBtnHtml(bestEn, "Слушать EN") +
        "</div>" +
        relatedChipsHtml(pc.relatedTerms) + "</div>";
    } else if (card.scenario) {
      var sc = card.scenario;
      html = '<div class="feedback ' + (correct ? "ok" : "bad") + '"><h3>' + (correct ? "Верно" : "Разбор ситуации") + "</h3>" +
        "<p>" + escapeHtml(sc.explanation) + "</p>" +
        '<div class="en-quote"><b>EN правило:</b> ' + escapeHtml(sc.enTakeaway) + " " +
        audioBtnHtml(sc.enTakeaway, "Слушать") + "</div>" +
        relatedChipsHtml(sc.relatedTerms) + "</div>";
    } else if (card.phrase) {
      html = renderPhraseFeedbackBody(card.phrase, correct);
    } else {
      var t = card.term;
      var dir = effectiveDirection();
      if (correct) {
        html = '<div class="feedback ok"><h3>Верно · <span class="mono">' + escapeHtml(t.term) + "</span></h3>" +
          (t.enUsage ? '<div class="en-quote">' + escapeHtml(t.enUsage) + " " + audioBtnHtml(t.enUsage, "Слушать") + "</div>" : "") +
          (t.enUsageRu ? '<div class="note" style="margin-bottom:6px">' + escapeHtml(t.enUsageRu) + "</div>" : "") +
          (t.why ? "<p style='margin:4px 0'>" + escapeHtml(t.why) + "</p>" : "") +
          '<details class="more-details"><summary>Подробнее: EN, коллокации и связи</summary>' +
          termBreakdownHtml(t) + "</details></div>";
      } else {
        var head = (dir === "def-term" || dir === "en-cloze" || session.mode === "typing")
          ? '<p><b>Правильный ответ:</b> <span class="mono">' + escapeHtml(t.term) + "</span></p>"
          : "<p><b>Правильный ответ:</b> " + escapeHtml(t.definition) + "</p>";
        html = '<div class="feedback bad"><h3>Ошибка</h3>' + head + termBreakdownHtml(t) + "</div>";
      }
    }

    html += '<div class="next-row"><button class="btn" id="btn-next" type="button">Далее</button></div>';
    slot.innerHTML = html;
    var next = $("btn-next");
    next.addEventListener("click", nextCard);
    next.focus();
  }

  function finishSession() {
    var rec = {
      date: Date.now(),
      mode: session.mode,
      size: session.answered,
      correct: session.correct,
      byCategory: session.byCategory,
    };
    progress.sessions.push(rec);
    saveState();

    $("results-correct").textContent = session.correct;
    $("results-total").textContent = session.answered;
    var acc = session.answered ? Math.round((session.correct / session.answered) * 100) : 0;
    $("results-accuracy").textContent = acc + "%";

    var body = $("results-body");
    var html = "";
    if (session.mode === "exam") {
      html += "<h2 style='font-size:1rem'>Разбор ошибок экзамена</h2>";
      var misses = session.examLog.filter(function (e) { return !e.correct; });
      if (misses.length === 0) {
        html += "<p>Без ошибок.</p>";
      } else {
        misses.forEach(function (e) {
          var t = e.card.term, p = e.card.phrase;
          if (p) {
            html += "<p><b>" + escapeHtml(p.use) + "</b><br>" + escapeHtml(p.en) + "<br><span class='note'>" + escapeHtml(p.text) + "</span></p>";
          } else if (t) {
            html += "<p><b>" + escapeHtml(t.term) + "</b> — " + escapeHtml(t.definition);
            if (t.enUsage) html += "<br><span class='note'>" + escapeHtml(t.enUsage) + "</span>";
            html += "</p>";
          }
        });
      }
    }
    var cats = Object.keys(session.byCategory);
    if (cats.length) {
      html += "<table class='stats'><tr><th>Раздел</th><th>Точность</th></tr>";
      cats.forEach(function (cid) {
        var c = session.byCategory[cid];
        var title = cid === "phrases" ? "Фразы и конструктор"
          : cid === "scenarios" ? "Ситуации"
          : cid === "critique" ? "Улучшение промптов"
          : ((bank.categories.filter(function (x) { return x.id === cid; })[0] || {}).title || cid);
        var pct = Math.round((c.correct / c.total) * 100);
        html += "<tr><td>" + escapeHtml(title) + "</td><td>" +
          "<div class='meter'><div style='width:" + pct + "%'></div></div> " + c.correct + "/" + c.total + "</td></tr>";
      });
      html += "</table>";
    }
    body.innerHTML = html;
    showScreen("results");
  }

  // ---------- Справочник, цепочки и разговорник ----------

  function renderStudy() {
    document.querySelectorAll("[data-study-switch]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.dataset.studySwitch === studyState.tab));
    });
    if (studyState.tab === "terms") renderStudyTerms();
    else if (studyState.tab === "workflows") renderStudyWorkflows();
    else renderStudyPhrases();
  }

  function renderStudyTerms() {
    var ctrl = $("study-controls");
    var catOpts = '<option value="all">Все категории (' + bank.terms.length + ")</option>" +
      bank.categories.map(function (c) {
        var n = bank.terms.filter(function (t) { return t.category === c.id; }).length;
        return '<option value="' + escapeHtml(c.id) + '"' + (studyState.category === c.id ? " selected" : "") + ">" +
          escapeHtml(c.title) + " (" + n + ")</option>";
      }).join("");

    ctrl.innerHTML =
      '<input type="search" id="study-search" class="search-input" placeholder="Поиск по термину, EN или описанию..." value="' + escapeHtml(studyState.query) + '">' +
      '<select id="study-cat">' + catOpts + "</select>" +
      '<select id="study-filter">' +
        '<option value="all"' + (studyState.filter === "all" ? " selected" : "") + ">Все статусы</option>" +
        '<option value="unseen"' + (studyState.filter === "unseen" ? " selected" : "") + ">Новые</option>" +
        '<option value="weak"' + (studyState.filter === "weak" ? " selected" : "") + ">Слабые</option>" +
        '<option value="learned"' + (studyState.filter === "learned" ? " selected" : "") + ">Изученные</option>" +
      "</select>";

    $("study-search").addEventListener("input", function () {
      studyState.query = this.value;
      renderStudyTermsList();
    });
    $("study-cat").addEventListener("change", function () {
      studyState.category = this.value;
      renderStudyTermsList();
    });
    $("study-filter").addEventListener("change", function () {
      studyState.filter = this.value;
      renderStudyTermsList();
    });

    renderStudyTermsList();
  }

  function renderStudyTermsList() {
    var q = studyState.query.trim().toLowerCase();
    var list = bank.terms.filter(function (t) {
      if (studyState.category !== "all" && t.category !== studyState.category) return false;
      var st = progress.terms[t.id];
      if (studyState.filter === "unseen" && st && st.seen > 0) return false;
      if (studyState.filter === "learned" && (!st || st.box < 3)) return false;
      if (studyState.filter === "weak" && (!st || st.wrong === 0)) return false;
      if (q) {
        var hay = (t.term + " " + t.definition + " " + (t.explanation || "") + " " +
          (t.enUsage || "") + " " + (t.collocations || []).join(" ")).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var body = $("study-body");
    if (!list.length) {
      body.innerHTML = '<p class="note">Ничего не найдено. Попробуй изменить фильтр или запрос.</p>';
      return;
    }

    body.innerHTML = '<p class="note" style="margin:0 0 10px">Показано: ' + list.length + " из " + bank.terms.length + "</p>" +
      '<div class="study-list">' + list.map(function (t) {
        var st = progress.terms[t.id];
        var badge = !st || !st.seen ? "новый"
          : st.box >= 3 ? "изучен · ящик " + st.box
          : "в работе · ящик " + st.box;
        return '<details class="study-item" data-term-card="' + escapeHtml(t.id) + '">' +
          '<summary>' +
            '<span class="study-title"><span class="' + (t.kind === "command" ? "mono" : "") + '">' + escapeHtml(t.term) + "</span>" +
            (t.enPron ? ' <span class="pron">' + escapeHtml(t.enPron) + "</span>" : "") + "</span>" +
            '<span class="status-pill">' + badge + "</span>" +
          "</summary>" +
          '<div class="study-content">' + termBreakdownHtml(t) + "</div>" +
        "</details>";
      }).join("") + "</div>";
  }

  function renderStudyWorkflows() {
    $("study-controls").innerHTML = '<p class="note" style="margin:0">Практические цепочки показывают, как термины работают вместе в реальной задаче. Нажми на любой термин или запусти тренировку по цепочке.</p>';
    var wfs = bank.workflows || [];
    $("study-body").innerHTML = '<div class="wf-list">' + wfs.map(function (w) {
      var stepsHtml = w.steps.map(function (st, idx) {
        var t = termsById[st.termId];
        return '<li class="wf-step">' +
          '<div class="wf-step-head">' +
            '<span class="wf-num">' + (idx + 1) + "</span> " +
            '<button type="button" class="rel-chip" data-open-term="' + escapeHtml(st.termId) + '">' +
              escapeHtml(t ? t.term : st.termId) + "</button> " +
            '<span>' + escapeHtml(st.action) + "</span>" +
          "</div>" +
          '<div class="en-quote wf-en">' + escapeHtml(st.enLine) + " " + audioBtnHtml(st.enLine, "EN") + "</div>" +
        "</li>";
      }).join("");

      return '<article class="wf-card">' +
        '<h3>' + escapeHtml(w.title) + ' <span class="note">· ' + escapeHtml(w.enTitle) + "</span></h3>" +
        '<p class="note" style="margin:4px 0 10px">' + escapeHtml(w.summary) + "</p>" +
        '<ol class="wf-steps">' + stepsHtml + "</ol>" +
        '<div class="next-row"><button type="button" class="btn secondary" data-start-workflow="' + escapeHtml(w.id) + '">Тренировать эту цепочку (' + w.termIds.length + ")</button></div>" +
      "</article>";
    }).join("") + "</div>";
  }

  function renderStudyPhrases() {
    var cats = [];
    bank.phrases.forEach(function (p) {
      if (cats.indexOf(p.category) === -1) cats.push(p.category);
    });
    var ctrl = $("study-controls");
    ctrl.innerHTML =
      '<input type="search" id="phrase-search" class="search-input" placeholder="Поиск по ситуации, RU или EN фразе..." value="' + escapeHtml(studyState.query) + '">' +
      '<select id="phrase-cat"><option value="all">Все темы (' + bank.phrases.length + ")</option>" +
        cats.map(function (c) {
          return '<option value="' + escapeHtml(c) + '"' + (studyState.phraseCat === c ? " selected" : "") + ">" + escapeHtml(c) + "</option>";
        }).join("") +
      "</select>" +
      '<button type="button" id="btn-fav-filter" class="mini-btn' + (studyState.onlyFavs ? " active-pill" : "") + '">' +
        (studyState.onlyFavs ? "★ Избранные" : "☆ Избранные") + "</button>";

    $("phrase-search").addEventListener("input", function () {
      studyState.query = this.value;
      renderStudyPhrasesList();
    });
    $("phrase-cat").addEventListener("change", function () {
      studyState.phraseCat = this.value;
      renderStudyPhrasesList();
    });
    $("btn-fav-filter").addEventListener("click", function () {
      studyState.onlyFavs = !studyState.onlyFavs;
      renderStudyPhrases();
    });
    renderStudyPhrasesList();
  }

  function renderStudyPhrasesList() {
    var q = studyState.query.trim().toLowerCase();
    var list = bank.phrases.filter(function (p) {
      if (studyState.onlyFavs && !progress.favorites[p.id]) return false;
      if (studyState.phraseCat !== "all" && p.category !== studyState.phraseCat) return false;
      if (q) {
        var hay = (p.text + " " + (p.en || "") + " " + p.use + " " + p.category).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function (a, b) {
      var fa = progress.favorites[a.id] ? 1 : 0;
      var fb = progress.favorites[b.id] ? 1 : 0;
      return fb - fa;
    });

    var body = $("study-body");
    if (!list.length) {
      body.innerHTML = '<p class="note">' + (studyState.onlyFavs ? "Пока нет избранных фраз — нажми ☆ на нужной фразе, чтобы закрепить её здесь." : "Ничего не найдено.") + "</p>";
      return;
    }

    body.innerHTML = '<p class="note" style="margin:0 0 10px">Фраз: ' + list.length + "</p>" +
      '<div class="phrase-list">' + list.map(function (p) {
        var isFav = !!progress.favorites[p.id];
        return '<div class="phrase-card' + (isFav ? " is-fav" : "") + '">' +
          '<div class="phrase-meta"><span class="status-pill">' + escapeHtml(p.category) + '</span> <span class="note">' + escapeHtml(p.use) + "</span></div>" +
          '<p class="en-phrase" style="margin:6px 0 4px">' + escapeHtml(p.en) + "</p>" +
          '<p style="margin:0 0 6px">' + escapeHtml(p.text) + "</p>" +
          (p.why ? '<p class="note" style="margin:0 0 8px">' + escapeHtml(p.why) + "</p>" : "") +
          '<div class="mini-actions">' +
            '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.en) + '">📋 Копировать EN</button> ' +
            '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.text) + '">📋 Копировать RU</button> ' +
            '<button type="button" class="mini-btn" data-fav="' + escapeHtml(p.id) + '">' + (isFav ? "★ Закреплено" : "☆ В избранное") + "</button> " +
            audioBtnHtml(p.en, "Слушать EN") +
          "</div></div>";
      }).join("") + "</div>";
  }

  // ---------- Модалка быстрого просмотра термина ----------

  function openTermModal(termId) {
    var t = termsById[termId];
    if (!t) return;
    $("modal-term-title").textContent = t.term;
    $("modal-term-body").innerHTML = termBreakdownHtml(t);
    $("term-modal").hidden = false;
    $("modal-close").focus();
  }

  function closeTermModal() {
    $("term-modal").hidden = true;
  }

  // ---------- Главная и статистика ----------

  function streakDays() {
    var days = Object.keys(progress.daily).map(Number).sort(function (a, b) { return b - a; });
    if (!days.length) return 0;
    var today = dayIndex(Date.now());
    if (days[0] !== today && days[0] !== today - 1) return 0;
    var streak = 1;
    for (var i = 1; i < days.length; i++) {
      if (days[i] === days[i - 1] - 1) streak++;
      else break;
    }
    return streak;
  }

  function renderHome() {
    var now = Date.now();
    var learned = 0, due = 0;
    bank.terms.forEach(function (t) {
      var s = progress.terms[t.id];
      if (s) {
        if (s.box >= 3) learned++;
        if (s.due <= now) due++;
      }
    });
    var day = String(dayIndex(now));
    var todayCount = progress.daily[day] || 0;
    $("home-strip").innerHTML =
      "<span class='chip'>Изучено <b>" + learned + "</b> / " + bank.terms.length + "</span>" +
      "<span class='chip'>К повторению <b>" + due + "</b></span>" +
      "<span class='chip'>Сегодня <b>" + todayCount + "</b> / " + settings.dailyGoal + "</span>" +
      "<span class='chip'>Серия <b>" + streakDays() + "</b> дн.</span>";

    document.querySelectorAll("[data-setting]").forEach(function (b) {
      var k = b.dataset.setting;
      var v = String(settings[k]);
      b.setAttribute("aria-pressed", String(b.value === v));
    });
  }

  function bucketSummary(list, map) {
    var seen = 0, cor = 0, wrg = 0;
    list.forEach(function (item) {
      var st = map[item.id];
      if (st && st.seen) { seen++; cor += st.correct; wrg += st.wrong; }
    });
    return { total: list.length, seen: seen, pct: (cor + wrg) ? Math.round(cor / (cor + wrg) * 100) : null };
  }

  function renderStats() {
    var html = "";
    var boxes = [0, 0, 0, 0, 0, 0];
    var seen = 0, correct = 0, wrong = 0;
    bank.terms.forEach(function (t) {
      var s = progress.terms[t.id];
      if (s && s.seen) {
        seen++; correct += s.correct; wrong += s.wrong;
        boxes[Math.min(boxes.length - 1, s.box)]++;
      }
    });
    html += "<div class='strip'><span class='chip'>Терминов в работе <b>" + seen + "</b> / " + bank.terms.length + "</span>" +
      "<span class='chip'>Верных <b>" + correct + "</b>, ошибок <b>" + wrong + "</b></span></div>";

    // Сводка по всем практическим разделам (включая SRS фраз, ситуаций и промптов)
    var sections = [
      { title: "Термины", stat: bucketSummary(bank.terms, progress.terms) },
      { title: "Фразы и конструктор", stat: bucketSummary(bank.phrases, progress.items) },
      { title: "Практика: ситуации", stat: bucketSummary(bank.scenarios || [], progress.items) },
      { title: "Улучши промпт", stat: bucketSummary(bank.promptCritiques || [], progress.items) },
    ];
    html += "<h2 style='font-size:1rem;margin-top:8px'>По разделам (SRS)</h2>";
    html += "<table class='stats'><tr><th>Раздел</th><th>Пройдено</th><th>Точность</th></tr>";
    sections.forEach(function (row) {
      var st = row.stat;
      html += "<tr><td>" + escapeHtml(row.title) + "</td><td>" + st.seen + " / " + st.total + "</td><td>" +
        (st.pct === null ? "—" : "<div class='meter'><div style='width:" + st.pct + "%'></div></div> " + st.pct + "%") + "</td></tr>";
    });
    html += "</table>";

    html += "<h2 style='font-size:1rem;margin-top:14px'>Ящики Лейтнера (термины)</h2>";
    html += "<table class='stats'><tr><th>Ящик</th><th>Карточек</th></tr>";
    boxes.forEach(function (n, i) {
      html += "<tr><td>Ящик " + i + (i === 0 ? " (новые/ошибки)" : " · " + BOX_INTERVALS_DAYS[i] + " дн.") + "</td><td>" + n + "</td></tr>";
    });
    html += "</table>";

    html += "<h2 style='font-size:1rem;margin-top:14px'>По категориям терминов</h2>";
    html += "<table class='stats'><tr><th>Категория</th><th>Видно</th><th>Точность</th></tr>";
    bank.categories.forEach(function (c) {
      var s = 0, cor = 0, wrg = 0;
      bank.terms.forEach(function (t) {
        if (t.category !== c.id) return;
        var st = progress.terms[t.id];
        if (st && st.seen) { s++; cor += st.correct; wrg += st.wrong; }
      });
      var pct = (cor + wrg) ? Math.round(cor / (cor + wrg) * 100) : null;
      html += "<tr><td>" + escapeHtml(c.title) + "</td><td>" + s + "</td><td>" +
        (pct === null ? "—" : "<div class='meter'><div style='width:" + pct + "%'></div></div> " + pct + "%") + "</td></tr>";
    });
    html += "</table>";

    var weak = bank.terms.map(function (t) {
      var st = progress.terms[t.id];
      if (!st || !st.seen) return null;
      return { t: t, rate: st.wrong / st.seen, seen: st.seen };
    }).filter(Boolean).sort(function (a, b) { return b.rate - a.rate || b.seen - a.seen; }).slice(0, 5);
    if (weak.length) {
      html += "<h2 style='font-size:1rem;margin-top:14px'>Слабейшие термины</h2><ol class='weak-list'>";
      weak.forEach(function (w) {
        html += "<li><button type='button' class='link-btn mono' data-open-term='" + escapeHtml(w.t.id) + "'>" +
          escapeHtml(w.t.term) + "</button> — ошибок " + Math.round(w.rate * 100) + "% из " + w.seen + "</li>";
      });
      html += "</ol>";
    }

    var hist = progress.sessions.slice(-10).reverse();
    if (hist.length) {
      html += "<h2 style='font-size:1rem;margin-top:14px'>Последние сессии</h2>";
      html += "<table class='stats'><tr><th>Когда</th><th>Режим</th><th>Результат</th></tr>";
      hist.forEach(function (s) {
        html += "<tr><td>" + fmtDate(s.date) + "</td><td>" + (KIND_LABELS[s.mode] || s.mode) +
          "</td><td>" + s.correct + " / " + s.size + "</td></tr>";
      });
      html += "</table>";
    } else {
      html += "<p class='note' style='margin-top:12px'>Пока нет завершённых сессий.</p>";
    }
    $("stats-body").innerHTML = html;
  }

  // ---------- Навигация ----------

  function showScreen(name) {
    closeTermModal();
    document.querySelectorAll(".screen").forEach(function (s) { s.classList.remove("active"); });
    var el = $("screen-" + name);
    if (el) el.classList.add("active");
    window.scrollTo(0, 0);
    if (name === "home") { session = null; renderHome(); }
    if (name === "stats") renderStats();
    if (name === "study") renderStudy();
  }

  // ---------- Экспорт / импорт ----------

  function exportProgress() {
    var payload = {
      app: "vibe-quiz", version: 3, exportedAt: new Date().toISOString(),
      progress: progress,
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    var d = new Date();
    a.download = "vibe-quiz-progress-" +
      d.getFullYear() + ("0" + (d.getMonth() + 1)).slice(-2) + ("0" + d.getDate()).slice(-2) + ".json";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function importProgress(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var payload = JSON.parse(reader.result);
        var p = payload.progress || payload;
        if (!p || !p.terms || !p.sessions) throw new Error("это не файл прогресса Вайб-квиза");
        progress = {
          terms: p.terms,
          items: p.items || {},
          favorites: p.favorites || {},
          sessions: p.sessions.slice(-SESSIONS_KEPT),
          daily: p.daily || {},
        };
        saveState();
        renderHome();
        alert("Прогресс импортирован.");
      } catch (e) {
        alert("Импорт не удался: " + (e && e.message ? e.message : e));
      }
    };
    reader.readAsText(file);
  }

  // ---------- События ----------

  function wireEvents() {
    $("btn-theme").addEventListener("click", function () {
      settings.theme = settings.theme === "dark" ? "light" : "dark";
      applyTheme();
      saveState();
    });

    $("btn-pwa-reload").addEventListener("click", function () { location.reload(); });

    document.querySelectorAll(".mode").forEach(function (b) {
      b.addEventListener("click", function () {
        var mode = b.dataset.mode;
        if (mode === "category") {
          var picker = $("category-picker");
          if (picker.style.display === "none") {
            picker.style.display = "";
            $("category-select").focus();
            return;
          }
          startSession("category", $("category-select").value);
          return;
        }
        startSession(mode, null);
      });
    });

    document.querySelectorAll("[data-setting]").forEach(function (b) {
      b.addEventListener("click", function () {
        var key = b.dataset.setting;
        var v = b.value;
        if (key === "options" || key === "dailyGoal") settings[key] = parseInt(v, 10);
        else settings[key] = v;
        saveState();
        document.querySelectorAll("[data-setting='" + key + "']").forEach(function (x) {
          x.setAttribute("aria-pressed", String(x.value === v));
        });
        if (key === "dailyGoal") renderHome();
      });
    });

    document.querySelectorAll("[data-nav]").forEach(function (b) {
      b.addEventListener("click", function () {
        var to = b.dataset.nav;
        if (to === "study" && b.dataset.studyTab) {
          studyState.tab = b.dataset.studyTab;
          studyState.query = "";
        }
        if (to === "export") exportProgress();
        else if (to === "import") $("import-file").click();
        else if (to === "again") startSession(session ? session.mode : "quick", session ? session.arg : null);
        else if (to === "reset") {
          if (confirm("Сбросить весь прогресс? Действие нельзя отменить.")) {
            progress = { terms: {}, items: {}, favorites: {}, sessions: [], daily: {} };
            saveState();
            renderHome();
            showScreen("home");
          }
        }
        else showScreen(to);
      });
    });

    document.querySelectorAll("[data-study-switch]").forEach(function (b) {
      b.addEventListener("click", function () {
        studyState.tab = b.dataset.studySwitch;
        studyState.query = "";
        renderStudy();
      });
    });

    $("import-file").addEventListener("change", function () {
      if (this.files && this.files[0]) importProgress(this.files[0]);
      this.value = "";
    });

    document.addEventListener("click", function (e) {
      var speakBtn = e.target.closest("[data-speak]");
      if (speakBtn) {
        e.stopPropagation();
        speakEn(speakBtn.dataset.speak, parseFloat(speakBtn.dataset.rate) || 0.95);
        return;
      }
      var copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        e.stopPropagation();
        copyText(copyBtn.dataset.copy, copyBtn);
        return;
      }
      var favBtn = e.target.closest("[data-fav]");
      if (favBtn) {
        e.stopPropagation();
        var fid = favBtn.dataset.fav;
        if (progress.favorites[fid]) delete progress.favorites[fid];
        else progress.favorites[fid] = true;
        saveState();
        if ($("screen-study").classList.contains("active") && studyState.tab === "phrases") {
          renderStudyPhrasesList();
        } else {
          favBtn.textContent = progress.favorites[fid] ? "★ В избранном" : "☆ В избранное";
        }
        return;
      }
      var relBtn = e.target.closest("[data-open-term]");
      if (relBtn) {
        e.stopPropagation();
        openTermModal(relBtn.dataset.openTerm);
        return;
      }
      var wfBtn = e.target.closest("[data-start-workflow]");
      if (wfBtn) {
        startSession("workflow", wfBtn.dataset.startWorkflow);
        return;
      }
    });

    $("modal-close").addEventListener("click", closeTermModal);
    $("term-modal").addEventListener("click", function (e) {
      if (e.target === $("term-modal")) closeTermModal();
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !$("term-modal").hidden) {
        closeTermModal();
        return;
      }
      if (!$("term-modal").hidden) return;
      if (!$("screen-session").classList.contains("active")) return;
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "textarea") return;

      if (e.key >= "1" && e.key <= "4") {
        var btns = document.querySelectorAll("#options .option");
        var i = parseInt(e.key, 10) - 1;
        if (btns[i] && !btns[i].disabled) btns[i].click();
      } else if (e.key === "Enter") {
        var next = $("btn-next");
        if (next) next.click();
      }
    });
  }

  // ---------- Запуск ----------

  function fillCategorySelect() {
    var sel = $("category-select");
    sel.innerHTML = "";
    bank.categories.forEach(function (c) {
      var n = bank.terms.filter(function (t) { return t.category === c.id; }).length;
      var opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.title + " (" + n + ")";
      sel.appendChild(opt);
    });
  }

  function registerSW() {
    if (window.VIBE_STANDALONE) return;
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (hadController) $("pwa-update-banner").hidden = false;
    });
    navigator.serviceWorker.register("sw.js").catch(function () { /* офлайн не критичен */ });
  }

  initStorageDefensively();
  loadState();
  loadBank(function (b) {
    bank = b;
    indexBank();
    fillCategorySelect();
    wireEvents();
    renderHome();
    registerSW();
  });
})();
