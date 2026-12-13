/**
 * Gamiez God Mode — admin dashboard app wiring.
 * Gate first: NO database reads happen until Firebase Auth confirms the
 * signed-in user is the admin (UI mirror of the RTDB rules check; the
 * rules are the real enforcement).
 */
(function () {
  'use strict';
  var Core = window.GamiezAdminCore;
  var esc = Core.escapeHtml;

  var state = {
    user: null,
    db: null,
    roomsRaw: {},        // code -> { meta, players }
    roomListeners: {},   // code -> [{ref, cb}]
    users: {},           // uid -> { profile, stats, totals }
    leaderboard: {},     // scope -> { uid -> entry }
    audit: [],           // [{key, action, target, details, at}]
    started: false,
    pollTimer: null,
    cleanupPlan: null,
    boardDiff: null,
    inspectCode: null,
    detailUid: null
  };

  function $(id) { return document.getElementById(id); }
  function now() { return Date.now(); }

  /* ---------- toast + confirm modal ---------- */
  var toastTimer = null;
  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4500);
  }

  var modalResolve = null;
  function confirmDialog(title, bodyHtml, confirmLabel) {
    return new Promise(function (resolve) {
      modalResolve = resolve;
      $('modal-title').textContent = title;
      $('modal-body').innerHTML = bodyHtml;
      $('modal-confirm').textContent = confirmLabel || 'تأكيد';
      $('modal-backdrop').hidden = false;
      $('modal-confirm').focus();
    });
  }
  function closeModal(result) {
    $('modal-backdrop').hidden = true;
    if (modalResolve) { var r = modalResolve; modalResolve = null; r(result); }
  }

  /* ---------- audit ---------- */
  function writeAudit(action, target, details) {
    var entry = Core.auditEntry(action, target, details, now());
    return state.db.ref('adminLog').push(entry).catch(function (e) {
      toast('⚠ الإجراء اتنفذ لكن تسجيله في سجل الإجراءات فشل: ' + errText(e), true);
    });
  }

  function errText(e) {
    return (e && (e.code || e.message)) ? String(e.code || e.message) : String(e);
  }

  /* ---------- auth gate ---------- */
  function showGate(which) {
    $('gate-loading').hidden = which !== 'loading';
    $('gate-signed-out').hidden = which !== 'signed-out';
    $('gate-forbidden').hidden = which !== 'forbidden';
    $('app').hidden = which !== 'app';
  }

  function authErrorText(e) {
    var code = e && e.code || '';
    if (code === 'auth/unauthorized-domain') {
      return 'النطاق ده مش مضاف في الدومينات المسموحة في Firebase Console (Authentication ← Settings ← Authorized domains).';
    }
    if (code === 'auth/operation-not-allowed') {
      return 'تسجيل الدخول بجوجل مش مفعّل في Firebase Console.';
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return 'اتقفلت نافذة تسجيل الدخول قبل ما تكمل.';
    }
    return 'فشل تسجيل الدخول: ' + errText(e);
  }

  function signIn() {
    $('gate-error').textContent = '';
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    firebase.auth().signInWithPopup(provider).catch(function (e) {
      var code = e && e.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        return firebase.auth().signInWithRedirect(provider);
      }
      $('gate-error').textContent = authErrorText(e);
    });
  }

  function onAuthUser(user) {
    state.user = user;
    if (!user) { stopData(); showGate('signed-out'); return; }
    if (!Core.isAdminUser(user)) {
      stopData();
      $('forbidden-account').textContent = user.email || user.uid;
      showGate('forbidden');
      return;
    }
    $('admin-chip').textContent = user.email;
    showGate('app');
    if (!state.started) startData();
  }

  /* ---------- data layer ---------- */
  function touchUpdated() {
    var d = new Date();
    $('last-updated').textContent = 'آخر تحديث: ' +
      d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function startData() {
    state.started = true;
    state.db = firebase.database();

    state.db.ref('users').on('value', function (snap) {
      var raw = snap.val() || {};
      state.users = {};
      Object.keys(raw).forEach(function (uid) {
        var u = raw[uid] || {};
        state.users[uid] = { profile: u.profile || {}, stats: u.stats || {}, totals: u.totals || { played: 0, wins: 0 } };
      });
      touchUpdated(); renderAll();
    }, onDataError);

    state.db.ref('leaderboard').on('value', function (snap) {
      state.leaderboard = snap.val() || {};
      touchUpdated(); renderAll();
    }, onDataError);

    state.db.ref('adminLog').orderByKey().limitToLast(100).on('value', function (snap) {
      var raw = snap.val() || {};
      state.audit = Object.keys(raw).map(function (k) {
        var e = raw[k] || {};
        return { key: k, action: e.action || '', target: e.target || '',
          details: e.details || '', at: Number(e.at) || 0 };
      }).sort(function (a, b) { return b.at - a.at; });
      touchUpdated(); renderAudit();
    }, onDataError);

    refreshRoomCodes();
    state.pollTimer = setInterval(refreshRoomCodes, 15000);
  }

  function stopData() {
    if (!state.started) return;
    state.started = false;
    clearInterval(state.pollTimer);
    if (state.db) {
      ['users', 'leaderboard', 'adminLog'].forEach(function (p) {
        try { state.db.ref(p).off(); } catch (e) {}
      });
      Object.keys(state.roomListeners).forEach(detachRoom);
    }
    state.roomsRaw = {}; state.users = {}; state.leaderboard = []; state.audit = [];
  }

  function onDataError(e) {
    toast('⚠ خطأ في قراءة البيانات: ' + errText(e) +
      ' — اتأكد إن قواعد الأدمن منشورة.', true);
  }

  /**
   * Room list without downloading full room state: shallow REST fetch for
   * codes, then per-room meta+players listeners. Falls back to a value
   * listener on rooms/ if the REST call fails.
   */
  function refreshRoomCodes() {
    if (!state.user || !state.db) return;
    var cfg = window.GAMIEZ_FIREBASE_CONFIG || {};
    var base = String(cfg.databaseURL || '').replace(/\/$/, '');
    state.user.getIdToken().then(function (token) {
      return fetch(base + '/rooms.json?shallow=true&auth=' + encodeURIComponent(token));
    }).then(function (res) {
      if (!res.ok) throw new Error('shallow HTTP ' + res.status);
      return res.json();
    }).then(function (codesObj) {
      syncRoomListeners(Object.keys(codesObj || {}));
    }).catch(function () {
      // Fallback: full listener (small scale; still admin-only by rules).
      state.db.ref('rooms').once('value').then(function (snap) {
        var raw = snap.val() || {};
        var codes = Object.keys(raw);
        codes.forEach(function (code) {
          state.roomsRaw[code] = { meta: raw[code].meta || {}, players: raw[code].players || {} };
        });
        Object.keys(state.roomsRaw).forEach(function (code) {
          if (codes.indexOf(code) === -1) delete state.roomsRaw[code];
        });
        touchUpdated(); renderAll();
      }).catch(onDataError);
    });
  }

  function syncRoomListeners(codes) {
    codes.forEach(function (code) {
      if (!state.roomListeners[code]) attachRoom(code);
    });
    Object.keys(state.roomListeners).forEach(function (code) {
      if (codes.indexOf(code) === -1) {
        detachRoom(code);
        delete state.roomsRaw[code];
      }
    });
    touchUpdated(); renderAll();
  }

  function attachRoom(code) {
    state.roomsRaw[code] = state.roomsRaw[code] || { meta: {}, players: {} };
    var handles = [];
    ['meta', 'players'].forEach(function (part) {
      var ref = state.db.ref('rooms/' + code + '/' + part);
      var cb = function (snap) {
        if (!state.roomListeners[code]) return; // detached (room deleted) — ignore late callbacks
        if (!state.roomsRaw[code]) state.roomsRaw[code] = { meta: {}, players: {} };
        state.roomsRaw[code][part] = snap.val() || {};
        touchUpdated(); renderAll();
      };
      ref.on('value', cb, onDataError);
      handles.push({ ref: ref, cb: cb });
    });
    state.roomListeners[code] = handles;
  }

  function detachRoom(code) {
    (state.roomListeners[code] || []).forEach(function (h) {
      try { h.ref.off('value', h.cb); } catch (e) {}
    });
    delete state.roomListeners[code];
  }

  /* ---------- rendering ---------- */
  function rooms() { return Core.summarizeRooms(state.roomsRaw, now()); }

  function renderAll() {
    if (!state.started) return;
    renderOverview(); renderRooms(); renderUsers(); renderBoard();
  }

  function card(num, lbl) {
    return '<div class="card"><div class="num">' + esc(num) + '</div>' +
      '<div class="lbl">' + esc(lbl) + '</div></div>';
  }

  function renderOverview() {
    var o = Core.overviewStats(rooms(), state.users);
    $('overview-cards').innerHTML =
      card(o.roomCount, 'قعدة موجودة') +
      card(o.activeRoomCount, 'قعدة نشطة (فيها متصلين)') +
      card(o.onlinePlayers, 'لاعب متصل دلوقتي') +
      card(o.registeredUsers, 'مستخدم مسجل') +
      card(o.totalPlayed, 'مشاركة في مباريات منتهية') +
      card(o.totalWins, 'فوز مسجل');
    $('overview-per-game').innerHTML = Core.GAMES.map(function (g) {
      return card(o.roomsPerGame[g.id] || 0, g.name);
    }).join('');
    $('badge-rooms').textContent = o.roomCount;
    $('badge-users').textContent = o.registeredUsers;
  }

  function playerLine(p) {
    return '<div class="player-line"><span class="dot ' + (p.isConnected ? 'on' : 'off') +
      '"></span>' + esc(p.name) +
      (p.isHost ? ' <span class="host-tag">👑 مضيف</span>' : '') +
      ' <span class="muted">(' + esc(p.status || '—') + ')</span></div>';
  }

  function renderRooms() {
    var all = rooms();
    // Phase filter options from live data.
    var phaseSel = $('room-filter-phase');
    var curPhase = phaseSel.value;
    var phases = [];
    all.forEach(function (r) { if (r.phase && phases.indexOf(r.phase) === -1) phases.push(r.phase); });
    phaseSel.innerHTML = '<option value="">كل المراحل</option>' + phases.sort().map(function (p) {
      return '<option value="' + esc(p) + '"' + (p === curPhase ? ' selected' : '') + '>' + esc(p) + '</option>';
    }).join('');

    var list = Core.filterRooms(all, {
      query: $('room-search').value,
      gameType: $('room-filter-game').value,
      phase: phaseSel.value,
      onlyActive: $('room-filter-active').checked
    });
    $('rooms-empty').hidden = list.length > 0;
    $('rooms-body').innerHTML = list.map(function (r) {
      return '<tr>' +
        '<td class="code">' + esc(r.code) + '</td>' +
        '<td>' + esc(r.gameName) + '</td>' +
        '<td>' + esc(r.phase) + '</td>' +
        '<td>' + esc(r.round) + '</td>' +
        '<td>' + esc(r.hostName || '—') + '</td>' +
        '<td>' + r.players.map(playerLine).join('') +
          '<div class="muted">' + r.onlineCount + '/' + r.playerCount + ' متصل</div></td>' +
        '<td>' + Core.formatDuration(r.ageMs) + '</td>' +
        '<td>' + Core.formatDuration(r.idleMs) + '</td>' +
        '<td><div class="row-actions">' +
          '<button class="btn btn-small" data-act="inspect" data-code="' + esc(r.code) + '">🔍 فحص</button>' +
          '<button class="btn btn-small btn-danger" data-act="delete-room" data-code="' + esc(r.code) + '">🗑 حذف</button>' +
        '</div></td></tr>';
    }).join('');
  }

  function avatarHtml(name, photo) {
    if (photo) return '<img class="avatar" src="' + esc(photo) + '" alt="" referrerpolicy="no-referrer">';
    var initial = String(name || '؟').trim().charAt(0) || '؟';
    return '<span class="avatar-initials">' + esc(initial) + '</span>';
  }

  function renderUsers() {
    var q = $('user-search').value.trim().toLowerCase();
    var rows = Object.keys(state.users).map(function (uid) {
      var u = state.users[uid];
      return { uid: uid, name: (u.profile && u.profile.name) || 'لاعب',
        photo: (u.profile && u.profile.photo) || '',
        updatedAt: Number(u.profile && u.profile.updatedAt) || 0,
        played: Number(u.totals.played) || 0, wins: Number(u.totals.wins) || 0 };
    }).filter(function (r) {
      return !q || r.name.toLowerCase().indexOf(q) !== -1 || r.uid.toLowerCase().indexOf(q) !== -1;
    }).sort(function (a, b) { return b.wins - a.wins || b.played - a.played; });

    $('users-empty').hidden = rows.length > 0;
    $('users-body').innerHTML = rows.map(function (r) {
      var rate = r.played > 0 ? Math.round(100 * r.wins / r.played) + '٪' : '—';
      var upd = r.updatedAt ? new Date(r.updatedAt).toLocaleString('ar-EG') : '—';
      return '<tr><td>' + avatarHtml(r.name, r.photo) + esc(r.name) + '</td>' +
        '<td class="uid">' + esc(r.uid) + '</td>' +
        '<td>' + r.played + '</td><td>' + r.wins + '</td><td>' + rate + '</td>' +
        '<td class="muted">' + esc(upd) + '</td>' +
        '<td><div class="row-actions">' +
          '<button class="btn btn-small" data-act="user-detail" data-uid="' + esc(r.uid) + '">✏️ الإحصائيات</button>' +
        '</div></td></tr>';
    }).join('');
  }

  function renderBoard() {
    var scope = $('board-scope').value || 'overall';
    var ranked = Core.rankBoard(state.leaderboard[scope] || {});
    $('board-empty').hidden = ranked.length > 0;
    $('board-body').innerHTML = ranked.map(function (e) {
      var medal = e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : e.rank;
      var rate = e.played > 0 ? Math.round(100 * e.winRate) + '٪' : '—';
      return '<tr><td>' + medal + '</td>' +
        '<td>' + avatarHtml(e.name, e.photo) + esc(e.name) + '</td>' +
        '<td>' + e.wins + '</td><td>' + e.played + '</td><td>' + rate + '</td>' +
        '<td class="uid">' + esc(e.uid) + '</td>' +
        '<td><button class="btn btn-small btn-danger" data-act="board-remove" data-uid="' +
          esc(e.uid) + '">إزالة من اللوحة</button></td></tr>';
    }).join('');
  }

  function renderAudit() {
    $('audit-empty').hidden = state.audit.length > 0;
    $('audit-body').innerHTML = state.audit.map(function (e) {
      var when = e.at ? new Date(e.at).toLocaleString('ar-EG') : '—';
      return '<tr><td class="muted">' + esc(when) + '</td><td>' + esc(e.action) +
        '</td><td>' + esc(e.target) + '</td><td class="muted">' + esc(e.details) + '</td></tr>';
    }).join('');
  }

  /* ---------- JSON tree viewer ---------- */
  function jsonTree(value, depth) {
    depth = depth || 0;
    if (value === null || value === undefined) return '<span class="jv-null">null</span>';
    if (typeof value === 'string') {
      // hostState.snapshot is a JSON string — expand it for god view.
      if (depth < 6 && value.length > 2 && (value[0] === '{' || value[0] === '[')) {
        try { return jsonTree(JSON.parse(value), depth + 1); } catch (e) { /* plain string */ }
      }
      return '<span class="jv-str">"' + esc(value.slice(0, 300)) + (value.length > 300 ? '…' : '') + '"</span>';
    }
    if (typeof value === 'number') return '<span class="jv-num">' + value + '</span>';
    if (typeof value === 'boolean') return '<span class="jv-bool">' + value + '</span>';
    var keys = Object.keys(value);
    if (!keys.length) return '<span class="jv-null">{}</span>';
    var inner = keys.map(function (k) {
      return '<div><span class="jk">' + esc(k) + '</span>: ' + jsonTree(value[k], depth + 1) + '</div>';
    }).join('');
    if (depth === 0) return '<div class="json-tree">' + inner + '</div>';
    return '<details' + (depth < 2 ? ' open' : '') + '><summary>{' + keys.length + '}</summary>' + inner + '</details>';
  }

  /* ---------- actions ---------- */
  function applyUpdate(updates, auditAction, auditTarget, auditDetails, successMsg) {
    return state.db.ref().update(updates).then(function () {
      return writeAudit(auditAction, auditTarget, auditDetails);
    }).then(function () {
      toast(successMsg);
    }).catch(function (e) {
      toast('⚠ فشل التنفيذ: ' + errText(e), true);
      throw e;
    });
  }

  function inspectRoom(code) {
    state.inspectCode = code;
    $('room-inspect').hidden = false;
    $('inspect-title').textContent = 'فحص قعدة ' + code;
    $('inspect-body').innerHTML = '<p class="muted">جارٍ تحميل الحالة الكاملة…</p>';
    state.db.ref('rooms/' + code).once('value').then(function (snap) {
      var room = snap.val();
      if (!room) { $('inspect-body').innerHTML = '<p class="empty">القعدة مش موجودة (اتمسحت؟).</p>'; return; }
      var players = room.players || {};
      var kickRows = Object.keys(players).map(function (uid) {
        var p = players[uid] || {};
        return '<div class="player-line"><span class="dot ' + (p.isConnected ? 'on' : 'off') +
          '"></span>' + esc(p.name || 'لاعب') + ' <span class="uid">' + esc(uid) + '</span> ' +
          '<button class="btn btn-small btn-danger" data-act="kick" data-code="' + esc(code) +
          '" data-uid="' + esc(uid) + '" data-name="' + esc(p.name || 'لاعب') + '">طرد</button></div>';
      }).join('');
      $('inspect-body').innerHTML =
        '<h3>اللاعبون</h3>' + (kickRows || '<p class="muted">مفيش لاعبين.</p>') +
        '<h3>الحالة الكاملة</h3>' + jsonTree(room, 0) +
        '<details><summary>JSON خام</summary><pre class="raw">' +
        esc(JSON.stringify(room, null, 2).slice(0, 20000)) + '</pre></details>';
    }).catch(onDataError);
  }

  function deleteRoom(code) {
    var r = rooms().filter(function (x) { return x.code === code; })[0];
    var warn = r && r.onlineCount > 0
      ? '<p>⚠ فيه <strong>' + r.onlineCount + '</strong> لاعب متصل حالياً في القعدة دي — هيتقطع لعبهم فوراً.</p>' : '';
    confirmDialog('حذف قعدة ' + code + '؟',
      warn + '<p>هيتمسح كل بيانات القعدة <span class="code">' + esc(code) + '</span>' +
      (r ? ' (' + esc(r.gameName) + '، ' + r.playerCount + ' لاعب)' : '') +
      ' نهائياً. الإجراء ده مش بيتراجع.</p>', 'حذف نهائي').then(function (ok) {
      if (!ok) return;
      var updates = {}; updates['rooms/' + code] = null;
      applyUpdate(updates, 'delete-room', code,
        r ? r.gameName + ' players=' + r.playerCount + ' online=' + r.onlineCount : '',
        'اتمسحت قعدة ' + code).then(function () {
        if (state.inspectCode === code) $('room-inspect').hidden = true;
        refreshRoomCodes();
      }).catch(function () {});
    });
  }

  function kickPlayer(code, uid, name) {
    confirmDialog('طرد ' + name + '؟',
      '<p>هيتشال سجل اللاعب <strong>' + esc(name) + '</strong> من قعدة <span class="code">' +
      esc(code) + '</span>. ملحوظة: الطرد مش حظر — اللاعب يقدر يدخل تاني بنفس الكود لو لسه معاه، ' +
      'ولو كان المضيف فالمضيف هيتنقل تلقائياً للاعب تاني.</p>', 'طرد').then(function (ok) {
      if (!ok) return;
      var updates = {}; updates['rooms/' + code + '/players/' + uid] = null;
      applyUpdate(updates, 'kick-player', code + '/' + uid, name,
        'اتطرد ' + name + ' من قعدة ' + code).then(function () {
        if (state.inspectCode === code) inspectRoom(code);
      }).catch(function () {});
    });
  }

  function userDetail(uid) {
    state.detailUid = uid;
    var u = state.users[uid];
    if (!u) return;
    var name = (u.profile && u.profile.name) || 'لاعب';
    $('user-detail').hidden = false;
    $('user-detail-title').textContent = 'إحصائيات ' + name;
    var rows = Core.GAMES.map(function (g) {
      var s = (u.stats || {})[g.id] || { played: 0, wins: 0 };
      return '<div class="stat-row"><span class="gname">' + esc(g.name) + '</span>' +
        '<label>لعب <input type="number" min="0" step="1" id="stat-played-' + g.id + '" value="' + (Number(s.played) || 0) + '"></label>' +
        '<label>فاز <input type="number" min="0" step="1" id="stat-wins-' + g.id + '" value="' + (Number(s.wins) || 0) + '"></label></div>';
    }).join('');
    $('user-detail-body').innerHTML =
      '<p class="uid">' + esc(uid) + '</p>' +
      '<div class="stats-grid">' + rows + '</div>' +
      '<p class="muted">الحفظ بيحدّث إحصائيات المستخدم ولوحة الشرف معاً في عملية واحدة. ' +
      'علامات منع العد المزدوج (recorded) مش بتتلمس.</p>' +
      '<div class="row-actions">' +
        '<button class="btn btn-small" data-act="user-save" data-uid="' + esc(uid) + '">💾 حفظ</button>' +
        '<button class="btn btn-small btn-danger" data-act="user-reset" data-uid="' + esc(uid) + '">تصفير الإحصائيات</button>' +
        '<button class="btn btn-small btn-danger" data-act="user-delete" data-uid="' + esc(uid) + '">حذف سجلات المستخدم</button>' +
      '</div>';
  }

  function collectStatsInputs() {
    var stats = {};
    Core.GAME_IDS.forEach(function (gid) {
      stats[gid] = {
        played: Number(($('stat-played-' + gid) || {}).value) || 0,
        wins: Number(($('stat-wins-' + gid) || {}).value) || 0
      };
    });
    return stats;
  }

  function saveUserStats(uid) {
    var u = state.users[uid];
    if (!u) return;
    var built;
    try {
      built = Core.buildStatsEditUpdate(uid, u.profile, collectStatsInputs());
    } catch (e) { toast('⚠ ' + e.message, true); return; }
    var name = (u.profile && u.profile.name) || 'لاعب';
    confirmDialog('حفظ إحصائيات ' + name + '؟',
      '<p>الإجمالي الجديد: لعب <strong>' + built.totals.played + '</strong>، فاز <strong>' +
      built.totals.wins + '</strong>. لوحة الشرف هتتحدث مع الحفظ.</p>', 'حفظ')
      .then(function (ok) {
        if (!ok) return;
        applyUpdate(built.updates, 'edit-stats', uid,
          name + ' played=' + built.totals.played + ' wins=' + built.totals.wins,
          'اتحفظت إحصائيات ' + name).catch(function () {});
      });
  }

  function resetUserStats(uid) {
    var u = state.users[uid];
    if (!u) return;
    var name = (u.profile && u.profile.name) || 'لاعب';
    confirmDialog('تصفير إحصائيات ' + name + '؟',
      '<p>كل أرقام اللعب والفوز هتبقى صفر وهيتشال من لوحة الشرف. الملف الشخصي وعلامات منع العد المزدوج هيفضلوا.</p>',
      'تصفير').then(function (ok) {
      if (!ok) return;
      applyUpdate(Core.buildStatsResetUpdate(uid, u.profile), 'reset-stats', uid, name,
        'اتصفّرت إحصائيات ' + name).then(function () { userDetail(uid); }).catch(function () {});
    });
  }

  function deleteUser(uid) {
    var u = state.users[uid];
    if (!u) return;
    var name = (u.profile && u.profile.name) || 'لاعب';
    confirmDialog('حذف سجلات ' + name + '؟',
      '<p>هيتمسح ملفه وإحصائياته وكل مدخلاته في لوحة الشرف نهائياً.</p>' +
      '<p class="muted">ملحوظة: ده مش بيحذف حساب Firebase Auth نفسه — حذف الحساب بيتم من الكونسول بس، ' +
      'واللاعب لو دخل تاني هيبدأ من الصفر.</p>', 'حذف نهائي').then(function (ok) {
      if (!ok) return;
      applyUpdate(Core.buildUserDeleteUpdate(uid), 'delete-user', uid, name,
        'اتمسحت سجلات ' + name).then(function () {
        $('user-detail').hidden = true;
      }).catch(function () {});
    });
  }

  function removeBoardEntry(uid) {
    var scope = $('board-scope').value || 'overall';
    var entry = (state.leaderboard[scope] || {})[uid] || {};
    var scopeName = scope === 'overall' ? 'العام' : (Core.GAME_NAME[scope] || scope);
    confirmDialog('إزالة من لوحة الشرف؟',
      '<p>هيتشال <strong>' + esc(entry.name || uid) + '</strong> من لوحة ' + esc(scopeName) +
      ' بس — إحصائياته نفسها مش هتتلمس، وممكن يرجع يظهر بعد أول مباراة جديدة أو إعادة بناء اللوحة.</p>',
      'إزالة').then(function (ok) {
      if (!ok) return;
      var updates = {}; updates['leaderboard/' + scope + '/' + uid] = null;
      applyUpdate(updates, 'board-remove', scope + '/' + uid, entry.name || '',
        'اتشال من لوحة ' + scopeName).catch(function () {});
    });
  }

  function previewBoardRebuild() {
    var diff = Core.diffLeaderboard(state.users, state.leaderboard);
    state.boardDiff = diff;
    $('board-diff').hidden = false;
    if (!diff.changes.length) {
      $('board-diff-body').innerHTML = '<p>✅ اللوحة مطابقة لبيانات المستخدمين — مفيش فروق.</p>';
      $('board-diff-apply').disabled = true;
      return;
    }
    $('board-diff-apply').disabled = false;
    var kindAr = { add: 'إضافة', update: 'تحديث', remove: 'حذف' };
    $('board-diff-body').innerHTML =
      '<p>' + diff.changes.length + ' تغيير:</p><div class="table-wrap"><table class="table">' +
      '<thead><tr><th>النوع</th><th>اللوحة</th><th>اللاعب</th><th>من</th><th>إلى</th></tr></thead><tbody>' +
      diff.changes.map(function (c) {
        function fmt(e) { return e ? esc(e.name) + ' (فوز ' + e.wins + ' / لعب ' + e.played + ')' : '—'; }
        return '<tr><td>' + kindAr[c.kind] + '</td><td>' +
          esc(c.scope === 'overall' ? 'العام' : (Core.GAME_NAME[c.scope] || c.scope)) +
          '</td><td class="uid">' + esc(c.uid) + '</td><td>' + fmt(c.from) +
          '</td><td>' + fmt(c.to) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function applyBoardRebuild() {
    if (!state.boardDiff || !state.boardDiff.changes.length) return;
    var n = state.boardDiff.changes.length;
    confirmDialog('تنفيذ إصلاح اللوحة؟',
      '<p>هيتنفذ <strong>' + n + '</strong> تغيير على لوحة الشرف عشان تطابق بيانات المستخدمين.</p>',
      'تنفيذ').then(function (ok) {
      if (!ok) return;
      applyUpdate(state.boardDiff.updates, 'board-rebuild', 'leaderboard',
        n + ' changes', 'اتصلحت لوحة الشرف (' + n + ' تغيير)').then(function () {
        $('board-diff').hidden = true; state.boardDiff = null;
      }).catch(function () {});
    });
  }

  function previewCleanup() {
    var plan = Core.planCleanup(rooms(), {
      maxIdleHours: Number($('cleanup-idle-hours').value) || 24,
      emptyHours: Number($('cleanup-empty-hours').value) || 24,
      ghostHours: Number($('cleanup-ghost-hours').value) || 24
    }, now());
    state.cleanupPlan = plan;
    $('cleanup-preview').hidden = false;
    $('cleanup-preview-title').textContent =
      'معاينة: ' + plan.deleteRooms.length + ' قعدة للحذف، ' + plan.kickGhosts.length + ' عضو شبحي للطرد';
    $('btn-cleanup-apply').disabled = !(plan.deleteRooms.length || plan.kickGhosts.length);
    if (!plan.deleteRooms.length && !plan.kickGhosts.length) {
      $('cleanup-preview-body').innerHTML = '<p>✅ مفيش حاجة تستاهل تنظيف بالمعايير دي.</p>';
      return;
    }
    var html = '';
    if (plan.deleteRooms.length) {
      html += '<h3>قعدات هتتمسح</h3><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>الكود</th><th>اللعبة</th><th>لاعبون</th><th>خاملة من</th><th>السبب</th></tr></thead><tbody>' +
        plan.deleteRooms.map(function (r) {
          return '<tr><td class="code">' + esc(r.code) + '</td><td>' + esc(r.gameName) +
            '</td><td>' + r.playerCount + '</td><td>' + Core.formatDuration(r.idleMs) +
            '</td><td>' + esc(r.reason) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    if (plan.kickGhosts.length) {
      html += '<h3>أعضاء أشباح هيتشالوا</h3><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>القعدة</th><th>اللاعب</th><th>أوفلاين من</th><th>السبب</th></tr></thead><tbody>' +
        plan.kickGhosts.map(function (g) {
          return '<tr><td class="code">' + esc(g.code) + '</td><td>' + esc(g.name) +
            '</td><td>' + Core.formatDuration(g.idleMs) + '</td><td>' + esc(g.reason) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    $('cleanup-preview-body').innerHTML = html;
  }

  function applyCleanup() {
    if (!state.cleanupPlan) return;
    var plan = state.cleanupPlan;
    confirmDialog('تنفيذ التنظيف؟',
      '<p>هيتمسح <strong>' + plan.deleteRooms.length + '</strong> قعدة ويتشال <strong>' +
      plan.kickGhosts.length + '</strong> عضو شبحي، زي المعاينة بالضبط. الإجراء مش بيتراجع.</p>',
      'تنفيذ الحذف').then(function (ok) {
      if (!ok) return;
      applyUpdate(Core.cleanupUpdate(plan), 'cleanup', 'rooms',
        'rooms=' + plan.deleteRooms.length + ' ghosts=' + plan.kickGhosts.length,
        'خلص التنظيف').then(function () {
        $('cleanup-preview').hidden = true; state.cleanupPlan = null;
        refreshRoomCodes();
      }).catch(function () {});
    });
  }

  /* ---------- wiring ---------- */
  function init() {
    var gameSel = $('room-filter-game');
    Core.GAMES.forEach(function (g) {
      var o = document.createElement('option');
      o.value = g.id; o.textContent = g.name; gameSel.appendChild(o);
    });
    var scopeSel = $('board-scope');
    var overall = document.createElement('option');
    overall.value = 'overall'; overall.textContent = '🏆 العام (كل الألعاب)';
    scopeSel.appendChild(overall);
    Core.GAMES.forEach(function (g) {
      var o = document.createElement('option');
      o.value = g.id; o.textContent = g.name; scopeSel.appendChild(o);
    });

    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('is-active'); });
        document.querySelectorAll('.panel').forEach(function (p) { p.classList.remove('is-active'); });
        tab.classList.add('is-active');
        $('tab-' + tab.getAttribute('data-tab')).classList.add('is-active');
      });
    });

    $('btn-sign-in').addEventListener('click', signIn);
    $('btn-sign-out').addEventListener('click', function () { firebase.auth().signOut(); });
    $('btn-sign-out-forbidden').addEventListener('click', function () { firebase.auth().signOut(); });
    $('btn-refresh').addEventListener('click', function () { refreshRoomCodes(); renderAll(); });
    $('modal-cancel').addEventListener('click', function () { closeModal(false); });
    $('modal-confirm').addEventListener('click', function () { closeModal(true); });
    $('modal-backdrop').addEventListener('click', function (e) {
      if (e.target === $('modal-backdrop')) closeModal(false);
    });

    ['room-search', 'room-filter-game', 'room-filter-phase', 'room-filter-active']
      .forEach(function (id) { $(id).addEventListener('input', renderRooms); });
    $('user-search').addEventListener('input', renderUsers);
    $('board-scope').addEventListener('change', renderBoard);
    $('btn-board-rebuild').addEventListener('click', previewBoardRebuild);
    $('board-diff-apply').addEventListener('click', applyBoardRebuild);
    $('board-diff-close').addEventListener('click', function () { $('board-diff').hidden = true; });
    $('btn-cleanup-preview').addEventListener('click', previewCleanup);
    $('btn-cleanup-apply').addEventListener('click', applyCleanup);
    $('inspect-close').addEventListener('click', function () { $('room-inspect').hidden = true; });
    $('user-detail-close').addEventListener('click', function () { $('user-detail').hidden = true; });

    document.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'inspect') inspectRoom(btn.getAttribute('data-code'));
      else if (act === 'delete-room') deleteRoom(btn.getAttribute('data-code'));
      else if (act === 'kick') kickPlayer(btn.getAttribute('data-code'),
        btn.getAttribute('data-uid'), btn.getAttribute('data-name'));
      else if (act === 'user-detail') userDetail(btn.getAttribute('data-uid'));
      else if (act === 'user-save') saveUserStats(btn.getAttribute('data-uid'));
      else if (act === 'user-reset') resetUserStats(btn.getAttribute('data-uid'));
      else if (act === 'user-delete') deleteUser(btn.getAttribute('data-uid'));
      else if (act === 'board-remove') removeBoardEntry(btn.getAttribute('data-uid'));
    });

    if (typeof firebase === 'undefined' || !window.GAMIEZ_FIREBASE_CONFIG) {
      showGate('signed-out');
      $('gate-error').textContent = 'تعذر تحميل Firebase SDK — اتأكد من الاتصال وحدّث الصفحة.';
      return;
    }
    if (!firebase.apps || !firebase.apps.length) {
      firebase.initializeApp(window.GAMIEZ_FIREBASE_CONFIG);
    }
    firebase.auth().getRedirectResult().catch(function (e) {
      $('gate-error').textContent = authErrorText(e);
    });
    firebase.auth().onAuthStateChanged(onAuthUser);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }
})();
