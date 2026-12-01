/* 粤申题库 · 工作台运行时（考试 / 复盘 / 训练 / 档案）
   全部状态只存本机浏览器；不连服务器，不虚构数据。 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var CN = '一二三四五六七八九十';

  /* ---------------- 存储层：任何一步失败都要如实反映 ---------------- */
  var Store = (function () {
    var backend = null, persistent = false, memory = {};
    try {
      window.localStorage.setItem('ys.probe', '1');
      window.localStorage.removeItem('ys.probe');
      backend = window.localStorage; persistent = true;
    } catch (e) {
      try {
        window.sessionStorage.setItem('ys.probe', '1');
        window.sessionStorage.removeItem('ys.probe');
        backend = window.sessionStorage;
      } catch (e2) { backend = null; }
    }
    function get(key, fallback) {
      try {
        var raw = backend ? backend.getItem(key) : memory[key];
        if (!raw) { return fallback; }
        var value = JSON.parse(raw);
        return (value === null || value === undefined) ? fallback : value;
      } catch (e) { return fallback; }
    }
    function set(key, value) {
      var raw = JSON.stringify(value);
      try {
        if (backend) { backend.setItem(key, raw); return true; }
        memory[key] = raw; return false;
      } catch (e) { return false; }
    }
    function del(key) {
      try { if (backend) { backend.removeItem(key); } else { delete memory[key]; } } catch (e) {}
    }
    return { get: get, set: set, del: del, persistent: persistent,
             mode: backend === window.localStorage ? 'localStorage' : (backend ? 'sessionStorage' : 'memory') };
  })();

  var KEY = {
    ans: function (slug) { return 'ys.ans.v1.' + slug; },
    exam: function (slug) { return 'ys.exam.v1.' + slug; },
    rec: 'ys.records.v1',
    prefs: 'ys.prefs.v1',
    marks: function (slug) { return 'ys.marks.v1.' + slug; }
  };
  var prefs = Store.get(KEY.prefs, {});

  function savePrefs() { Store.set(KEY.prefs, prefs); }

  function countChars(text) { return (text || '').replace(/\s+/g, '').length; }

  function fmtClock(sec) {
    if (sec < 0) { sec = 0; }
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function fmtDate(ts) {
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------------- 试卷页 ---------------- */
  function initPaperPage() {
    var body = document.body;
    var slug = body.getAttribute('data-slug');
    var examView = $('#view-exam'), reviewView = $('#view-review'), staticView = $('#view-static');
    var tabs = $$('.viewtab');
    var hasExam = !!examView;
    var state = Store.get(KEY.exam(slug), null);
    var answers = Store.get(KEY.ans(slug), {});
    var dirty = false;
    var expireNotified = false;   // 只有真正编辑过才落盘，避免未改动的标签页覆盖其它标签页的作答
    var questions = $$('.ex-q').map(function (el) {
      return {
        el: el,
        no: parseInt(el.getAttribute('data-no'), 10),
        score: el.getAttribute('data-score'),
        limitMin: el.getAttribute('data-limit-min') ? parseInt(el.getAttribute('data-limit-min'), 10) : null,
        limitMax: el.getAttribute('data-limit-max') ? parseInt(el.getAttribute('data-limit-max'), 10) : null,
        type: el.getAttribute('data-type'),
        input: $('.ex-input', el),
        countEl: $('.ex-count', el),
        flagBtn: $('.ex-flag', el)
      };
    });
    var totalSeconds = hasExam ? (parseInt(examView.getAttribute('data-duration') || '150', 10)) * 60 : 0;
    if (hasExam) {
      var raw = $('#view-exam');
      var d = raw ? raw.getAttribute('data-duration') : null;
      if (d) { totalSeconds = parseInt(d, 10) * 60; }
    }
    var current = 0;
    var timerId = null;
    var saveTimer = null;

    function persistExact(force) {
      if (!dirty && !force) { return true; }
      var ok = Store.set(KEY.ans(slug), answers);
      if (ok) { dirty = false; }
      return ok;
    }

    function setSave(state, text) {
      var el = $('[data-save]');
      if (!el) { return; }
      el.setAttribute('data-state', state);
      el.textContent = text;
    }

    function nowSavedLabel() {
      var t = new Date();
      var p = function (n) { return n < 10 ? '0' + n : n; };
      return '已保存 ' + p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds());
    }

    function markDirty(entry) {
      setSave('saving', '保存中…');
      if (saveTimer) { clearTimeout(saveTimer); }
      saveTimer = setTimeout(function () {
        entry.updated = Date.now();
        var ok = persistExact();
        if (!ok) {
          setSave('error', '保存失败，点此重试');
          return;
        }
        if (!Store.persistent) { setSave('warn', '仅本次会话可见（浏览器禁止本地存储）'); }
        else { setSave('saved', nowSavedLabel()); }
      }, 550);
    }

    /* --- 计时：绝对截止时间模型 ---
       状态字段：startedAt / endAt / duration / status(running|expired|submitted) / submittedAt
       兼容 v2.0 的 deadline / expired 字段，读取时归一化，写入时两者同时保留一版。 */
    function newState() {
      var now = Date.now();
      return {
        startedAt: now,
        endAt: now + totalSeconds * 1000,
        deadline: now + totalSeconds * 1000,
        duration: totalSeconds / 60,
        status: 'running',
        submittedAt: null
      };
    }

    function normalizeExam(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
      var st = {};
      for (var k in raw) { if (Object.prototype.hasOwnProperty.call(raw, k)) { st[k] = raw[k]; } }
      st.startedAt = Number(st.startedAt) || Date.now();
      st.duration = Number(st.duration) || (totalSeconds / 60);
      if (typeof st.endAt !== 'number') {
        st.endAt = (typeof st.deadline === 'number') ? st.deadline : (st.startedAt + st.duration * 60000);
      }
      st.deadline = st.endAt;   // 兼容旧读取方
      st.submittedAt = (typeof st.submittedAt === 'number') ? st.submittedAt : null;
      var status = st.status;
      if (status !== 'running' && status !== 'expired' && status !== 'submitted') {
        status = st.submittedAt ? 'submitted' : (st.expired ? 'expired' : 'running');
      }
      st.status = status;
      st.expired = status === 'expired';
      return st;
    }

    function ensureState() {
      if (!state) {
        var saved = normalizeExam(Store.get(KEY.exam(slug), null));
        if (saved) { state = saved; }
        else {
          state = newState();
          Store.set(KEY.exam(slug), state);
        }
      }
      return state;
    }

    function saveState() {
      if (!state) { return; }
      state.deadline = state.endAt;
      state.expired = state.status === 'expired';
      Store.set(KEY.exam(slug), state);
    }

    function remainingSeconds(st) {
      if (st.status === 'submitted' && st.submittedAt) {
        return Math.max(0, Math.round((st.endAt - st.submittedAt) / 1000));
      }
      return Math.max(0, Math.round((st.endAt - Date.now()) / 1000));
    }

    function tick() {
      if (!hasExam) { return; }
      var el = $('[data-timer]');
      if (!el) { return; }
      var st = ensureState();
      var left = remainingSeconds(st);
      if (st.status === 'submitted') {
        el.textContent = fmtClock(left);
        el.setAttribute('data-state', 'submitted');
        return;
      }
      if (left <= 0) {
        if (st.status !== 'expired') {
          st.status = 'expired';
          st.expiredAt = Date.now();
          saveState();           // 保留原始 endAt，便于复盘真实用时
          onExpire();
        }
        el.textContent = '00:00';
        el.setAttribute('data-state', 'expired');
        return;
      }
      el.textContent = fmtClock(left);
      el.setAttribute('data-state', left <= 300 ? 'urgent' : 'running');
    }

    // 页面从后台/休眠恢复时立刻按当前时间重算，不等待下一个 tick
    function syncOnResume() {
      if (!hasExam) { return; }
      var st = ensureState();
      if (st.status === 'running' && Date.now() >= st.endAt) {
        st.status = 'expired';
        st.expiredAt = Date.now();
        saveState();
        lockInputs();
        tick();
        onExpire();
        return;
      }
      tick();
    }

    // 让考场正好填满视口：桌面端双栏不出现页面级滚动，改由两栏各自滚动。
    function fitExam() {
      var split = $('.ex-split');
      if (!split) { return; }
      if (window.innerWidth <= 820) { split.style.height = ''; return; }
      var rect = split.getBoundingClientRect();
      var top = rect.top + (window.pageYOffset || document.documentElement.scrollTop || 0);
      var height = Math.max(360, window.innerHeight - top - 16);
      split.style.height = height + 'px';
      var over = document.documentElement.scrollHeight - window.innerHeight;
      if (over > 0) { split.style.height = Math.max(360, height - over) + 'px'; }
    }

    function startTimer() {
      if (!hasExam) { return; }
      tick();
      if (timerId) { window.clearInterval(timerId); }
      timerId = window.setInterval(tick, 1000);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) { syncOnResume(); }
      });
      window.addEventListener('focus', syncOnResume);
      window.addEventListener('pageshow', syncOnResume);
    }

    function onExpire() {
      setSave('warn', '考试时间到');
      lockInputs();
      if (expireNotified) { return; }
      expireNotified = true;
      openDialog('时间到', '<p>本卷计时已结束，作答区的输入已锁定；计时不会重置，刷新页面也保持锁定。</p>' +
        '<p class="dlg-note">按现有规则：只锁卷，不自动交卷。你可以自己交卷并查看参考答案与复盘。</p>', [
        { label: '交卷并查看解析', primary: true, action: function () { submit(true); } },
        { label: '继续停留在本页', action: function () {} }
      ]);
    }

    function lockInputs() {
      questions.forEach(function (q) { if (q.input) { q.input.readOnly = true; } });
      var flagBox = $('.ex-flag');
      $$('.ex-flag').forEach(function (b) { b.disabled = true; });
    }

    // 进入页面时按持久化状态恢复：已交卷 / 已超时都要立刻锁住
    function applyPersistedState(st) {
      if (st.status === 'submitted') {
        lockInputs();
        setSave('saved', '已交卷 · ' + fmtDate(st.submittedAt));
        return 'submitted';
      }
      if (st.status === 'expired' || Date.now() >= st.endAt) {
        st.status = 'expired';
        if (!st.expiredAt) { st.expiredAt = Date.now(); }
        saveState();
        lockInputs();
        setSave('warn', '考试时间到');
        tick();
        onExpire();
        return 'expired';
      }
      return 'running';
    }

    /* --- 字数 --- */
    function renderCount(q) {
      if (!q.countEl) { return; }
      var n = countChars(q.input ? q.input.value : '');
      var text = n + ' 字';
      q.countEl.setAttribute('data-count', String(n));
      if (q.limitMax && n > q.limitMax) {
        text += ' · 超出 ' + (n - q.limitMax) + ' 字（上限 ' + q.limitMax + '）';
        q.countEl.setAttribute('data-over', 'true');
      } else if (q.limitMax) {
        text += ' / ' + q.limitMax;
        q.countEl.removeAttribute('data-over');
      } else {
        q.countEl.removeAttribute('data-over');
      }
      if (q.limitMin && n < q.limitMin) {
        q.countEl.setAttribute('data-under', 'true');
      } else { q.countEl.removeAttribute('data-under'); }
      q.countEl.textContent = text;
    }

    /* --- 题目切换 --- */
    function showQuestion(index, opts) {
      if (!questions.length) { return; }
      index = Math.max(0, Math.min(questions.length - 1, index));
      current = index;
      questions.forEach(function (q, i) {
        q.el.classList.toggle('is-active', i === index);
        q.el.hidden = i !== index;
      });
      $$('.qchip').forEach(function (chip, i) {
        chip.classList.toggle('active', i === index);
        chip.setAttribute('aria-selected', i === index ? 'true' : 'false');
      });
      renderProgress();
      if (!opts || !opts.silent) {
        var input = questions[index].input;
        if (input && !input.readOnly) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
      }
    }

    function renderProgress() {
      var box = $('[data-progress]');
      if (!box) { return; }
      var parts = questions.map(function (q, i) {
        var done = countChars(q.input ? q.input.value : '') > 0;
        var flagged = answers[q.no] && answers[q.no].flagged;
        return '<span class="pg' + (i === current ? ' is-current' : '') + (done ? ' is-done' : '') +
               (flagged ? ' is-flagged' : '') + '" title="第' + CN[i] + '题' + (done ? ' · 已作答' : ' · 未作答') +
               (flagged ? ' · 待检查' : '') + '">' + (i + 1) + '</span>';
      });
      box.innerHTML = parts.join('');
      var st = Store.get(KEY.exam(slug), null);
      if (st && st.submittedAt) { box.setAttribute('data-submitted', 'true'); }
    }

    function updateFlags() {
      questions.forEach(function (q) {
        var entry = answers[q.no] || {};
        if (q.flagBtn) {
          q.flagBtn.setAttribute('aria-pressed', entry.flagged ? 'true' : 'false');
          q.flagBtn.textContent = entry.flagged ? '已标记待检查' : '标记待检查';
        }
        var chip = $('.qchip[data-goto-q="' + q.no + '"]');
        if (chip) { chip.classList.toggle('is-flagged', !!entry.flagged); }
      });
      renderProgress();
    }

    /* --- 分栏 --- */
    function applySplit(percent, persist) {
      percent = Math.max(30, Math.min(70, percent));
      var split = $('.ex-split');
      if (!split) { return; }
      split.style.setProperty('--split', percent + '%');
      split.setAttribute('data-split', String(Math.round(percent)));
      var handle = $('.ex-splitter');
      if (handle) { handle.setAttribute('aria-valuenow', String(Math.round(percent))); }
      if (persist) { prefs.split = percent; savePrefs(); }
    }

    function initSplit() {
      var split = $('.ex-split'), handle = $('.ex-splitter');
      if (!split || !handle) { return; }
      applySplit(typeof prefs.split === 'number' ? prefs.split : 52, false);
      var dragging = false;
      function setFromClientX(x) {
        var box = split.getBoundingClientRect();
        if (!box.width) { return; }
        applySplit(((x - box.left) / box.width) * 100, false);
      }
      function onMove(e) {
        if (!dragging) { return; }
        var x = e.touches ? e.touches[0].clientX : e.clientX;
        setFromClientX(x);
        if (e.cancelable) { e.preventDefault(); }
      }
      function stop() {
        if (!dragging) { return; }
        dragging = false;
        document.body.classList.remove('is-dragging');
        applySplit(parseFloat(split.getAttribute('data-split')) || 52, true);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', stop);
        window.removeEventListener('touchmove', onMove);
        window.removeEventListener('touchend', stop);
      }
      function start(e) {
        dragging = true;
        document.body.classList.add('is-dragging');
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', stop);
        window.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('touchend', stop);
        if (e.cancelable) { e.preventDefault(); }
      }
      handle.addEventListener('mousedown', start);
      handle.addEventListener('touchstart', start, { passive: true });
      handle.addEventListener('keydown', function (e) {
        var step = e.shiftKey ? 8 : 2, value = parseFloat(split.getAttribute('data-split')) || 52;
        if (e.key === 'ArrowLeft') { applySplit(value - step, true); e.preventDefault(); }
        if (e.key === 'ArrowRight') { applySplit(value + step, true); e.preventDefault(); }
      });
      handle.addEventListener('dblclick', function () { applySplit(52, true); });
    }

    /* --- 交卷 --- */
    function submit(force) {
      var st = ensureState();
      if (st.submittedAt) { return; }
      var blanks = questions.filter(function (q) { return countChars(q.input ? q.input.value : '') === 0; });
      var flagged = questions.filter(function (q) { return answers[q.no] && answers[q.no].flagged; });
      if (!force) {
        var rows = '';
        if (blanks.length) {
          rows += '<p class="dlg-warn">未作答 ' + blanks.length + ' 题：第' +
            blanks.map(function (q) { return CN[q.no - 1]; }).join('、') + '题</p>';
        }
        if (flagged.length) {
          rows += '<p class="dlg-warn">标记待检查 ' + flagged.length + ' 题：第' +
            flagged.map(function (q) { return CN[q.no - 1]; }).join('、') + '题</p>';
        }
        if (!rows) { rows = '<p>全部题目均已作答，交卷后不能继续修改本机作答。</p>'; }
        rows += '<p class="dlg-note">交卷只结束本机练习并记录用时；评分依据仍是试卷原文的参考批改。</p>';
        openDialog('确认交卷？', rows, [
          { label: '确认交卷', primary: true, action: function () { doSubmit(); } },
          { label: '继续作答', action: function () {} }
        ]);
        return;
      }
      doSubmit();
    }

    function doSubmit() {
      var st = ensureState();
      if (st.status === 'submitted') { return; }
      st.submittedAt = Date.now();
      st.status = 'submitted';
      saveState();
      dirty = true;
      persistExact(true);
      lockInputs();
      tick();
      renderProgress();
      recordRun(st);
      setSave('saved', '已交卷 · ' + fmtDate(st.submittedAt));
      var tabsBox = $$('.viewtab [data-goto]');
      setView('review');
      var usedSec = Math.max(0, Math.round((st.submittedAt - st.startedAt) / 1000));
      var back = openDialog('已交卷', '<p>本机记录已保存：用时 ' + fmtDuration(usedSec) +
        '。现在可以逐题对照参考答案与分点，做采分点自查。</p>', [
        { label: '进入复盘对照', primary: true, action: function () { setView('review'); } },
        { label: '继续查看解析', action: function () { setView('analysis'); } }
      ]);
      return back;
    }

    function recordRun(st) {
      var list = Store.get(KEY.rec, []);
      if (!Array.isArray(list)) { list = []; }
      var words = questions.map(function (q) { return countChars(q.input ? q.input.value : ''); });
      var flagged = questions.filter(function (q) { return answers[q.no] && answers[q.no].flagged; }).map(function (q) { return q.no; });
      var entry = {
        slug: slug, date: document.body.getAttribute('data-date') || '',
        theme: document.body.getAttribute('data-theme') || '',
        submittedAt: st.submittedAt, startedAt: st.startedAt,
        elapsedSec: Math.max(0, Math.round((st.submittedAt - st.startedAt) / 1000)),
        minutes: Math.max(0, Math.round((st.submittedAt - st.startedAt) / 60000)),
        words: words, totalWords: words.reduce(function (a, b) { return a + b; }, 0),
        flagged: flagged,
        types: questions.map(function (q) { return q.type; })
      };
      var index = -1;
      for (var i = 0; i < list.length; i++) { if (list[i].slug === slug) { index = i; } }
      if (index >= 0) { list[index] = entry; } else { list.push(entry); }
      list.slice(0, 200);
      Store.set(KEY.rec, list);
    }

    /* --- 视图切换 --- */
    function setView(name, opts) {
      var available = tabs.map(function (t) { return t.getAttribute('data-goto'); });
      if (available.indexOf(name) < 0) { name = available[0] || 'analysis'; }
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-goto') === name;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      if (examView) { examView.hidden = name !== 'exam'; }
      if (reviewView) { reviewView.hidden = name !== 'review'; }
      if (staticView) {
        staticView.hidden = !(name === 'news' || name === 'analysis');
        $$('.part', staticView).forEach(function (part) {
          var code = part.getAttribute('data-part') || '';
          var show = name === 'news' ? (code === '01' || code === '02') : (code !== '01' && code !== '02');
          part.hidden = !show;
        });
        var nav = $('.reader-nav');
        if (nav) { nav.hidden = name === 'exam'; }
        // 进入阅读视图时展开第一个可见板块，避免整页都是折叠标题。
        if (name === 'news' || name === 'analysis') {
          var shown = $$('.part', staticView).filter(function (p) { return !p.hidden; });
          if (shown.length && shown.every(function (p) { return p.classList.contains('closed'); })) {
            var first = shown[0];
            first.classList.remove('closed');
            var head = $('.part-head', first), body = $('.part-body', first);
            if (head) { head.setAttribute('aria-expanded', 'true'); }
            if (body) { body.hidden = false; }
          }
        }
      }
      document.body.setAttribute('data-view', name);
      if (name === 'exam') { requestAnimationFrame(fitExam); }
      if (!opts || !opts.noScroll) { window.scrollTo({ top: 0, behavior: 'auto' }); }
      if (name === 'review') { renderReview(); }
    }

    /* --- 复盘 --- */
    function renderReview() {
      if (!reviewView) { return; }
      $$('.rv-q', reviewView).forEach(function (card) {
        var no = parseInt(card.getAttribute('data-rv-no'), 10);
        var entry = answers[no] || {};
        var text = (entry.text || '').trim();
        var mine = $('[data-mine="' + no + '"]', card);
        if (mine) {
          if (text) {
            mine.innerHTML = text.split(/\n{2,}/).filter(Boolean).map(function (p) {
              return '<p>' + p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>') + '</p>';
            }).join('');
          } else {
            mine.innerHTML = '<p class="rv-empty">本机没有这道题的作答记录。</p>';
          }
        }
        var stat = $('[data-mine-stat="' + no + '"]', card);
        if (stat) {
          stat.textContent = text ? (countChars(text) + ' 字' + (entry.updated ? ' · ' + fmtDate(entry.updated) + ' 更新' : '')) : '尚未作答';
        }
      });
    }

    /* --- 标记数据：自查 + 高亮批注共用 ys.marks.v1.<slug> --- */
    function marksData() {
      var raw = Store.get(KEY.marks(slug), {});
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return { selfCheck: {}, highlights: [] }; }
      if ('selfCheck' in raw || 'highlights' in raw) {
        return {
          selfCheck: (raw.selfCheck && typeof raw.selfCheck === 'object' && !Array.isArray(raw.selfCheck)) ? raw.selfCheck : {},
          highlights: Array.isArray(raw.highlights) ? raw.highlights.filter(function (h) {
            return h && typeof h === 'object' && typeof h.mat === 'number' && typeof h.quote === 'string';
          }) : []
        };
      }
      return { selfCheck: raw, highlights: [] };   // v2.0：扁平自查表
    }

    function saveMarksData(data) {
      Store.set(KEY.marks(slug), { selfCheck: data.selfCheck || {}, highlights: data.highlights || [] });
    }

    function initSelfCheck() {
      var data = marksData();
      $$('[data-selfcheck]').forEach(function (input) {
        var key = input.getAttribute('data-selfcheck');
        input.checked = !!data.selfCheck[key];
        input.addEventListener('change', function () {
          var d = marksData();
          d.selfCheck[key] = input.checked;
          saveMarksData(d);
        });
      });
    }

    /* --- 材料高亮与批注 --- */
    function initHighlights() {
      var body = $('[data-materials]');
      if (!body) { return; }
      var toolbar = $('[data-hl-toolbar]');
      var warnEl = $('[data-hl-warn]');
      var panel = null;
      var pendingSel = null;
      var invalidList = [];

      function materials() { return $$('.ex-material', body); }

      function matOf(node) {
        var el = node && (node.nodeType === 1 ? node : node.parentNode);
        while (el && el !== body) {
          if (el.classList && el.classList.contains('ex-material')) { return el; }
          el = el.parentNode;
        }
        return null;
      }

      function textNodesOf(root) {
        var out = [];
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        var n;
        while ((n = walker.nextNode())) { out.push(n); }
        return out;
      }

      function flatOf(root) {
        var nodes = textNodesOf(root), pos = 0, text = '', map = [];
        nodes.forEach(function (n) {
          var s = pos;
          pos += n.nodeValue.length;
          map.push({ node: n, start: s, end: pos });
          text += n.nodeValue;
        });
        return { text: text, map: map };
      }

      function offsetIn(map, node, offset) {
        for (var i = 0; i < map.length; i++) {
          if (map[i].node === node) { return map[i].start + offset; }
        }
        return -1;
      }

      function selectionOffsets(root) {
        var sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { return null; }
        var range = sel.getRangeAt(0);
        if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) { return null; }
        if (matOf(range.startContainer) !== root || matOf(range.endContainer) !== root) { return null; }
        var flat = flatOf(root);
        var s = offsetIn(flat.map, range.startContainer, range.startOffset);
        var e = offsetIn(flat.map, range.endContainer, range.endOffset);
        if (s < 0 || e < 0 || e <= s) { return null; }
        return { start: s, end: e, quote: flat.text.slice(s, e) };
      }

      /* 定位：先按偏移校正，再按原文回找（重复文本用前后文打分） */
      function locate(text, h) {
        if (typeof h.start === 'number' && typeof h.end === 'number' &&
            text.slice(h.start, h.end) === h.quote) {
          return { start: h.start, end: h.end, exact: true };
        }
        var quote = h.quote || '';
        if (!quote) { return null; }
        var hits = [], idx = text.indexOf(quote);
        while (idx >= 0) { hits.push(idx); idx = text.indexOf(quote, idx + 1); }
        if (!hits.length) { return null; }
        if (hits.length === 1) { return { start: hits[0], end: hits[0] + quote.length, exact: false }; }
        var best = null;
        hits.forEach(function (i) {
          var pre = text.slice(Math.max(0, i - (h.prefix || '').length), i);
          var suf = text.slice(i + quote.length, i + quote.length + (h.suffix || '').length);
          var score = (h.prefix && pre === h.prefix ? 2 : 0) + (h.suffix && suf === h.suffix ? 2 : 0);
          if (!best || score > best.score) { best = { score: score, start: i }; }
        });
        return { start: best.start, end: best.start + quote.length, exact: false };
      }

      function unwrapMarks() {
        $$('mark.ys-hl', body).forEach(function (m) {
          var parent = m.parentNode;
          if (!parent) { return; }
          while (m.firstChild) { parent.insertBefore(m.firstChild, m); }
          parent.removeChild(m);
          parent.normalize();
        });
      }

      function applyRanges(root, list) {
        var flat = flatOf(root);
        var nodes = flat.map.slice();
        list.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
        nodes.forEach(function (item) {
          var text = item.node.nodeValue;
          if (!text) { return; }
          var segs = [], cursor = 0;
          list.forEach(function (r) {
            var s = Math.max(r.start, item.start), e = Math.min(r.end, item.end);
            if (s >= e) { return; }
            var ls = s - item.start, le = e - item.start;
            if (ls < cursor) { return; }        // 已合并的重叠部分跳过
            if (ls > cursor) { segs.push({ text: text.slice(cursor, ls) }); }
            segs.push({ text: text.slice(ls, le), id: r.id, note: r.note });
            cursor = le;
          });
          if (!segs.length) { return; }
          if (cursor < text.length) { segs.push({ text: text.slice(cursor) }); }
          var frag = document.createDocumentFragment();
          segs.forEach(function (seg) {
            if (seg.id) {
              var m = document.createElement('mark');
              m.className = 'ys-hl' + (seg.note ? ' has-note' : '');
              m.setAttribute('data-hl', seg.id);
              m.setAttribute('tabindex', '0');
              m.setAttribute('role', 'mark');
              m.textContent = seg.text;
              frag.appendChild(m);
            } else {
              frag.appendChild(document.createTextNode(seg.text));
            }
          });
          if (item.node.parentNode) { item.node.parentNode.replaceChild(frag, item.node); }
        });
      }

      function updateWarn(invalid) {
        invalidList = invalid || [];
        if (!warnEl) { return; }
        if (!invalidList.length) { warnEl.hidden = true; warnEl.textContent = ''; return; }
        warnEl.hidden = false;
        warnEl.textContent = '有 ' + invalidList.length + ' 处批注因原文调整无法定位（已保留）';
      }

      function restoreMarks() {
        unwrapMarks();
        var data = marksData();
        var invalid = [], repaired = false;
        materials().forEach(function (root) {
          var mat = parseInt(root.getAttribute('data-mat'), 10);
          var flat = flatOf(root);
          var list = [];
          data.highlights.forEach(function (h) {
            if (h.mat !== mat) { return; }
            var hit = locate(flat.text, h);
            if (!hit) { invalid.push(h); return; }
            if (!hit.exact) { h.start = hit.start; h.end = hit.end; repaired = true; }
            list.push({ id: h.id, start: hit.start, end: hit.end, note: !!h.note });
          });
          if (list.length) { applyRanges(root, list); }
        });
        if (repaired) { saveMarksData(data); }
        updateWarn(invalid);
        return { invalid: invalid, repaired: repaired, count: data.highlights.length };
      }

      function hideToolbar() {
        pendingSel = null;
        if (toolbar) { toolbar.hidden = true; }
      }

      function showToolbar(rect) {
        if (!toolbar) { return; }
        toolbar.hidden = false;
        var w = toolbar.offsetWidth || 190, h = toolbar.offsetHeight || 34;
        var left = Math.min(Math.max(8, rect.left + rect.width / 2 - w / 2), window.innerWidth - w - 8);
        var top = rect.top - h - 8;
        if (top < 8) { top = rect.bottom + 8; }
        toolbar.style.left = Math.round(left) + 'px';
        toolbar.style.top = Math.round(top) + 'px';
      }

      function clearSelection() {
        var sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); }
      }

      function onSelectEnd() {
        window.setTimeout(function () {
          var sel = window.getSelection();
          if (!sel || sel.isCollapsed) { hideToolbar(); return; }
          var root = matOf(sel.anchorNode);
          if (!root) { hideToolbar(); return; }
          var off = selectionOffsets(root);
          if (!off || !off.quote.trim()) { hideToolbar(); return; }
          pendingSel = { root: root, mat: parseInt(root.getAttribute('data-mat'), 10), start: off.start, end: off.end, quote: off.quote };
          showToolbar(sel.getRangeAt(0).getBoundingClientRect());
        }, 10);
      }

      function flatSlice(root, start, end) {
        return flatOf(root).text.slice(start, end);
      }

      function createHighlight(sel, note) {
        var data = marksData();
        var now = Date.now();
        var merged = false;
        var flat = flatOf(sel.root);
        data.highlights.forEach(function (h) {
          if (merged || h.mat !== sel.mat) { return; }
          if (sel.start < h.end && h.start < sel.end) {          // 重叠 → 合并
            var s = Math.min(h.start, sel.start), e = Math.max(h.end, sel.end);
            h.start = s; h.end = e;
            h.quote = flat.text.slice(s, e);
            h.prefix = flat.text.slice(Math.max(0, s - 12), s);
            h.suffix = flat.text.slice(e, e + 12);
            h.updatedAt = now;
            if (note) { h.note = note; }
            merged = true;
          }
        });
        var id = null;
        if (!merged) {
          id = 'hl_' + now.toString(36) + Math.random().toString(36).slice(2, 6);
          data.highlights.push({
            id: id, mat: sel.mat, start: sel.start, end: sel.end, quote: sel.quote,
            prefix: flat.text.slice(Math.max(0, sel.start - 12), sel.start),
            suffix: flat.text.slice(sel.end, sel.end + 12),
            color: 'warm', note: note || '', createdAt: now, updatedAt: now
          });
        }
        saveMarksData(data);
        restoreMarks();
        clearSelection();
        hideToolbar();
        return id;
      }

      /* --- 侧边批注面板 --- */
      function ensurePanel() {
        if (panel) { return panel; }
        panel = document.createElement('div');
        panel.className = 'hl-panel';
        panel.hidden = true;
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', '批注');
        // 优先挂在材料阅读区，避免遮挡右侧答题正文；窄屏由 CSS 改为底部面板
        var hostPane = $('.ex-pane.ex-materials');
        (hostPane || document.body).appendChild(panel);
        panel.addEventListener('click', function (e) {
          var act = e.target.getAttribute && e.target.getAttribute('data-hl-panel');
          if (!act) { return; }
          var state = panel.__state || {};
          if (act === 'close') { panel.hidden = true; return; }
          if (act === 'save') {
            var text = $('textarea', panel).value.trim();
            if (state.onSave) { state.onSave(text); }
            panel.hidden = true;
            return;
          }
          if (act === 'delete') {
            if (state.onDelete) { state.onDelete(); }
            panel.hidden = true;
          }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && panel && !panel.hidden) { panel.hidden = true; }
        });
        return panel;
      }

      function openNotePanel(sel, existingId) {
        var p = ensurePanel();
        var data = marksData();
        var h = existingId ? data.highlights.filter(function (x) { return x.id === existingId; })[0] : null;
        var quote = h ? h.quote : sel.quote;
        p.innerHTML =
          '<h3>' + (h ? '编辑批注' : '添加批注') + '</h3>' +
          '<p class="hl-quote">' + escapeHtml(quote.slice(0, 160)) + (quote.length > 160 ? '…' : '') + '</p>' +
          '<textarea placeholder="写下你的理解、易错点或采分点提示…" aria-label="批注内容"></textarea>' +
          '<div class="hl-acts">' +
          (h ? '<button type="button" class="hl-danger" data-hl-panel="delete">删除标记</button>' : '') +
          '<button type="button" data-hl-panel="close">取消</button>' +
          '<button type="button" class="hl-primary" data-hl-panel="save">保存</button>' +
          '</div>';
        $('textarea', p).value = h ? (h.note || '') : '';
        p.__state = {
          onSave: function (text) {
            if (h) {
              h.note = text; h.updatedAt = Date.now(); saveMarksData(data); restoreMarks();
            } else if (sel) {
              createHighlight(sel, text);
            }
          },
          onDelete: function () {
            var d = marksData();
            d.highlights = d.highlights.filter(function (x) { return x.id !== h.id; });
            saveMarksData(d); restoreMarks();
          }
        };
        p.hidden = false;
        setTimeout(function () { var t = $('textarea', p); if (t) { t.focus(); } }, 30);
      }

      function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }

      /* --- 交互绑定 --- */
      body.addEventListener('mouseup', onSelectEnd);
      body.addEventListener('keyup', function (e) { if (e.shiftKey || e.key === 'Shift') { onSelectEnd(); } });
      body.addEventListener('scroll', hideToolbar, true);
      document.addEventListener('mousedown', function (e) {
        if (toolbar && !toolbar.contains(e.target) && !body.contains(e.target)) { hideToolbar(); }
      });

      if (toolbar) {
        toolbar.addEventListener('click', function (e) {
          var act = e.target.getAttribute && e.target.getAttribute('data-hl-act');
          if (!act) { return; }
          if (act === 'cancel') { clearSelection(); hideToolbar(); return; }
          if (!pendingSel) { return; }
          if (act === 'highlight') { createHighlight(pendingSel, ''); }
          if (act === 'note') { openNotePanel(pendingSel, null); }
        });
      }

      body.addEventListener('click', function (e) {
        var mark = e.target.closest ? e.target.closest('mark.ys-hl') : null;
        if (!mark) { return; }
        openNotePanel(null, mark.getAttribute('data-hl'));
      });
      body.addEventListener('keydown', function (e) {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('ys-hl')) {
          e.preventDefault();
          openNotePanel(null, e.target.getAttribute('data-hl'));
        }
      });

      if (warnEl) {
        warnEl.addEventListener('click', function () {
          if (!invalidList.length) { return; }
          var p = ensurePanel();
          p.innerHTML = '<h3>无法定位的标记</h3>' +
            '<p class="hl-quote">原文调整后这些标记找不到对应文字，已保留在你的数据里。确认无用可以删除。</p>' +
            '<ul class="hl-list">' + invalidList.map(function (h) {
              return '<li><span class="hl-list-text">' + escapeHtml((h.quote || '').slice(0, 40)) + '</span>' +
                '<button type="button" data-hl-del="' + escapeHtml(h.id) + '">删除</button></li>';
            }).join('') + '</ul>' +
            '<div class="hl-acts"><button type="button" data-hl-panel="close">关闭</button></div>';
          p.__state = {};
          p.addEventListener('click', function once(e) {
            var id = e.target.getAttribute && e.target.getAttribute('data-hl-del');
            if (!id) { return; }
            var d = marksData();
            d.highlights = d.highlights.filter(function (x) { return x.id !== id; });
            saveMarksData(d);
            invalidList = invalidList.filter(function (x) { return x.id !== id; });
            updateWarn(invalidList);
            e.target.closest('li').remove();
          });
          p.hidden = false;
        });
      }

      window.YS_HL = {
        restore: restoreMarks,
        list: function () { return marksData().highlights; },
        add: function (mat, start, end, quote, note) {
          var root = materials().filter(function (m) { return parseInt(m.getAttribute('data-mat'), 10) === mat; })[0];
          if (!root) { return null; }
          return createHighlight({ root: root, mat: mat, start: start, end: end, quote: quote }, note || '');
        },
        remove: function (id) {
          var d = marksData();
          d.highlights = d.highlights.filter(function (x) { return x.id !== id; });
          saveMarksData(d); restoreMarks();
        },
        invalid: function () { return invalidList.slice(); }
      };

      restoreMarks();
    }

    /* --- 材料：字号 / 目录 / 高亮 --- */
    function initMaterials() {
      var sizes = ['16px', '17px', '18px', '19px'];
      var level = typeof prefs.matSize === 'number' ? prefs.matSize : 1;
      function apply() {
        var box = $('.ex-materials-body');
        if (!box) { return; }
        box.style.fontSize = sizes[level];
        var btn = $('[data-act="font"]');
        if (btn) { btn.setAttribute('aria-pressed', level > 1 ? 'true' : 'false'); }
      }
      apply();
      var fontBtn = $('[data-act="font"]');
      if (fontBtn) {
        fontBtn.addEventListener('click', function () {
          level = (level + 1) % sizes.length;
          prefs.matSize = level; savePrefs(); apply();
        });
      }
      $$('.mat-jump').forEach(function (link) {
        link.addEventListener('click', function (e) {
          e.preventDefault();
          var id = link.getAttribute('href');
          var target = id ? $(id) : null;
          if (target) { target.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
          $$('.mat-jump').forEach(function (a) { a.classList.toggle('active', a === link); });
        });
      });
    }

    /* --- 全屏考场与专注模式 ---
       两种状态分开：浏览器全屏（Fullscreen API）与专注模式（只隐藏导航）。
       按钮文案与 aria-pressed 始终反映真实状态。 --- */
    function initFullscreen() {
      var btn = $('[data-act="full"]');
      if (!btn) { return; }
      var immersive = false;   // 是否由本按钮进入过沉浸状态

      function isFullscreen() {
        return !!(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
      }
      function focused() { return document.documentElement.getAttribute('data-focus') === 'on'; }
      function setFocus(on) { document.documentElement.setAttribute('data-focus', on ? 'on' : 'off'); }

      function sync() {
        var fs = isFullscreen();
        var on = fs || focused();
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.textContent = fs ? '退出全屏' : (focused() ? '退出专注' : '全屏');
        btn.setAttribute('title', fs ? '退出浏览器全屏（Esc）' : '进入浏览器全屏；若被浏览器拒绝则切换为专注模式');
      }

      function enterFocus() {
        setFocus(true);
        sync();
      }

      function enter() {
        var el = document.documentElement;
        var req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
        var p;
        try { p = req ? req.call(el) : null; }
        catch (e) { p = null; }
        if (!req) {
          enterFocus();
          openDialog('浏览器未提供全屏接口', '<p>当前浏览器不支持网页全屏，已切换为「专注模式」：隐藏导航与页脚，只保留材料、题目、作答与计时。</p>',
            [{ label: '知道了', primary: true }]);
          return;
        }
        if (p && typeof p.then === 'function') {
          p.then(function () { immersive = true; enterFocus(); })
            ['catch'](function () {
              enterFocus();
              openDialog('浏览器未允许全屏', '<p>浏览器或当前环境拒绝了全屏请求，已切换为「专注模式」：隐藏导航与页脚，只保留考试必需元素。</p>' +
                '<p class="dlg-note">按 Esc 或在浏览器中退出全屏后，这里会自动恢复。</p>', [{ label: '知道了', primary: true }]);
            });
        } else {
          setTimeout(function () { if (isFullscreen()) { immersive = true; enterFocus(); } else { enterFocus(); } }, 100);
        }
      }

      function exit() {
        if (isFullscreen()) {
          var ex = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
          try { if (ex) { ex.call(document); } } catch (e) {}
        }
        setFocus(false);
        immersive = false;
        sync();
      }

      btn.addEventListener('click', function () {
        if (isFullscreen() || focused()) { exit(); } else { enter(); }
      });

      function onFullscreenChange() {
        if (isFullscreen()) { immersive = true; enterFocus(); }
        else if (immersive) { immersive = false; setFocus(false); }
        sync();
      }
      document.addEventListener('fullscreenchange', onFullscreenChange);
      document.addEventListener('webkitfullscreenchange', onFullscreenChange);
      document.addEventListener('msfullscreenchange', onFullscreenChange);
      sync();
    }

    /* --- 事件绑定 --- */
    if (hasExam) {
      questions.forEach(function (q) {
        if (!q.input) { return; }
        var entry = answers[q.no] || { text: '', updated: null, flagged: false };
        q.input.value = entry.text || '';
        renderCount(q);
        q.input.addEventListener('input', function () {
          var e = answers[q.no] || { text: '', updated: null, flagged: false };
          e.text = q.input.value;
          answers[q.no] = e;
          dirty = true;
          renderCount(q);
          renderProgress();
          markDirty(e);
        });
        q.input.addEventListener('blur', function () { persistExact(); });
        if (q.flagBtn) {
          q.flagBtn.addEventListener('click', function () {
            var e = answers[q.no] || { text: q.input.value, updated: Date.now(), flagged: false };
            e.text = q.input.value;
            e.flagged = !e.flagged;
            answers[q.no] = e;
            dirty = true;
            persistExact();
            updateFlags();
          });
        }
      });
      $$('.qchip').forEach(function (chip, i) {
        chip.addEventListener('click', function () { showQuestion(i); });
      });
      $$('[data-act]').forEach(function (btn) {
        var act = btn.getAttribute('data-act');
        if (act === 'prev') { btn.addEventListener('click', function () { showQuestion(current - 1); }); }
        if (act === 'next') { btn.addEventListener('click', function () { showQuestion(current + 1); }); }
        if (act === 'submit') { btn.addEventListener('click', function () { submit(false); }); }
        if (act === 'reset-split') { btn.addEventListener('click', function () { applySplit(52, true); }); }
      });
      var retry = $('[data-save]');
      if (retry) {
        retry.addEventListener('click', function () {
          if (retry.getAttribute('data-state') === 'error') { persistExact(true); setSave('saved', nowSavedLabel()); }
        });
      }
      document.addEventListener('keydown', function (e) {
        if (!(e.altKey && !e.ctrlKey && !e.metaKey)) { return; }
        if (e.key === 'ArrowLeft') { showQuestion(current - 1); e.preventDefault(); }
        if (e.key === 'ArrowRight') { showQuestion(current + 1); e.preventDefault(); }
      });
      window.addEventListener('beforeunload', function () { persistExact(); });
      document.addEventListener('visibilitychange', function () { if (document.hidden) { persistExact(); } });
      // 窄屏：材料 / 作答 分步切换
      $$('[data-mobile]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-mobile');
          var split = $('.ex-split');
          if (split) { split.setAttribute('data-mobile', target); }
          $$('[data-mobile]').forEach(function (b) {
            b.setAttribute('aria-pressed', b.getAttribute('data-mobile') === target ? 'true' : 'false');
          });
        });
      });
      window.addEventListener('resize', fitExam);
      initSplit();
      initMaterials();
      initFullscreen();
      initSelfCheck();
      initHighlights();
      showQuestion(0, { silent: true });
      updateFlags();
      var st = ensureState();
      var phase = applyPersistedState(st);
      if (phase === 'running') {
        setSave(Store.persistent ? 'saved' : 'warn',
          Store.persistent ? '答案自动保存在本机' : '浏览器禁止本地存储，答案只在本页有效');
      }
      startTimer();
    } else if (reviewView) {
      initSelfCheck();
    }

    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () { setView(tab.getAttribute('data-goto')); });
    });
    $$('[data-goto]').forEach(function (link) {
      if (link.classList.contains('viewtab')) { return; }
      link.addEventListener('click', function (e) {
        var name = link.getAttribute('data-goto');
        if (!name) { return; }
        e.preventDefault();
        setView(name);
        if (location.hash) { history.replaceState(null, '', location.pathname + location.search); }
      });
    });

    function routeFromHash() {
      var hash = location.hash.replace(/^#/, '');
      var m = /^exam-(\d+)$/.exec(hash);
      if (m && hasExam) {
        setView('exam', { noScroll: false });
        showQuestion(parseInt(m[1], 10) - 1);
        return true;
      }
      if (hash === 'review' && reviewView) { setView('review'); return true; }
      if (hash === 'analysis') { setView('analysis'); return true; }
      if (hash === 'news') { setView('news'); return true; }
      if (hash === 'exam' && hasExam) { setView('exam'); return true; }
      return false;
    }

    // 目录点击：01/02 属速览，03 起属解析，自动切到对应视图。
    $$('.reader-nav a[href^="#section-"]').forEach(function (link) {
      link.addEventListener('click', function () {
        var code = (link.getAttribute('href') || '').replace('#section-', '');
        setView(code === '01' || code === '02' ? 'news' : 'analysis', { noScroll: true });
        var target = document.getElementById('section-' + code);
        if (target) {
          target.hidden = false;
          target.classList.remove('closed');
          var head = $('.part-head', target), body = $('.part-body', target);
          if (head) { head.setAttribute('aria-expanded', 'true'); }
          if (body) { body.hidden = false; }
          setTimeout(function () { target.scrollIntoView({ block: 'start' }); }, 30);
        }
      });
    });
    var initial = document.body.getAttribute('data-view-default') || (hasExam ? 'exam' : 'analysis');
    document.documentElement.classList.add('has-app');
    if (hasExam) { setView(initial, { noScroll: true }); } else { setView(initial === 'exam' ? 'analysis' : initial, { noScroll: true }); }
    routeFromHash();
    window.addEventListener('hashchange', function () { if (!routeFromHash()) { /* 其它锚点交给浏览器 */ } });
  }

  /* ---------------- 训练页 ---------------- */
  function initDrillPage() {
    var list = $('#drillList');
    if (!list) { return; }
    var cards = $$('.qcard', list);
    var pager = $('#drillPager');
    var PAGE_SIZE = 24;
    var records = Store.get('ys.records.v1', []);
    var done = {};
    (Array.isArray(records) ? records : []).forEach(function (r) { done[r.slug] = r; });

    var types = ['all'], years = ['all'];
    cards.forEach(function (c) {
      var t = c.getAttribute('data-type'), y = c.getAttribute('data-year');
      if (t && types.indexOf(t) < 0) { types.push(t); }
      if (y && years.indexOf(y) < 0) { years.push(y); }
    });

    var state = { type: 'all', year: 'all', q: '', page: 1 };

    function readUrl() {
      var params = null;
      try { params = new URLSearchParams(location.search); } catch (e) { params = null; }
      var t = params ? (params.get('type') || 'all') : 'all';
      var y = params ? (params.get('year') || 'all') : 'all';
      var kw = params ? (params.get('q') || '') : '';
      var pg = params ? parseInt(params.get('page'), 10) : 1;
      if (types.indexOf(t) < 0) { t = 'all'; }
      if (years.indexOf(y) < 0) { y = 'all'; }
      kw = kw.replace(/[<>]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
      if (!isFinite(pg) || pg < 1) { pg = 1; }
      return { type: t, year: y, q: kw, page: Math.floor(pg) };
    }

    function syncControls() {
      $$('.chip[data-filter]').forEach(function (c) {
        c.classList.toggle('active', c.getAttribute('data-filter') === state.type);
      });
      $$('.type-card[data-type-filter]').forEach(function (c) {
        c.setAttribute('aria-pressed', c.getAttribute('data-type-filter') === state.type ? 'true' : 'false');
      });
      var sel = $('#yearSel');
      if (sel) { sel.value = state.year; }
      var box = $('#drillSearch');
      if (box && box.value !== state.q) { box.value = state.q; }
    }

    function writeUrl(mode) {
      var params = new URLSearchParams();
      if (state.type !== 'all') { params.set('type', state.type); }
      if (state.year !== 'all') { params.set('year', state.year); }
      if (state.q) { params.set('q', state.q); }
      if (state.page > 1) { params.set('page', String(state.page)); }
      var qs = params.toString();
      var url = location.pathname + (qs ? '?' + qs : '') + location.hash;
      try { history[mode === 'push' ? 'pushState' : 'replaceState']({ drill: true }, '', url); } catch (e) {}
    }

    function filtered() {
      return cards.filter(function (card) {
        var okType = state.type === 'all' || card.getAttribute('data-type') === state.type;
        var okYear = state.year === 'all' || card.getAttribute('data-year') === state.year;
        var text = (card.getAttribute('data-text') || '').toLowerCase();
        return okType && okYear && (!state.q || text.indexOf(state.q) >= 0);
      });
    }

    function maxPage(n) { return Math.max(1, Math.ceil(n / PAGE_SIZE)); }

    function renderPager(pages) {
      if (!pager) { return; }
      if (pages <= 1) { pager.hidden = true; pager.innerHTML = ''; return; }
      pager.hidden = false;
      var html = ['<span class="pager-info">第 ' + state.page + ' / ' + pages + ' 页</span>'];
      function button(page, label, disabled, active) {
        return '<button type="button" class="pager-btn' + (active ? ' active' : '') + '" data-page="' + page + '"' +
          (disabled ? ' disabled' : '') + (active ? ' aria-current="page"' : '') + '>' + label + '</button>';
      }
      html.push(button(state.page - 1, '上一页', state.page <= 1, false));
      var shown = [], p;
      for (p = 1; p <= pages; p++) {
        if (p === 1 || p === pages || Math.abs(p - state.page) <= 2) { shown.push(p); }
      }
      var prev = 0;
      shown.forEach(function (n) {
        if (prev && n - prev > 1) { html.push('<span class="pager-gap" aria-hidden="true">…</span>'); }
        html.push(button(n, String(n), false, n === state.page));
        prev = n;
      });
      html.push(button(state.page + 1, '下一页', state.page >= pages, false));
      pager.innerHTML = html.join('');
      $$('.pager-btn[data-page]', pager).forEach(function (b) {
        b.addEventListener('click', function () {
          if (b.disabled) { return; }
          var target = parseInt(b.getAttribute('data-page'), 10);
          if (!isFinite(target)) { return; }
          state.page = target;
          apply();
          writeUrl('push');
          var sec = $('.drill-list-sec');
          if (sec) { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        });
      });
    }

    function apply() {
      var list2 = filtered();
      var pages = maxPage(list2.length);
      if (state.page > pages) { state.page = pages; }
      if (state.page < 1) { state.page = 1; }
      var start = (state.page - 1) * PAGE_SIZE;
      var end = Math.min(start + PAGE_SIZE, list2.length);
      cards.forEach(function (c) { c.hidden = true; });
      for (var i = start; i < end; i++) { list2[i].hidden = false; }
      var count = $('#drillCount');
      if (count) {
        count.textContent = list2.length
          ? ('共 ' + list2.length + ' 题 · 当前第 ' + (start + 1) + '–' + end + ' 题')
          : '共 0 题';
      }
      var empty = $('#drillEmpty');
      if (empty) { empty.hidden = list2.length > 0; }
      renderPager(pages);
    }

    function resetPage() { state.page = 1; }

    $$('.chip[data-filter]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.type = types.indexOf(chip.getAttribute('data-filter')) < 0 ? 'all' : chip.getAttribute('data-filter');
        resetPage();
        syncControls(); apply(); writeUrl('push');
      });
    });
    $$('.type-card[data-type-filter]').forEach(function (card) {
      card.addEventListener('click', function () {
        var t = card.getAttribute('data-type-filter');
        state.type = types.indexOf(t) < 0 ? 'all' : t;
        resetPage();
        syncControls(); apply(); writeUrl('push');
        var target = $('.drill-list-sec');
        if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      });
    });
    var yearSel = $('#yearSel');
    if (yearSel) {
      yearSel.addEventListener('change', function () {
        state.year = years.indexOf(yearSel.value) < 0 ? 'all' : yearSel.value;
        resetPage();
        apply(); writeUrl('push');
      });
    }
    var box = $('#drillSearch');
    if (box) {
      var t = null;
      box.addEventListener('input', function () {
        if (t) { clearTimeout(t); }
        t = setTimeout(function () {
          state.q = box.value.trim().slice(0, 60).toLowerCase();
          resetPage();
          apply(); writeUrl('replace');
        }, 140);
      });
      box.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          state.q = box.value.trim().slice(0, 60).toLowerCase();
          resetPage(); apply(); writeUrl('push');
        }
      });
    }
    window.addEventListener('popstate', function () {
      state = readUrl();
      syncControls();
      apply();
    });

    $$('[data-type-mine]').forEach(function (el) {
      var type = el.getAttribute('data-type-mine');
      var n = 0, last = 0;
      cards.forEach(function (card) {
        if (card.getAttribute('data-type') !== type) { return; }
        var rec = done[card.getAttribute('data-slug')];
        if (rec) { n++; last = Math.max(last, rec.submittedAt || 0); }
      });
      el.textContent = n ? ('本机已练 ' + n + ' 题 · 最近 ' + fmtDate(last)) : '本机暂无练习记录';
    });

    state = readUrl();
    syncControls();
    apply();
    if (state.page > 1) { writeUrl('replace'); }   // 越界页码收敛回合法值

    window.YS_DRILL = {
      pageSize: PAGE_SIZE,
      state: function () { return { type: state.type, year: state.year, q: state.q, page: state.page, url: location.search }; },
      set: function (type, year, q, page, push) {
        state.type = type; state.year = year; state.q = q; state.page = page || 1;
        syncControls(); apply(); writeUrl(push ? 'push' : 'replace');
      }
    };
  }

  /* ---------------- 往期题库页 ---------------- */
  function initLibraryPage() {
    var container = $('#histContainer');
    if (!container) { return; }
    var groups = $$('.month-group', container);
    var box = $('#histSearch');
    var empty = $('#histEmpty');
    var countEl = $('#histCount');

    function setOpen(g, open) {
      g.classList.toggle('closed', !open);
      var head = $('.month-head', g);
      if (head) { head.setAttribute('aria-expanded', open ? 'true' : 'false'); }
      var body = $('.month-body', g);
      if (body) { body.hidden = !open; }
    }

    $$('.month-head', container).forEach(function (head) {
      head.removeAttribute('onclick');   // 老模板的内联处理器不再使用
      head.addEventListener('click', function () {
        setOpen(head.parentNode, head.getAttribute('aria-expanded') !== 'true');
      });
    });

    function totalCards() {
      return cards().length;
    }
    function cards() {
      return $$('.card', container);
    }

    function apply() {
      var q = box ? box.value.trim().toLowerCase() : '';
      var matched = 0, any = false;
      groups.forEach(function (g) {
        var list = $$('.card', g), shown = 0;
        list.forEach(function (c) {
          var hit = !q || (c.getAttribute('data-theme') || '').toLowerCase().indexOf(q) >= 0;
          c.hidden = !hit;
          if (hit) { shown++; }
        });
        var match = !q || shown > 0;
        g.hidden = !match;
        if (q && match) { setOpen(g, true); }
        if (match) { matched += shown; }
        if (shown) { any = true; }
      });
      if (empty) { empty.hidden = !q || any; }
      if (countEl) {
        countEl.textContent = q ? ('匹配 ' + matched + ' 套') : ('共 ' + totalCards() + ' 套，按月份归档');
      }
    }

    if (box) {
      var timer = null;
      box.addEventListener('input', function () {
        if (timer) { clearTimeout(timer); }
        timer = setTimeout(apply, 120);
      });
    }
    var expand = $('#histExpand'), collapse = $('#histCollapse');
    if (expand) {
      expand.addEventListener('click', function () {
        groups.forEach(function (g) { if (!g.hidden) { setOpen(g, true); } });
      });
    }
    if (collapse) {
      collapse.addEventListener('click', function () {
        groups.forEach(function (g) { setOpen(g, false); });
      });
    }

    function openHash() {
      var m = /^#month-(\d{4}-\d{2})$/.exec(location.hash);
      if (!m) { return; }
      for (var i = 0; i < groups.length; i++) {
        if (groups[i].getAttribute('data-month') === m[1]) {
          setOpen(groups[i], true);
          groups[i].scrollIntoView({ block: 'start' });
          return;
        }
      }
    }
    openHash();
    window.addEventListener('hashchange', openHash);
    apply();
  }

  /* ---------------- 首页 ---------------- */
  function initHomePage() {
    var lib = window.YS_LIBRARY || null;
    var host = $('#continueSlot');
    if (host && lib) {
      var records = Store.get('ys.records.v1', []);
      var done = {};
      (Array.isArray(records) ? records : []).forEach(function (r) { done[r.slug] = r; });
      var best = null;
      lib.papers.forEach(function (p) {
        if (!p.examinable) { return; }
        var st = Store.get(KEY.exam(p.slug), null);
        if (!st || st.status === 'submitted' || st.status === 'expired') { return; }
        var ans = Store.get(KEY.ans(p.slug), {});
        var has = Object.keys(ans).some(function (k) { return (ans[k].text || '').trim().length > 0; });
        if (!has) { return; }
        if (!best || (st.startedAt || 0) > (best.st.startedAt || 0)) { best = { p: p, st: st, ans: ans }; }
      });
      if (best) {
        var left = Math.max(0, Math.round(((best.st.endAt || best.st.deadline) - Date.now()) / 1000));
        var words = Object.keys(best.ans).reduce(function (s, k) { return s + countChars(best.ans[k].text || ''); }, 0);
        host.innerHTML = '<a class="resume-card" href="' + best.p.slug + '.html#exam">' +
          '<span class="rc-label">继续上次练习</span>' +
          '<span class="rc-title">' + (best.p.theme || best.p.date) + '</span>' +
          '<span class="rc-meta">' + best.p.date + ' · 已写 ' + words + ' 字 · 剩余 ' + fmtClock(left) + '</span>' +
          '<span class="rc-go">继续作答 →</span></a>';
      } else {
        host.innerHTML = '<div class="resume-card is-empty"><span class="rc-label">继续上次练习</span>' +
          '<span class="rc-title">暂无未完成的练习</span>' +
          '<span class="rc-meta">在本机开始一套模拟卷后，这里会出现进度。</span></div>';
      }
    }
    var recent = $('#recentSlot');
    if (recent) {
      var list = Store.get('ys.records.v1', []);
      list = Array.isArray(list) ? list.slice().sort(function (a, b) { return (b.submittedAt || 0) - (a.submittedAt || 0); }).slice(0, 5) : [];
      if (!list.length) {
        recent.innerHTML = '<p class="hint">还没有交卷记录。完成一套模拟卷后，这里会列出你的真实用时与字数。</p>';
      } else {
        recent.innerHTML = list.map(function (r) {
          return '<a class="recent-row" href="' + r.slug + '.html#review"><span>' + (r.date || r.slug) + '</span>' +
            '<span class="rr-theme">' + (r.theme || '—') + '</span>' +
            '<span class="rr-meta">' + fmtDuration(recordSeconds(r)) + ' · ' + (r.totalWords || 0) + ' 字</span></a>';
        }).join('');
      }
    }
    if (!Store.persistent) {
      var warn = $('#storeWarn');
      if (warn) { warn.hidden = false; }
    }
  }


  /* ================= 通用：版本 / 时长 / 下载 / 对话框 ================= */
  var APP_VERSION = '2.1.0';
  var BACKUP_FORMAT = 'ys-backup';
  var BACKUP_FORMAT_VERSION = 1;
  var SNAPSHOT_FORMAT = 'ys-snapshot';
  var APP_PREFIX = 'ys.';

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtStamp(d) {
    d = d || new Date();
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  /* 人类可读时长：35 秒 / 1 分 25 秒 / 35 分钟 / 2 小时 15 分钟 */
  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (sec < 60) { return sec + ' 秒'; }
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) { return s ? (m + ' 分 ' + s + ' 秒') : (m + ' 分钟'); }
    var h = Math.floor(m / 60), mm = m % 60;
    return mm ? (h + ' 小时 ' + mm + ' 分钟') : (h + ' 小时');
  }

  /* 历史记录的真实用时：优先精确秒；旧数据只有 minutes 或起止时间 */
  function recordSeconds(r) {
    if (!r) { return 0; }
    if (typeof r.elapsedSec === 'number' && isFinite(r.elapsedSec)) { return Math.max(0, Math.round(r.elapsedSec)); }
    if (typeof r.minutes === 'number' && isFinite(r.minutes)) { return Math.max(0, Math.round(r.minutes * 60)); }
    if (r.submittedAt && r.startedAt) { return Math.max(0, Math.round((r.submittedAt - r.startedAt) / 1000)); }
    return 0;
  }

  function openDialog(title, html, actions, onOpen) {
    var back = document.createElement('div');
    back.className = 'dlg-backdrop';
    var btns = (actions || []).map(function (a, i) {
      return '<button type="button" class="dlg-btn' + (a.primary ? ' dlg-primary' : '') + '" data-i="' + i + '">' + a.label + '</button>';
    }).join('');
    var wide = onOpen && onOpen.wide ? ' dlg-wide' : '';
    back.innerHTML = '<div class="dlg' + wide + '" role="dialog" aria-modal="true" aria-label="' + title + '">' +
      '<h2 class="dlg-title">' + title + '</h2><div class="dlg-body">' + html + '</div><div class="dlg-acts">' + btns + '</div></div>';
    document.body.appendChild(back);
    var box = $('.dlg', back);
    function close() {
      back.remove();
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') { close(); } }
    back.addEventListener('click', function (e) {
      if (e.target === back) { close(); return; }
      var b = e.target.closest('.dlg-btn');
      if (!b) { return; }
      var action = (actions || [])[+b.getAttribute('data-i')];
      close();
      if (action && action.action) { action.action(); }
    });
    document.addEventListener('keydown', onKey);
    if (typeof onOpen === 'function') { try { onOpen(box, back); } catch (e) {} }
    setTimeout(function () { var f = $('.dlg-primary', back) || $('.dlg-btn', back); if (f) { f.focus(); } }, 30);
    return { close: close, box: box, back: back };
  }

  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      return true;
    } catch (e) { return false; }
  }

  function appKeys() {
    var out = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(APP_PREFIX) === 0 && k !== 'ys.probe') { out.push(k); }
      }
    } catch (e) { /* 存储不可用时返回空 */ }
    return out.sort();
  }

  function readRaw(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  /* ================= 学习数据备份 / 恢复 ================= */
  var Backup = (function () {
    function kindOf(key) {
      var m = /^ys\.(ans|exam|marks)\.v1\.(.+)$/.exec(key);
      if (m) { return { kind: m[1] === 'ans' ? 'answers' : m[1] === 'exam' ? 'exams' : 'marks', slug: m[2] }; }
      if (key === 'ys.records.v1') { return { kind: 'records' }; }
      if (key === 'ys.prefs.v1') { return { kind: 'prefs' }; }
      return { kind: 'extras', slug: key };
    }

    function collect() {
      var data = { answers: {}, exams: {}, marks: {}, records: [], prefs: {}, extras: {} };
      appKeys().forEach(function (key) {
        var value;
        try { value = JSON.parse(readRaw(key)); } catch (e) { return; }
        var meta = kindOf(key);
        if (meta.kind === 'records') { data.records = Array.isArray(value) ? value : []; return; }
        if (meta.kind === 'prefs') { data.prefs = isPlainObject(value) ? value : {}; return; }
        if (meta.kind === 'extras') { data.extras[key] = value; return; }
        if (value === null || value === undefined) { return; }
        data[meta.kind][meta.slug] = value;
      });
      return {
        data: data,
        counts: {
          answers: Object.keys(data.answers).length,
          exams: Object.keys(data.exams).length,
          records: data.records.length,
          prefs: Object.keys(data.prefs).length,
          marks: Object.keys(data.marks).length,
          extras: Object.keys(data.extras).length
        }
      };
    }

    function buildPayload() {
      var got = collect();
      var now = new Date();
      return {
        app: 'shenlun-workbench',
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        appVersion: APP_VERSION,
        exportedAt: now.toISOString(),
        exportedAtLocal: fmtDate(now.getTime()),
        origin: location.origin,
        counts: got.counts,
        data: got.data
      };
    }

    function snapshotObject() {
      var keys = {};
      appKeys().forEach(function (k) { keys[k] = readRaw(k); });
      return { format: SNAPSHOT_FORMAT, appVersion: APP_VERSION, createdAt: new Date().toISOString(), keys: keys };
    }

    /* 校验并归一化导入文件；返回 {ok, error, payload, warnings} */
    function parse(text) {
      var obj;
      try { obj = JSON.parse(text); }
      catch (e) { return { ok: false, error: '文件不是合法的 JSON：' + (e && e.message ? e.message : '解析失败') }; }
      if (!isPlainObject(obj)) { return { ok: false, error: '备份内容必须是一个 JSON 对象' }; }
      if (obj.format !== BACKUP_FORMAT) {
        return { ok: false, error: '不是本应用的备份文件（format 应为 ' + BACKUP_FORMAT + '）' };
      }
      var fv = Number(obj.formatVersion);
      if (!isFinite(fv) || fv < 1) { return { ok: false, error: '备份缺少有效的 formatVersion，无法判断兼容性' }; }
      if (fv > BACKUP_FORMAT_VERSION) {
        return { ok: false, error: '备份格式版本 ' + fv + ' 高于当前程序支持的 ' + BACKUP_FORMAT_VERSION + '，请先更新程序' };
      }
      if (!isPlainObject(obj.data)) { return { ok: false, error: '备份缺少 data 字段或 data 不是对象' }; }

      var warnings = [], src = obj.data;
      function pickObject(name) {
        var v = src[name];
        if (v === undefined) { return {}; }
        if (!isPlainObject(v)) { warnings.push(name + ' 不是对象，已忽略'); return {}; }
        return v;
      }
      function validSlugMap(name) {
        var v = pickObject(name), out = {};
        Object.keys(v).forEach(function (slug) {
          if (isPlainObject(v[slug])) { out[slug] = v[slug]; }
          else { warnings.push(name + '.' + slug + ' 结构异常，已跳过'); }
        });
        return out;
      }
      var records = Array.isArray(src.records) ? src.records.filter(function (r) { return isPlainObject(r); }) : [];
      if (src.records !== undefined && !Array.isArray(src.records)) { warnings.push('records 不是数组，已忽略'); }
      var extras = {};
      if (isPlainObject(src.extras)) {
        Object.keys(src.extras).forEach(function (k) {
          if (k.indexOf(APP_PREFIX) === 0) { extras[k] = src.extras[k]; }
          else { warnings.push('忽略非本应用数据键：' + k); }
        });
      }
      Object.keys(src).forEach(function (k) {
        if (['answers', 'exams', 'marks', 'records', 'prefs', 'extras'].indexOf(k) < 0) {
          warnings.push('未知数据类别：' + k + '（已忽略）');
        }
      });
      var payload = {
        app: obj.app || 'unknown',
        formatVersion: fv,
        appVersion: obj.appVersion || '未知',
        exportedAt: obj.exportedAt || null,
        exportedAtLocal: obj.exportedAtLocal || (obj.exportedAt ? fmtDate(Date.parse(obj.exportedAt) || Date.now()) : '未标注'),
        origin: obj.origin || '',
        data: {
          answers: validSlugMap('answers'),
          exams: validSlugMap('exams'),
          marks: validSlugMap('marks'),
          records: records,
          prefs: pickObject('prefs'),
          extras: extras
        }
      };
      return { ok: true, payload: payload, warnings: warnings };
    }

    function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

    function answersTime(obj) {
      if (!isPlainObject(obj)) { return null; }
      var best = null;
      Object.keys(obj).forEach(function (k) {
        var t = obj[k] && obj[k].updated;
        if (typeof t === 'number' && (best === null || t > best)) { best = t; }
      });
      return best;
    }

    function marksTime(m) {
      if (!isPlainObject(m)) { return null; }
      if (typeof m.updatedAt === 'number') { return m.updatedAt; }
      return null;   /* 旧版自查表没有时间字段 → 视为不可比较 */
    }

    /* 计算导入计划：writes / removes / conflicts */
    function plan(payload, options) {
      var mode = (options && options.mode) || 'merge';
      var policy = (options && options.policy) || 'keep';
      var current = collect().data;
      var writes = [], removes = [], conflicts = [], same_count = 0;
      var data = payload.data;

      function handle(kind, slug, curVal, impVal, timeCur, timeImp, key) {
        if (curVal === undefined) { writes.push({ key: key, value: impVal }); return; }
        if (same(curVal, impVal)) { same_count++; return; }
        if (mode === 'replace') { writes.push({ key: key, value: impVal }); return; }
        conflicts.push({
          kind: kind, slug: slug, key: key,
          currentAt: timeCur, importedAt: timeImp,
          hasTime: timeCur !== null || timeImp !== null
        });
        if (policy === 'import') { writes.push({ key: key, value: impVal }); }
      }

      ['answers', 'exams', 'marks'].forEach(function (kind) {
        var keyName = kind === 'answers' ? 'ans' : kind === 'exams' ? 'exam' : 'marks';
        var map = data[kind] || {};
        Object.keys(map).forEach(function (slug) {
          var key = 'ys.' + keyName + '.v1.' + slug;
          var cur = current[kind][slug];
          var tc = kind === 'answers' ? answersTime(cur)
            : kind === 'exams' ? ((cur && (cur.submittedAt || cur.endAt || cur.startedAt)) || null)
              : marksTime(cur);
          var ti = kind === 'answers' ? answersTime(map[slug])
            : kind === 'exams' ? ((map[slug].submittedAt || map[slug].endAt || map[slug].startedAt) || null)
              : marksTime(map[slug]);
          handle(kind, slug, cur, map[slug], tc, ti, key);
        });
      });

      /* 记录：按 slug 合并 */
      var curRecords = Array.isArray(current.records) ? current.records : [];
      var bySlug = {};
      curRecords.forEach(function (r) { if (r && r.slug) { bySlug[r.slug] = r; } });
      var merged = curRecords.slice();
      (data.records || []).forEach(function (r) {
        if (!r || !r.slug) { return; }
        var cur = bySlug[r.slug];
        if (!cur) { merged.push(r); same_count++; return; }
        if (same(cur, r)) { same_count++; return; }
        if (mode === 'replace' || policy === 'import') {
          for (var i = 0; i < merged.length; i++) { if (merged[i] && merged[i].slug === r.slug) { merged[i] = r; break; } }
          if (mode === 'merge') { conflicts.push({ kind: 'records', slug: r.slug, key: 'ys.records.v1', currentAt: cur.submittedAt || null, importedAt: r.submittedAt || null, hasTime: true }); }
        } else {
          conflicts.push({ kind: 'records', slug: r.slug, key: 'ys.records.v1', currentAt: cur.submittedAt || null, importedAt: r.submittedAt || null, hasTime: true });
        }
      });
      if (!same(curRecords, merged)) { writes.push({ key: 'ys.records.v1', value: merged }); }

      /* 偏好：按字段合并 */
      var prefsMerged = {};
      Object.keys(current.prefs || {}).forEach(function (k) { prefsMerged[k] = current.prefs[k]; });
      Object.keys(data.prefs || {}).forEach(function (k) {
        var cur = (current.prefs || {})[k], imp = data.prefs[k];
        if (cur === undefined) { prefsMerged[k] = imp; return; }
        if (same(cur, imp)) { same_count++; return; }
        if (mode === 'replace' || policy === 'import') { prefsMerged[k] = imp; }
        else { conflicts.push({ kind: 'prefs', slug: k, key: 'ys.prefs.v1', currentAt: null, importedAt: null, hasTime: false }); }
      });
      if (!same(current.prefs || {}, prefsMerged)) { writes.push({ key: 'ys.prefs.v1', value: prefsMerged }); }

      /* 其它 ys.* 键 */
      Object.keys(data.extras || {}).forEach(function (key) {
        var cur = current.extras[key], imp = data.extras[key];
        if (cur === undefined) { writes.push({ key: key, value: imp }); return; }
        if (same(cur, imp)) { same_count++; return; }
        if (mode === 'replace' || policy === 'import') { writes.push({ key: key, value: imp }); }
        else { conflicts.push({ kind: 'extras', slug: key, key: key, currentAt: null, importedAt: null, hasTime: false }); }
      });

      /* 完整恢复：移除备份里没有的本应用数据键 */
      if (mode === 'replace') {
        var keep = {};
        Object.keys(data.answers).forEach(function (s) { keep['ys.ans.v1.' + s] = 1; });
        Object.keys(data.exams).forEach(function (s) { keep['ys.exam.v1.' + s] = 1; });
        Object.keys(data.marks).forEach(function (s) { keep['ys.marks.v1.' + s] = 1; });
        if (data.records && data.records.length) { keep['ys.records.v1'] = 1; }
        if (Object.keys(data.prefs || {}).length) { keep['ys.prefs.v1'] = 1; }
        Object.keys(data.extras || {}).forEach(function (k) { keep[k] = 1; });
        appKeys().forEach(function (k) { if (!keep[k]) { removes.push(k); } });
      }

      var writeKeys = {};
      writes.forEach(function (w) { writeKeys[w.key] = 1; });
      removes = removes.filter(function (k) { return !writeKeys[k]; });

      return {
        mode: mode, policy: policy,
        writes: writes, removes: removes, conflicts: conflicts, unchanged: same_count
      };
    }

    function apply(planObj) {
      var snap = snapshotObject();
      var done = [];
      try {
        planObj.removes.forEach(function (k) { localStorage.removeItem(k); done.push(k); });
        planObj.writes.forEach(function (w) { localStorage.setItem(w.key, JSON.stringify(w.value)); done.push(w.key); });
        return { ok: true, written: planObj.writes.length, removed: planObj.removes.length, snapshot: snap };
      } catch (e) {
        done.forEach(function (k) {
          var old = snap.keys[k];
          try { if (old === null || old === undefined) { localStorage.removeItem(k); } else { localStorage.setItem(k, old); } } catch (e2) {}
        });
        return { ok: false, error: (e && e.message) || String(e), rolledBack: true, snapshot: snap };
      }
    }

    return {
      collect: collect, buildPayload: buildPayload, parse: parse, plan: plan,
      apply: apply, snapshot: snapshotObject
    };
  })();

  window.YS_BACKUP = {
    version: APP_VERSION, formatVersion: BACKUP_FORMAT_VERSION,
    collect: Backup.collect, build: Backup.buildPayload, parse: Backup.parse,
    plan: Backup.plan, apply: Backup.apply, snapshot: Backup.snapshot
  };
  window.YS_APP = { version: APP_VERSION, fmtDuration: fmtDuration, recordSeconds: recordSeconds };

  function boot() {
    var body = document.body;
    if (body.classList.contains('paper-page')) { initPaperPage(); }
    else if (body.classList.contains('drill-page')) { initDrillPage(); }
    else if (body.classList.contains('profile-page')) { initProfilePage(); }
    else if (body.classList.contains('home-page')) { initHomePage(); }
    else if (body.classList.contains('library-page')) { initLibraryPage(); }
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', boot); }
  else { boot(); }
})();
