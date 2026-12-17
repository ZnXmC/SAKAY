// api/accounts.js — Sakay Cebu · user accounts (opt-in identity layer).
//
// Anonymous sharing stays the default. Accounts exist ONLY for users who
// want a nickname + profile picture on their pin and admin verification.
// No account is ever required to view or share.
//
// Endpoints (all JSON):
//   POST {action:'signup', role, username, email, password, nick, pfp}
//     → creates driver/passenger account, auto-login (JWT + profile).
//     PFP is mandatory. Username + email must be unique (409 if taken).
//   POST {action:'login', id, password}  (id = username or email)
//   GET  ?me=1                            (Bearer user JWT → private profile)
//   GET  ?u=<uid>                         (public profile: nick, pfp, role,
//                                          verified)
//   POST {action:'update', nick?, email?, pfp?}            (Bearer)
//   POST {action:'password', current, next}                (Bearer)
//   POST {action:'link'}                  (Bearer → 10-min probe link token)
//   POST {action:'admin-login', user, pass}
//     → admin JWT (role student_admin, 12 h). Credentials are the
//     hardcoded SAKAY_ADMIN_USER / SAKAY_ADMIN_PASS server env vars.
//   GET  ?ping=1 → {adminConfigured} so the admin page can say whether
//     the server env vars exist (values never leak).
//
// Storage: Upstash Redis hashes when configured, per-instance memory
// otherwise (same dual-store pattern as the rest of the project).
'use strict';

var auth = require('./_auth.js');
var db = require('./_db.js');
var utils = require('./_utils.js');

var PFP_MAX = 64 * 1024;      // downscaled 128px JPEG data URL

function makeStore() { return db.users(); }
var store = makeStore();

function send(res, status, obj) {
  return utils.sendJson(res, status, obj);
}
// Per-action buckets (Upstash-backed when configured, per-instance memory
// fallback otherwise) so a burst on one action cannot lock out another.
var adminLoginLimited = utils.makeRateLimiter(10, 'accounts-admin-login');
var signupLimited = utils.makeRateLimiter(10, 'accounts-signup');
var loginLimited = utils.makeRateLimiter(20, 'accounts-login');
var passwordLimited = utils.makeRateLimiter(10, 'accounts-password');
var deleteLimited = utils.makeRateLimiter(10, 'accounts-delete');
// Fixed dummy hash so unknown-user logins still pay one scrypt cost — response
// time no longer reveals whether a username/email exists.
var DUMMY_HASH = auth.hashPassword('sakay-dummy-password-not-a-user');
function uid() {
  return 'u' + Date.now().toString(36) + require('crypto').randomBytes(6).toString('hex');
}
// What the feed + popups may show (never password, email, or documents).
function publicProfile(u) {
  return { uid: u.uid, nick: u.nick, pfp: u.pfp || '', role: u.role,
    verified: u.verified || 'unverified' };
}
function privateProfile(u) {
  var p = publicProfile(u);
  p.username = u.username; p.email = u.email; p.createdAt = u.createdAt;
  return p;
}
function mintUserToken(u) {
  return auth.jwtSign({ uid: u.uid, role: u.role, v: u.verified === 'approved' ? 1 : 0,
    tv: Number(u.tokenVersion) || 0 }, 30 * 24 * 3600);
}

