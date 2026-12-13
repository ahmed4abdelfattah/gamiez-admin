/**
 * Gamiez God Mode — pure logic core.
 * No Firebase, no DOM: every function here is unit-tested in Node
 * (tests/admin-core.test.js) and reused verbatim by the browser app.
 *
 * Data shapes (verified against gamiez main repo, 2026-12-13):
 *   rooms/{code}/meta    { roomCode, gameType, phase, round, hostSessionId,
 *                          createdAt, updatedAt }
 *   rooms/{code}/players/{uid} { name, isHost, isConnected, lastSeen,
 *                          score, status, turnOrder? }
 *   users/{uid}/profile  { name, photo, provider, updatedAt }  (no email stored)
 *   users/{uid}/stats/{gameId} { played, wins }
 *   users/{uid}/totals   { played, wins }
 *   leaderboard/{scope}/{uid}  { name, photo, wins, played }
 *   adminLog/{pushId}    { action, target, details, at }
 */
(function (global) {
  'use strict';

  var ADMIN_EMAIL = 'gamiez02@gmail.com';

  var GAMES = [
    { id: 'village',       name: 'أهل القرية' },
    { id: 'huroof',        name: 'حروف وثواني' },
    { id: 'muamara',       name: 'المؤامرة' },
    { id: 'shefra',        name: 'الشيفرة' },
    { id: 'atrash',        name: 'الأطرش' },
    { id: 'dmaghna-wahda', name: 'دماغنا واحدة' },
    { id: 'kelma',         name: 'حرف بحرف' },
    { id: 'khalia',        name: 'خلية الحروف' },
    { id: 'aila',          name: 'عيلة' },
    { id: 'eqlib7',        name: 'اقلب ٧' },
    { id: 'liarsbar',      name: "Liar's Bar" },
    { id: 'domino',        name: 'دومينو' },
    { id: 'phase10',       name: 'Phase 10' }
  ];
  var GAME_IDS = GAMES.map(function (g) { return g.id; });
  var GAME_NAME = {};
  GAMES.forEach(function (g) { GAME_NAME[g.id] = g.name; });

  /**
   * UI gate only — real enforcement is in RTDB rules (email +
   * email_verified + google.com provider). Mirrors the rules expression
   * so the UI never offers what the rules would reject.
   * user: Firebase Auth user-like { email, emailVerified, providerData }.
   */
  function isAdminUser(user) {
    if (!user || !user.email) return false;
    if (String(user.email).toLowerCase() !== ADMIN_EMAIL) return false;
    if (user.emailVerified !== true) return false;
    var providers = user.providerData || [];
    return providers.some(function (p) { return p && p.providerId === 'google.com'; });
  }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  /** Normalize one room's meta+players into a summary row. */
  function summarizeRoom(code, meta, players, now) {
    meta = meta || {};
    players = players || {};
    var list = Object.keys(players).map(function (uid) {
      var p = players[uid] || {};
      return {
        uid: uid,
        name: String(p.name || 'لاعب'),
        isHost: p.isHost === true || uid === meta.hostSessionId,
        isConnected: p.isConnected === true,
        lastSeen: num(p.lastSeen),
        score: num(p.score),
        status: String(p.status || '')
      };
    });
    list.sort(function (a, b) {
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      return a.name.localeCompare(b.name, 'ar');
    });
    var online = list.filter(function (p) { return p.isConnected; });
    var host = list.filter(function (p) { return p.isHost; })[0] || null;
    var lastActivity = Math.max(
      num(meta.updatedAt),
      list.reduce(function (m, p) { return Math.max(m, p.lastSeen); }, 0)
    );
    return {
      code: String(code),
      gameType: String(meta.gameType || ''),
      gameName: GAME_NAME[meta.gameType] || String(meta.gameType || '؟'),
      phase: String(meta.phase || ''),
      round: num(meta.round),
      hostUid: String(meta.hostSessionId || ''),
      hostName: host ? host.name : '',
      createdAt: num(meta.createdAt),
      updatedAt: num(meta.updatedAt),
      lastActivity: lastActivity,
      ageMs: Math.max(0, now - num(meta.createdAt)),
      idleMs: Math.max(0, now - lastActivity),
      players: list,
      playerCount: list.length,
      onlineCount: online.length
    };
  }

  function summarizeRooms(roomsByCode, now) {
    // roomsByCode: { code: { meta, players } }
    return Object.keys(roomsByCode || {}).map(function (code) {
      var r = roomsByCode[code] || {};
      return summarizeRoom(code, r.meta, r.players, now);
    }).sort(function (a, b) { return b.lastActivity - a.lastActivity; });
  }

  function filterRooms(rooms, filter) {
    filter = filter || {};
    var q = String(filter.query || '').trim().toLowerCase();
    return rooms.filter(function (r) {
      if (filter.gameType && r.gameType !== filter.gameType) return false;
      if (filter.phase && r.phase !== filter.phase) return false;
      if (filter.onlyActive && r.onlineCount === 0) return false;
      if (q) {
        var hay = (r.code + ' ' + r.hostName + ' ' +
          r.players.map(function (p) { return p.name; }).join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function overviewStats(rooms, users) {
    var onlineUids = {};
    var perGame = {};
    GAME_IDS.forEach(function (id) { perGame[id] = 0; });
    rooms.forEach(function (r) {
      if (perGame.hasOwnProperty(r.gameType)) perGame[r.gameType]++;
      r.players.forEach(function (p) { if (p.isConnected) onlineUids[p.uid] = true; });
    });
    var userIds = Object.keys(users || {});
    var played = 0, wins = 0;
    userIds.forEach(function (uid) {
      var t = (users[uid] && users[uid].totals) || {};
      played += num(t.played); wins += num(t.wins);
    });
    return {
      roomCount: rooms.length,
      activeRoomCount: rooms.filter(function (r) { return r.onlineCount > 0; }).length,
      onlinePlayers: Object.keys(onlineUids).length,
      registeredUsers: userIds.length,
      totalPlayed: played,
      totalWins: wins,
      roomsPerGame: perGame
    };
  }

  /**
   * Cleanup dry-run planner. Pure: returns exactly what WOULD be deleted.
   * opts: { maxIdleHours (rooms idle longer → delete),
   *         emptyHours (no connected players and idle longer → delete;
   *                     owner's rule: empty a full day = delete, default 24),
   *         ghostHours (offline member lastSeen older → kick record) }
   * A room with anyone currently connected is NEVER planned for deletion.
   */
  function planCleanup(rooms, opts, now) {
    opts = opts || {};
    var maxIdleMs = num(opts.maxIdleHours == null ? 24 : opts.maxIdleHours) * 3600e3;
    var emptyMs = num(opts.emptyHours == null ? 24 : opts.emptyHours) * 3600e3;
    var ghostMs = num(opts.ghostHours == null ? 24 : opts.ghostHours) * 3600e3;
    var deleteRooms = [], kickGhosts = [];
    rooms.forEach(function (r) {
      var reasons = [];
      if (r.onlineCount === 0) {
        if (r.playerCount === 0 && r.idleMs > emptyMs) reasons.push('قعدة فاضية من غير لاعبين');
        else if (r.playerCount > 0 && r.idleMs > emptyMs) reasons.push('مفيش حد متصل من أكتر من ' + Math.round(emptyMs / 3600e3) + ' ساعة');
        if (r.idleMs > maxIdleMs) reasons.push('خاملة من أكتر من ' + Math.round(maxIdleMs / 3600e3) + ' ساعة');
      }
      if (reasons.length) {
        deleteRooms.push({ code: r.code, gameType: r.gameType, gameName: r.gameName,
          playerCount: r.playerCount, idleMs: r.idleMs, reason: reasons.join(' + ') });
        return; // whole room goes; no per-ghost entries needed
      }
      r.players.forEach(function (p) {
        if (!p.isConnected && p.lastSeen && (now - p.lastSeen) > ghostMs) {
          kickGhosts.push({ code: r.code, uid: p.uid, name: p.name,
            idleMs: now - p.lastSeen, reason: 'عضو شبحي أوفلاين من أكتر من ' + Math.round(ghostMs / 3600e3) + ' ساعة' });
        }
      });
    });
    return { deleteRooms: deleteRooms, kickGhosts: kickGhosts };
  }

  /** Multi-path update object executing a cleanup plan. */
  function cleanupUpdate(plan) {
    var updates = {};
    (plan.deleteRooms || []).forEach(function (r) { updates['rooms/' + r.code] = null; });
    (plan.kickGhosts || []).forEach(function (g) {
      updates['rooms/' + g.code + '/players/' + g.uid] = null;
    });
    return updates;
  }

  function validateStats(statsByGame) {
    var errors = [];
    Object.keys(statsByGame || {}).forEach(function (gid) {
      if (GAME_IDS.indexOf(gid) === -1) { errors.push('لعبة غير معروفة: ' + gid); return; }
      var s = statsByGame[gid] || {};
      var played = num(s.played), wins = num(s.wins);
      if (played < 0 || wins < 0) errors.push(GAME_NAME[gid] + ': أرقام سالبة');
      if (wins > played) errors.push(GAME_NAME[gid] + ': الفوز أكبر من اللعب');
      if (Math.floor(played) !== played || Math.floor(wins) !== wins) {
        errors.push(GAME_NAME[gid] + ': أرقام غير صحيحة');
      }
    });
    return errors;
  }

  function totalsOf(statsByGame) {
    var t = { played: 0, wins: 0 };
    GAME_IDS.forEach(function (gid) {
      var s = (statsByGame || {})[gid];
      if (s) { t.played += num(s.played); t.wins += num(s.wins); }
    });
    return t;
  }

  /**
   * Multi-path update for an admin stats edit: users stats + totals +
   * leaderboard aggregate kept in sync atomically. Scopes with played=0
   * get their leaderboard entry removed (board shows players only).
   */
  function buildStatsEditUpdate(uid, profile, statsByGame) {
    var errors = validateStats(statsByGame);
    if (errors.length) throw new Error(errors.join('؛ '));
    var name = String((profile && profile.name) || 'لاعب').slice(0, 60) || 'لاعب';
    var photo = String((profile && profile.photo) || '').slice(0, 500);
    var updates = {};
    GAME_IDS.forEach(function (gid) {
      var s = (statsByGame || {})[gid] || { played: 0, wins: 0 };
      var played = num(s.played), wins = num(s.wins);
      updates['users/' + uid + '/stats/' + gid] = { played: played, wins: wins };
      updates['leaderboard/' + gid + '/' + uid] = played > 0
        ? { name: name, photo: photo, wins: wins, played: played } : null;
    });
    var totals = totalsOf(statsByGame);
    updates['users/' + uid + '/totals'] = totals;
    updates['leaderboard/overall/' + uid] = totals.played > 0
      ? { name: name, photo: photo, wins: totals.wins, played: totals.played } : null;
    return { updates: updates, totals: totals };
  }

  /** Reset = zero stats everywhere + board entries removed. Markers kept. */
  function buildStatsResetUpdate(uid, profile) {
    var zeros = {};
    GAME_IDS.forEach(function (gid) { zeros[gid] = { played: 0, wins: 0 }; });
    return buildStatsEditUpdate(uid, profile, zeros).updates;
  }

  /** Delete user records + every leaderboard entry for the uid. */
  function buildUserDeleteUpdate(uid) {
    var updates = {};
    updates['users/' + uid] = null;
    updates['leaderboard/overall/' + uid] = null;
    GAME_IDS.forEach(function (gid) { updates['leaderboard/' + gid + '/' + uid] = null; });
    return updates;
  }

  /** Expected leaderboard aggregate derived from users/ (source of truth). */
  function expectedLeaderboard(users) {
    var expected = { overall: {} };
    GAME_IDS.forEach(function (gid) { expected[gid] = {}; });
    Object.keys(users || {}).forEach(function (uid) {
      var u = users[uid] || {};
      var name = String((u.profile && u.profile.name) || 'لاعب').slice(0, 60) || 'لاعب';
      var photo = String((u.profile && u.profile.photo) || '').slice(0, 500);
      var totals = u.totals || totalsOf(u.stats || {});
      if (num(totals.played) > 0) {
        expected.overall[uid] = { name: name, photo: photo,
          wins: num(totals.wins), played: num(totals.played) };
      }
      GAME_IDS.forEach(function (gid) {
        var s = (u.stats || {})[gid];
        if (s && num(s.played) > 0) {
          expected[gid][uid] = { name: name, photo: photo,
            wins: num(s.wins), played: num(s.played) };
        }
      });
    });
    return expected;
  }

  function sameEntry(a, b) {
    if (!a || !b) return a === b;
    return a.name === b.name && (a.photo || '') === (b.photo || '') &&
      num(a.wins) === num(b.wins) && num(a.played) === num(b.played);
  }

  /** Diff current leaderboard vs expected: preview list + apply update. */
  function diffLeaderboard(users, leaderboard) {
    var expected = expectedLeaderboard(users);
    var scopes = ['overall'].concat(GAME_IDS);
    var changes = [], updates = {};
    scopes.forEach(function (scope) {
      var cur = (leaderboard || {})[scope] || {};
      var exp = expected[scope] || {};
      Object.keys(exp).forEach(function (uid) {
        if (!sameEntry(cur[uid], exp[uid])) {
          changes.push({ scope: scope, uid: uid, kind: cur[uid] ? 'update' : 'add',
            from: cur[uid] || null, to: exp[uid] });
          updates['leaderboard/' + scope + '/' + uid] = exp[uid];
        }
      });
      Object.keys(cur).forEach(function (uid) {
        if (!exp[uid]) {
          changes.push({ scope: scope, uid: uid, kind: 'remove',
            from: cur[uid], to: null });
          updates['leaderboard/' + scope + '/' + uid] = null;
        }
      });
    });
    return { changes: changes, updates: updates };
  }

  /** Rank board entries: wins desc → win-rate desc → fewer played. */
  function rankBoard(entriesByUid) {
    return Object.keys(entriesByUid || {}).map(function (uid) {
      var e = entriesByUid[uid] || {};
      var played = num(e.played), wins = num(e.wins);
      return { uid: uid, name: String(e.name || 'لاعب'), photo: String(e.photo || ''),
        wins: wins, played: played, winRate: played > 0 ? wins / played : 0 };
    }).sort(function (a, b) {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (a.played !== b.played) return a.played - b.played;
      return a.name.localeCompare(b.name, 'ar');
    }).map(function (e, i) { e.rank = i + 1; return e; });
  }

  function auditEntry(action, target, details, at) {
    return {
      action: String(action || '').slice(0, 60),
      target: String(target || '').slice(0, 200),
      details: String(details || '').slice(0, 1000),
      at: num(at)
    };
  }

  function formatDuration(ms) {
    ms = Math.max(0, num(ms));
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + ' ث';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' د';
    var h = Math.floor(m / 60);
    if (h < 48) return h + ' س' + (m % 60 ? ' ' + (m % 60) + ' د' : '');
    return Math.floor(h / 24) + ' يوم';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var api = {
    ADMIN_EMAIL: ADMIN_EMAIL,
    GAMES: GAMES, GAME_IDS: GAME_IDS, GAME_NAME: GAME_NAME,
    isAdminUser: isAdminUser,
    summarizeRoom: summarizeRoom, summarizeRooms: summarizeRooms,
    filterRooms: filterRooms, overviewStats: overviewStats,
    planCleanup: planCleanup, cleanupUpdate: cleanupUpdate,
    validateStats: validateStats, totalsOf: totalsOf,
    buildStatsEditUpdate: buildStatsEditUpdate,
    buildStatsResetUpdate: buildStatsResetUpdate,
    buildUserDeleteUpdate: buildUserDeleteUpdate,
    expectedLeaderboard: expectedLeaderboard,
    diffLeaderboard: diffLeaderboard, rankBoard: rankBoard,
    auditEntry: auditEntry, formatDuration: formatDuration,
    escapeHtml: escapeHtml
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.GamiezAdminCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
