# 👑 Gamiez God Mode — لوحة إدارة ألعابنا

Admin dashboard for the Gamiez games hub. Static site, no backend.
**Only one admin:** `gamiez02@gmail.com` (verified Google sign-in).

## Security model (read this first)

- The dashboard code and repo may be public. **Protection lives in the
  Realtime Database rules**, not in this page: admin read/write is granted
  only when `auth.token.email === 'gamiez02@gmail.com' &&
  auth.token.email_verified === true &&
  auth.token.firebase.sign_in_provider === 'google.com'`.
- The UI gate mirrors that check and makes **zero database reads** for
  signed-out or non-admin users, but it is not the security layer.
- Never commit a service-account key or database secret here. The Firebase
  web config in `js/firebase-config.js` is public identifiers, same as the
  player site.
- The admin can see secret game state (roles, hands) — that's god mode.
  Keep fairness in mind when playing in a room yourself.

## What it does

- **Overview:** rooms, active rooms, players online, registered users,
  recorded participations/wins, rooms per game.
- **Rooms (god view):** all rooms across the 13 games with host, players,
  presence, age, idle time; filter/search; full-state inspect (meta,
  players, public/private state, host snapshot); force-delete a room;
  kick a player (removes their member record — not a ban; they can rejoin
  with the code; host failover is automatic if the host is kicked).
- **Cleanup:** dry-run preview then delete idle/empty rooms and ghost
  members. Rooms with anyone connected are never deleted from here.
  Owner's rule (empty a full day = delete) is the default threshold.
- **Users:** search, per-game stats edit (leaderboard aggregate synced in
  the same atomic update), reset stats, delete user records (does not
  delete the Firebase Auth account — console only).
- **Leaderboard manager:** view boards as players see them, remove an
  entry, rebuild/repair the aggregate from `users/` with diff preview.
- **Audit log:** every admin action is recorded in `adminLog/` (admin-only
  in rules) and shown in the dashboard.

## Setup / deployment (safe order)

1. **Create the repo** `gamiez-admin` on GitHub (web UI — the GitHub App
   integration cannot create repos) and push these files to `main`.
2. **Deploy the static site:**
   - GitHub Pages: Settings → Pages → deploy from `main` / root.
     URL: `https://ahmed4abdelfattah.github.io/gamiez-admin/` —
     `ahmed4abdelfattah.github.io` is **already** an authorized domain in
     Firebase Auth, so Google sign-in works with no console change.
   - Or Vercel: import the repo (no build settings needed). Then add the
     Vercel domain in Firebase Console → Authentication → Settings →
     Authorized domains, or sign-in will be refused.
3. **Verify admin sign-in** on the deployed dashboard. Data sections will
   show permission errors until step 4 — that's expected; the gate itself
   (sign-in + admin recognition) is what you're verifying.
4. **Publish the admin rules:** copy `rules-update/database.rules.json`
   over `database.rules.json` in the main `gamiez` repo (commit), then
   publish in Firebase Console → Realtime Database → Rules → Publish
   (or `firebase deploy --only database`). The diff vs currently published
   rules is only: admin `.read`/`.write` at `rooms/`, `users/`,
   `leaderboard/` roots + the new admin-only `adminLog/` node. Every
   player rule is preserved byte-for-byte.
5. **Verify after publish:**
   - Dashboard loads rooms/users/leaderboard/audit with live data.
   - A non-admin Google account gets the not-authorized screen, and direct
     RTDB reads as that account fail.
   - Unauthenticated REST probes return 401:
     `curl https://village-gamez-default-rtdb.firebaseio.com/rooms.json`
   - Player flow unchanged: sign in on the main site, create + join a
     room, finish a match, stats + leaderboard update.
   - Throwaway test: create a room, delete it from the dashboard; kick a
     test player; run cleanup preview (don't apply to real rooms blindly).
6. Optional hardening: disable Anonymous + Email/Password providers in
   Firebase Console (rules already reject them via the provider check).

## Local development / tests

```bash
python3 -m http.server 8000   # then open http://127.0.0.1:8000
node tests/admin-core.test.js # pure-logic unit tests
node tests/rules-sim.test.js  # rules expression simulation
node tests/smoke.test.js      # headless UI test, fake Firebase
```

`localhost` is an authorized domain by default, so real Google sign-in
works locally — but data reads need the admin rules published (step 4).
Tests use fixtures only; they never touch the production database.
