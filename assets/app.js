/* Вайб-квиз — движок тренажёра терминов, английского в коде и вайб-кодинга.
 * Без фреймворков и сборки: vanilla JS, localStorage, офлайн PWA.
 *
 * Возможности:
 *  - 8 режимов: Быстрая сессия, Английский в коде (EN в контексте), Практика (ситуации),
 *    Фразы для агента (RU / EN / RU→EN), По категории, Слабые места, Экзамен, Цепочка;
 *  - SRS: ящики Лейтнера 0–5, интервалы [0,1,2,4,8,16] дней;
 *  - Разбор с произношением, озвучкой (Web Speech API), коллокациями, примером
 *    из реального кода и кликабельными связанными терминами;
 *  - Справочник: поиск по терминам, цепочки вайб-кодинга, разговорник RU/EN с копированием.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "vibe-quiz.progress.v1";
  var BOX_INTERVALS_DAYS = [0, 1, 2, 4, 8, 16];
  var REQUEUE_OFFSET = 3;
  var QUICK_SIZE = 10, EXAM_SIZE = 20, WEAK_SIZE = 10, PHRASE_SIZE = 15, SCENARIO_SIZE = 10;
  var SESSIONS_KEPT = 50;
  var KIND_LABELS = {
    quick: "Быстрая сессия",
    english: "Английский в коде",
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

  function speakEn(text) {
    if (!canSpeak || !text) return;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(String(text));
      u.lang = "en-US";
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
    } catch (e) { /* браузер без голосов */ }
  }

  function audioBtnHtml(text, label) {
    if (!canSpeak || !text) return "";
    return '<button type="button" class="mini-btn" data-speak="' + escapeHtml(text) +
      '" aria-label="Озвучить на английском">🔊 ' + escapeHtml(label || "EN") + "</button>";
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
    return String(termStr || "").split(" или ")[0].trim();
  }

  // ---------- Состояние ----------

  var bank = null;
  var termsById = {};
  var settings = defaultSettings();
  var progress = { terms: {}, sessions: [], daily: {} };
  var storageOk = true;
  var session = null;
  var studyState = { tab: "terms", query: "", category: "all", filter: "all", phraseCat: "all" };

  function defaultSettings() {
    return { options: 2, direction: "term-def", dailyGoal: 20, phraseLang: "en" };
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.terms && parsed.sessions) {
          progress = {
            terms: parsed.terms,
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
      pool = wf.termIds.map(function (id) { return termsById[id]; }).filter(Boolean);
      return pool;
    } else if (mode === "english") {
      pool = pool.filter(function (t) { return !!t.enCloze; });
    }
    var now = Date.now();
    var rnd = session.rnd;

    function dueFirst(a, b) {
      var sa = termState(a.id), sb = termState(b.id);
      if (sa.due <= now && sb.due <= now) return sa.box - sb.box;
      if (sa.due <= now) return -1;
      if (sb.due <= now) return 1;
      return sa.due - sb.due;
    }

    if (mode === "weak") {
      var scored = pool.map(function (t) {
        var s = termState(t.id);
        var bad = s.wrong / (s.seen || 1);
        return { t: t, key: s.seen === 0 ? -1 : bad };
      }).sort(function (a, b) { return b.key - a.key; });
      return shuffle(scored.slice(0, WEAK_SIZE).map(function (x) { return x.t; }), rnd);
    }

    var sorted = pool.slice().sort(dueFirst);
    if (mode === "category") return sorted;
    var size = mode === "exam" ? EXAM_SIZE : QUICK_SIZE;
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
    };

    if (mode === "phrases") {
      var phrases = bank.phrases.slice();
      shuffle(phrases, session.rnd);
      session.queue = phrases.slice(0, PHRASE_SIZE).map(function (p) { return { phrase: p }; });
    } else if (mode === "scenarios") {
      var scs = (bank.scenarios || []).slice();
      shuffle(scs, session.rnd);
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
    renderCard(card);
  }

  function effectiveDirection() {
    if (session.mode === "english") return "en-cloze";
    return settings.direction;
  }

  function renderCard(card) {
    var isPhrase = !!card.phrase;
    var isScenario = !!card.scenario;
    var opts = settings.options;
    var dir = effectiveDirection();
    var questionText = "", kindLabel = "", metaHtml = "", audioHtml = "";
    var snippetEl = $("q-snippet");
    snippetEl.hidden = true;
    snippetEl.textContent = "";

    var choices = [];
    var catTitle = "";

    if (isScenario) {
      var sc = card.scenario;
      kindLabel = "Практика · " + sc.category;
      questionText = sc.situation;
      snippetEl.textContent = sc.snippet;
      snippetEl.hidden = false;
      $("q-text").className = "q-text";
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
      $("q-text").className = "q-text";
      var pDist = pickPhraseDistractors(p, opts - 1, session.rnd);
      var pAll = pDist.concat([p]);
      shuffle(pAll, session.rnd);
      choices = pAll.map(function (item) {
        return {
          id: item.id,
          label: pl === "ru" ? item.text : item.en,
          isRight: item.id === p.id,
        };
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
        $("q-text").className = "q-text";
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

    $("session-info").textContent =
      (KIND_LABELS[session.mode] || session.mode) +
      (catTitle && session.mode !== "category" ? " · " + catTitle : "") +
      " · " + (session.answered + 1) + " / " + session.totalPlanned;

    var pct = Math.round((session.answered / session.totalPlanned) * 100);
    var bar = $("session-bar");
    bar.setAttribute("aria-valuenow", String(pct));
    bar.firstElementChild.style.width = pct + "%";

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

    $("feedback-slot").innerHTML = "";
  }

  function answerPicked(btn, choice) {
    if (session.locked) return;
    session.locked = true;
    var card = session.current;
    var isPhrase = !!card.phrase;
    var isScenario = !!card.scenario;
    var correct = !!choice.isRight;

    session.answered++;
    var day = String(dayIndex(Date.now()));
    progress.daily[day] = (progress.daily[day] || 0) + 1;

    var catId = isPhrase ? "phrases" : isScenario ? "scenarios" : card.term.category;
    if (!session.byCategory[catId]) session.byCategory[catId] = { correct: 0, total: 0 };
    session.byCategory[catId].total++;

    if (session.mode === "exam") {
      session.examLog.push({ card: card, chosenId: choice.id, correct: correct });
      if (correct) {
        session.correct++;
        session.byCategory[catId].correct++;
      } else {
        session.wrongIds[isPhrase ? card.phrase.id : isScenario ? card.scenario.id : card.term.id] = true;
      }
      if (!isPhrase && !isScenario) applySrs(card.term.id, correct);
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
      session.wrongIds[isPhrase ? card.phrase.id : isScenario ? card.scenario.id : card.term.id] = true;
      renderFeedback(card, false);
      var at = Math.min(REQUEUE_OFFSET, session.queue.length);
      session.queue.splice(at, 0, card);
      session.totalPlanned++;
    }
    if (!isPhrase && !isScenario) applySrs(card.term.id, correct);
    saveState();
  }

  function applySrs(termId, correct) {
    var s = termState(termId);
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

  function renderFeedback(card, correct) {
    var slot = $("feedback-slot");
    var html = "";

    if (card.scenario) {
      var sc = card.scenario;
      html = '<div class="feedback ' + (correct ? "ok" : "bad") + '"><h3>' + (correct ? "Верно" : "Разбор ситуации") + "</h3>" +
        "<p>" + escapeHtml(sc.explanation) + "</p>" +
        '<div class="en-quote"><b>EN правило:</b> ' + escapeHtml(sc.enTakeaway) + " " +
        audioBtnHtml(sc.enTakeaway, "Слушать") + "</div>" +
        relatedChipsHtml(sc.relatedTerms) + "</div>";
    } else if (card.phrase) {
      var p = card.phrase;
      html = '<div class="feedback ' + (correct ? "ok" : "bad") + '"><h3>' + (correct ? "Верно" : "Ошибка") + "</h3>" +
        '<div class="phrase-pair">' +
        '<p><b>EN:</b> <span class="en-phrase">' + escapeHtml(p.en) + "</span></p>" +
        '<p><b>RU:</b> ' + escapeHtml(p.text) + "</p>" +
        (p.why ? '<p class="note"><b>Почему работает:</b> ' + escapeHtml(p.why) + "</p>" : "") +
        '<div class="mini-actions">' +
        '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.en) + '">📋 Копировать EN</button> ' +
        '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.text) + '">📋 Копировать RU</button> ' +
        audioBtnHtml(p.en, "Слушать EN") +
        "</div></div></div>";
    } else {
      var t = card.term;
      var dir = effectiveDirection();
      if (correct) {
        html = '<div class="feedback ok"><h3>Верно</h3>' +
          (t.enUsage ? '<div class="en-quote">' + escapeHtml(t.enUsage) + " " + audioBtnHtml(t.enUsage, "Слушать") + "</div>" : "") +
          (t.enUsageRu ? '<div class="note" style="margin-bottom:6px">' + escapeHtml(t.enUsageRu) + "</div>" : "") +
          (t.why ? "<p style='margin:4px 0'>" + escapeHtml(t.why) + "</p>" : "") +
          '<details class="more-details"><summary>Подробнее: EN, коллокации и связи</summary>' +
          termBreakdownHtml(t) + "</details></div>";
      } else {
        var head = (dir === "def-term" || dir === "en-cloze")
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
      html += "<table class='stats'><tr><th>Категория</th><th>Точность</th></tr>";
      cats.forEach(function (cid) {
        var c = session.byCategory[cid];
        var title = cid === "phrases" ? "Фразы"
          : cid === "scenarios" ? "Ситуации"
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
      "</select>";

    $("phrase-search").addEventListener("input", function () {
      studyState.query = this.value;
      renderStudyPhrasesList();
    });
    $("phrase-cat").addEventListener("change", function () {
      studyState.phraseCat = this.value;
      renderStudyPhrasesList();
    });
    renderStudyPhrasesList();
  }

  function renderStudyPhrasesList() {
    var q = studyState.query.trim().toLowerCase();
    var list = bank.phrases.filter(function (p) {
      if (studyState.phraseCat !== "all" && p.category !== studyState.phraseCat) return false;
      if (q) {
        var hay = (p.text + " " + (p.en || "") + " " + p.use + " " + p.category).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var body = $("study-body");
    if (!list.length) {
      body.innerHTML = '<p class="note">Ничего не найдено.</p>';
      return;
    }

    body.innerHTML = '<p class="note" style="margin:0 0 10px">Фраз: ' + list.length + "</p>" +
      '<div class="phrase-list">' + list.map(function (p) {
        return '<div class="phrase-card">' +
          '<div class="phrase-meta"><span class="status-pill">' + escapeHtml(p.category) + '</span> <span class="note">' + escapeHtml(p.use) + "</span></div>" +
          '<p class="en-phrase" style="margin:6px 0 4px">' + escapeHtml(p.en) + "</p>" +
          '<p style="margin:0 0 6px">' + escapeHtml(p.text) + "</p>" +
          (p.why ? '<p class="note" style="margin:0 0 8px">' + escapeHtml(p.why) + "</p>" : "") +
          '<div class="mini-actions">' +
            '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.en) + '">📋 Копировать EN</button> ' +
            '<button type="button" class="mini-btn" data-copy="' + escapeHtml(p.text) + '">📋 Копировать RU</button> ' +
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
    html += "<div class='strip'><span class='chip'>В работе <b>" + seen + "</b> / " + bank.terms.length + "</span>" +
      "<span class='chip'>Верных <b>" + correct + "</b>, ошибок <b>" + wrong + "</b></span></div>";

    html += "<table class='stats'><tr><th>Ящик</th><th>Карточек</th></tr>";
    boxes.forEach(function (n, i) {
      html += "<tr><td>Ящик " + i + (i === 0 ? " (новые/ошибки)" : " · " + BOX_INTERVALS_DAYS[i] + " дн.") + "</td><td>" + n + "</td></tr>";
    });
    html += "</table>";

    html += "<h2 style='font-size:1rem;margin-top:14px'>По категориям</h2>";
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
      app: "vibe-quiz", version: 2, exportedAt: new Date().toISOString(),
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
          terms: p.terms, sessions: p.sessions.slice(-SESSIONS_KEPT), daily: p.daily || {},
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
            progress = { terms: {}, sessions: [], daily: {} };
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

    // Делегирование кликов: озвучка, копирование, связанные термины, запуск цепочки
    document.addEventListener("click", function (e) {
      var speakBtn = e.target.closest("[data-speak]");
      if (speakBtn) {
        e.stopPropagation();
        speakEn(speakBtn.dataset.speak);
        return;
      }
      var copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        e.stopPropagation();
        copyText(copyBtn.dataset.copy, copyBtn);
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