function createHandler(s) {
  var h = async function (req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!auth.requireConfigured(res)) return;
    var body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'invalid JSON body' }); }
    }
    if (body == null && req.stream) {
      try { body = await req.stream(); } catch (e) { return send(res, 400, { error: 'invalid JSON body' }); }
    }

    if (req.method === 'GET') {
      var q = req.query || {};
      if (q.ping === '1' || q.ping === 1) return send(res, 200, { adminConfigured: auth.ADMIN_CONFIGURED });
      if (q.me === '1' || q.me === 1) {
        var me = auth.userFromReq(req);
        if (!me) return send(res, 401, { error: 'login required' });
        var u = await s.getUser(me.uid);
        if (!u || !auth.tokenMatches(me, u)) return send(res, 401, { error: 'session expired; log in again' });
        return send(res, 200, { ok: true, user: privateProfile(u) });
      }
      if (q.u) {
        var target = await s.getUser(String(q.u).slice(0, 40));
        if (!target) return send(res, 404, { error: 'not found' });
        return send(res, 200, { ok: true, user: publicProfile(target) });
      }
      return send(res, 400, { error: 'unknown query' });
    }

    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'body required' });
    var action = body.action;

    // ---- admin login (hardcoded env credentials, never signed up) ----
    if (action === 'admin-login') {
      if (await adminLoginLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      if (!auth.isAdminLogin(body.user, body.pass)) {
        return send(res, 401, { error: 'wrong username or password' });
      }
      var atv = await s.getAdminTokenVersion();
      var token = auth.jwtSign({ role: 'student_admin', tv: Number(atv) || 0 }, 12 * 3600);
      return send(res, 200, { ok: true, token: token, role: 'student_admin' });
    }

    // ---- admin logout (revokes every previously issued admin token) ----
    if (action === 'admin-logout') {
      var ap = await auth.adminTokenFromReq(req, s);
      if (!ap) return send(res, 401, { error: 'admin login required' });
      await s.bumpAdminTokenVersion();
      return send(res, 200, { ok: true });
    }

    // ---- signup (passenger or driver; auto-login on success) ----
    if (action === 'signup') {
      if (await signupLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var role = body.role;
      if (role !== 'driver' && role !== 'passenger') return send(res, 400, { error: 'role must be driver or passenger' });
      var username = auth.cleanUsername(body.username);
      var email = String(body.email == null ? '' : body.email).trim();
      var password = String(body.password == null ? '' : body.password);
      var nick = auth.cleanNick(body.nick || username);
      var pfp = body.pfp;
      if (!auth.validUsername(username)) return send(res, 400, { error: 'username: 3-20 letters, numbers, underscore' });
      if (!auth.validEmail(email)) return send(res, 400, { error: 'valid email required' });
      if (password.length < 8) return send(res, 400, { error: 'password: at least 8 characters' });
      if (!auth.validNick(nick)) return send(res, 400, { error: 'nickname: 2-24 characters' });
      if (!auth.validImageURL(pfp, PFP_MAX)) return send(res, 400, { error: 'profile picture required (photo, small file)' });
      var id = uid();
      // Claim indexes BEFORE writing the user so a taken name/email can
      // never produce a half-written account (loser gets a clean 409).
      if (!(await s.claimName(username.toLowerCase(), id))) {
        return send(res, 409, { error: 'username already taken' });
      }
      if (!(await s.claimEmail(email.toLowerCase(), id))) {
        await s.releaseName(username.toLowerCase());
        return send(res, 409, { error: 'email already registered' });
      }
      var user = { uid: id, username: username, email: email,
        passHash: auth.hashPassword(password), role: role, nick: nick,
        pfp: pfp, verified: 'unverified', tokenVersion: 0,
        createdAt: Date.now() };
      try {
        await s.setUser(user);
        await s.setDisplay(id, { nick: nick, v: 0 });
      } catch (e) {
        // Storage failure must never leave orphaned username/email claims.
        try { await s.releaseName(username.toLowerCase()); } catch (e2) {}
        try { await s.releaseEmail(email.toLowerCase()); } catch (e3) {}
        throw e;
      }
      return send(res, 200, { ok: true, token: mintUserToken(user), user: privateProfile(user) });
    }

    // ---- login (username OR email + password) ----
    if (action === 'login') {
      if (await loginLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var ident = String(body.id == null ? '' : body.id).trim();
      var pw = String(body.password == null ? '' : body.password);
      if (!ident || !pw) return send(res, 400, { error: 'username/email and password required' });
      var found = null;
      var byName = await s.uidByName(ident.toLowerCase());
      if (byName) found = await s.getUser(byName);
      if (!found) {
        var byEmail = await s.uidByEmail(ident.toLowerCase());
        if (byEmail) found = await s.getUser(byEmail);
      }
      if (found && found.deleted) found = null;
      var pwOk = found
        ? auth.verifyPassword(pw, found.passHash)
        : auth.verifyPassword(pw, DUMMY_HASH);
      if (!found || !pwOk) {
        // Same message either way: no username/email existence oracle.
        return send(res, 401, { error: 'wrong username/email or password' });
      }
      return send(res, 200, { ok: true, token: mintUserToken(found), user: privateProfile(found) });
    }

    // ---- everything below needs a user session ----
    var sess = auth.userFromReq(req);
    if (!sess) return send(res, 401, { error: 'login required' });
    var self = await s.getUser(sess.uid);
    if (!self) return send(res, 401, { error: 'account gone' });
    if (!auth.tokenMatches(sess, self)) return send(res, 401, { error: 'session expired; log in again' });

    // ---- probe link token (10 min; client attaches it to share POSTs so
    // the server can stamp uid+nick onto that account's rows only) ----
    if (action === 'link') {
      return send(res, 200, { ok: true, link: auth.jwtSign({ uid: self.uid, link: 1,
        tv: Number(self.tokenVersion) || 0 }, 600) });
    }

    // ---- logout (revokes every JWT issued for this account) ----
    if (action === 'logout') {
      self.tokenVersion = (Number(self.tokenVersion) || 0) + 1;
      await s.setUser(self);
      return send(res, 200, { ok: true });
    }

    // ---- update profile (nickname, email, PFP; verification docs live
    // under /api/verify, password under action password) ----
    if (action === 'update') {
      var changed = false;
      if (body.nick != null) {
        var nn = auth.cleanNick(body.nick);
        if (!auth.validNick(nn)) return send(res, 400, { error: 'nickname: 2-24 characters' });
        self.nick = nn; changed = true;
      }
      if (body.email != null) {
        var ne = String(body.email).trim();
        if (!auth.validEmail(ne)) return send(res, 400, { error: 'valid email required' });
        if (ne.toLowerCase() !== String(self.email).toLowerCase()) {
          if (!(await s.claimEmail(ne.toLowerCase(), self.uid))) {
            return send(res, 409, { error: 'email already registered' });
          }
          await s.releaseEmail(String(self.email).toLowerCase());
          self.email = ne; changed = true;
        }
      }
      if (body.pfp != null) {
        if (!auth.validImageURL(body.pfp, PFP_MAX)) return send(res, 400, { error: 'profile picture too big or not an image' });
        self.pfp = body.pfp; changed = true;
      }
      if (changed) {
        await s.setUser(self);
        await s.setDisplay(self.uid, { nick: self.nick, v: self.verified === 'approved' ? 1 : 0 });
      }
      return send(res, 200, { ok: true, user: privateProfile(self), token: mintUserToken(self) });
    }

    // ---- change password (current password required) ----
    if (action === 'password') {
      if (await passwordLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var cur = String(body.current == null ? '' : body.current);
      var next = String(body.next == null ? '' : body.next);
      if (!auth.verifyPassword(cur, self.passHash)) return send(res, 401, { error: 'current password is wrong' });
      if (next.length < 8) return send(res, 400, { error: 'new password: at least 8 characters' });
      self.passHash = auth.hashPassword(next);
      // Revoke every older JWT immediately; the caller gets a fresh token
      // minted with the incremented version so this session continues.
      self.tokenVersion = (Number(self.tokenVersion) || 0) + 1;
      await s.setUser(self);
      return send(res, 200, { ok: true, token: mintUserToken(self), user: privateProfile(self) });
    }

    // ---- delete account (password required; removes profile, indexes,
    // display row, verification + documents). Probes already
    // shared decay on their own within 90 s and were never linked by name.
    if (action === 'delete-account') {
      if (await deleteLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var dpw = String(body.password == null ? '' : body.password);
      if (!auth.verifyPassword(dpw, self.passHash)) return send(res, 401, { error: 'password is wrong' });
      await s.releaseName(String(self.username).toLowerCase());
      await s.releaseEmail(String(self.email).toLowerCase());
      await s.setDisplay(self.uid, { nick: '', v: 0, gone: 1 });
      await db.verifs().forget(self.uid);
      self.username = 'deleted'; self.email = 'deleted'; self.nick = 'deleted';
      self.pfp = ''; self.passHash = 'deleted';
      self.verified = 'rejected';
      self.deleted = true;
      self.tokenVersion = (Number(self.tokenVersion) || 0) + 1;
      await s.setUser(self);
      return send(res, 200, { ok: true });
    }

    return send(res, 400, { error: 'unknown action' });
  };
  h.store = s;
  var wrapped = utils.withErrorHandling(h);
  wrapped.store = s;
  return wrapped;
}

var handler = createHandler(store);
module.exports = handler;
module.exports.createHandler = createHandler;
module.exports.MemoryUserStore = db.MemoryUsers;
module.exports.RedisUserStore = db.RedisUsers;
module.exports.publicProfile = publicProfile;
