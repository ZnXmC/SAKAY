// api/verify.js — Sakay Cebu · verification forms + admin review.
//
// One form per role, stored server-side for admin review:
//   DRIVER: full name (= license), license number + photocopy, payment
//     account (GCash/bank, name must match driver name), LTFRB cert
//     (plate, operator, case number, route), OR/CR image, operator ID
//     with signatures, CPC decision (optional), Academy ID (optional).
//   PASSENGER: school ID photo OR government ID photo OR portal check
//     (student ID number + date of birth).
//
// Admin auth: Bearer admin JWT from /api/accounts admin-login.
'use strict';

var auth = require('./_auth.js');
var db = require('./_db.js');
var utils = require('./_utils.js');

var DOC_MAX = 256 * 1024;   // per-document data URL cap (downscaled client-side)
var rateLimited = utils.makeRateLimiter(30, 'verify');

function send(res, status, obj) {
  return utils.sendJson(res, status, obj);
}
function sstr(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 120); }
function needDoc(docs, key) {
  var d = docs ? docs[key] : null;
  if (!auth.validImageURL(d, DOC_MAX)) return 'document ' + key + ' required (photo, small file)';
  return null;
}

function createHandler(users, verifs) {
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
    var q = req.query || {};

    // ---------- admin reads ----------
    if (req.method === 'GET') {
      var admin = await auth.adminTokenFromReq(req, users);
      if (!admin) return send(res, 401, { error: 'admin login required' });
      if (q.pending === '1' || q.pending === 1 || q.all === '1' || q.all === 1) {
        var all = await verifs.all();
        var list = [];
        var uids = Object.keys(all);
        for (var i = 0; i < uids.length; i++) {
          var rec = all[uids[i]];
          if ((q.all === '1' || q.all === 1) || rec.status === 'pending') {
            var u = await users.getUser(uids[i]);
            list.push({ uid: uids[i], kind: rec.kind, status: rec.status,
              nick: u ? u.nick : '', role: u ? u.role : '',
              verified: u ? u.verified : '',
              docKeys: rec.docKeys || [], updatedAt: rec.updatedAt || 0 });
          }
        }
        list.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
        return send(res, 200, { ok: true, items: list });
      }
      if (q.uid) {
        var one = await verifs.get(String(q.uid).slice(0, 40));
        if (!one) return send(res, 404, { error: 'no verification found' });
        var usr = await users.getUser(one.uid);
        // Form text goes to the admin; doc IMAGES are fetched one at a
        // time via ?doc= so the review list stays light.
        return send(res, 200, { ok: true, record: one,
          user: usr ? { uid: usr.uid, nick: usr.nick, username: usr.username, email: usr.email,
            role: usr.role, verified: usr.verified } : null });
      }
      if (q.doc) {
        var dv = await verifs.getDoc(String(q.doc).slice(0, 80));
        if (!dv) return send(res, 404, { error: 'document not found' });
        return send(res, 200, { ok: true, doc: dv });
      }
      return send(res, 400, { error: 'unknown query' });
    }

    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'body required' });
    var action = body.action;
    var sess = auth.userFromReq(req);
    var adm = await auth.adminTokenFromReq(req, users);

    // ---------- user: submit driver form ----------
    if (action === 'submit-driver') {
      if (!sess || sess.role !== 'driver') return send(res, 401, { error: 'driver login required' });
      if (await rateLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var me = await users.getUser(sess.uid);
      if (!me || !auth.tokenMatches(sess, me)) return send(res, 401, { error: 'account gone' });
      var f = (body.form && typeof body.form === 'object') ? body.form : {};
      var docs = (body.docs && typeof body.docs === 'object') ? body.docs : {};
      var fullName = sstr(f.fullName, 80);
      var licenseNo = sstr(f.licenseNo, 30).toUpperCase().replace(/[^A-Z0-9-]/g, '');
      var pay = f.payment || {};
      var payName = sstr(pay.name, 80);
      var payNo = sstr(pay.account, 40);
      var lt = f.ltfrb || {};
      if (fullName.length < 2) return send(res, 400, { error: 'full name must match your license' });
      if (licenseNo.length < 5) return send(res, 400, { error: 'valid license number required' });
      if (pay.provider !== 'gcash' && pay.provider !== 'bank') return send(res, 400, { error: 'payment: GCash or bank' });
      if (payName.length < 2 || payNo.length < 4) return send(res, 400, { error: 'payment account name + number required' });
      if (payName.toLowerCase() !== fullName.toLowerCase()) {
        return send(res, 400, { error: 'payment account name must match your name' });
      }
      var plate = sstr(lt.plate, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (plate.length < 4) return send(res, 400, { error: 'PUV plate number required' });
      if (sstr(lt.operator, 80).length < 2) return send(res, 400, { error: 'operator name required' });
      if (sstr(lt.caseNo, 40).length < 2) return send(res, 400, { error: 'case number required' });
      if (sstr(lt.route, 40).length < 1) return send(res, 400, { error: 'route required' });
      var derr = needDoc(docs, 'licensePhoto') || needDoc(docs, 'ltfrbCert') ||
        needDoc(docs, 'orcr') || needDoc(docs, 'operatorId');
      if (derr) return send(res, 400, { error: derr });
      if (docs.cpcDecision != null && !auth.validImageURL(docs.cpcDecision, DOC_MAX)) {
        return send(res, 400, { error: 'CPC decision photo invalid' });
      }
      var rec = await verifs.get(me.uid);
      var history = (rec && rec.history) || [];
      history.push({ at: Date.now(), by: 'user', ev: 'submitted driver form' });
      var docKeys = ['licensePhoto', 'ltfrbCert', 'orcr', 'operatorId'];
      if (docs.cpcDecision) docKeys.push('cpcDecision');
      for (var di = 0; di < docKeys.length; di++) {
        await verifs.setDoc(me.uid + ':' + docKeys[di], docs[docKeys[di]]);
      }
      await verifs.set(me.uid, { uid: me.uid, kind: 'driver', status: 'pending',
        form: { fullName: fullName, licenseNo: licenseNo,
          payment: { provider: pay.provider, name: payName, account: payNo },
          ltfrb: { plate: plate, operator: sstr(lt.operator, 80), caseNo: sstr(lt.caseNo, 40), route: sstr(lt.route, 40) },
          academyId: sstr(f.academyId, 30) },
        docKeys: docKeys, note: '', history: history.slice(-20),
        createdAt: rec ? rec.createdAt : Date.now(), updatedAt: Date.now() });
      me.verified = 'pending';
      await users.setUser(me);
      await users.setDisplay(me.uid, { nick: me.nick, v: 0 });
      return send(res, 200, { ok: true, status: 'pending' });
    }

    // ---------- user: submit passenger verification ----------
    if (action === 'submit-passenger') {
      if (!sess || sess.role !== 'passenger') return send(res, 401, { error: 'passenger login required' });
      if (await rateLimited(req)) return send(res, 429, { error: 'too many attempts; slow down' });
      var pm = await users.getUser(sess.uid);
      if (!pm || !auth.tokenMatches(sess, pm)) return send(res, 401, { error: 'account gone' });
      var method = body.method;
      var pdocs = (body.docs && typeof body.docs === 'object') ? body.docs : {};
      var payload = (body.payload && typeof body.payload === 'object') ? body.payload : {};
      var form, keys = [];
      if (method === 'school-id') {
        var e1 = needDoc(pdocs, 'schoolId');
        if (e1) return send(res, 400, { error: e1 });
        form = { method: 'school-id' }; keys = ['schoolId'];
      } else if (method === 'gov-id') {
        var e2 = needDoc(pdocs, 'govId');
        if (e2) return send(res, 400, { error: e2 });
        form = { method: 'gov-id' }; keys = ['govId'];
      } else if (method === 'portal') {
        var sid = sstr(payload.studentId, 30);
        var dob = sstr(payload.dob, 10);
        if (sid.length < 3) return send(res, 400, { error: 'student ID number required' });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || isNaN(new Date(dob + 'T00:00:00Z').getTime())) {
          return send(res, 400, { error: 'date of birth must be YYYY-MM-DD' });
        }
        form = { method: 'portal', studentId: sid, dob: dob };
      } else {
        return send(res, 400, { error: 'method must be school-id, gov-id or portal' });
      }
      var prec = await verifs.get(pm.uid);
      var phist = (prec && prec.history) || [];
      phist.push({ at: Date.now(), by: 'user', ev: 'submitted passenger verification' });
      for (var pi = 0; pi < keys.length; pi++) {
        await verifs.setDoc(pm.uid + ':' + keys[pi], pdocs[keys[pi]]);
      }
      await verifs.set(pm.uid, { uid: pm.uid, kind: 'passenger', status: 'pending',
        form: form, docKeys: keys, note: '', history: phist.slice(-20),
        createdAt: prec ? prec.createdAt : Date.now(), updatedAt: Date.now() });
      pm.verified = 'pending';
      await users.setUser(pm);
      await users.setDisplay(pm.uid, { nick: pm.nick, v: 0 });
      return send(res, 200, { ok: true, status: 'pending' });
    }

    // ---------- admin: approve / reject ----------
    if (action === 'decide') {
      if (!adm) return send(res, 401, { error: 'admin login required' });
      var target = await users.getUser(String(body.uid || '').slice(0, 40));
      if (!target) return send(res, 404, { error: 'account not found' });
      var rec2 = await verifs.get(target.uid);
      var approve = body.approve === true;
      var note = sstr(body.note, 200);
      if (rec2) {
        rec2.status = approve ? 'approved' : 'rejected';
        rec2.note = note; rec2.updatedAt = Date.now();
        rec2.history = (rec2.history || []).concat([{ at: Date.now(), by: 'admin', ev: approve ? 'approved' : 'rejected' }]).slice(-20);
        await verifs.set(target.uid, rec2);
      }
      target.verified = approve ? 'approved' : 'rejected';
      await users.setUser(target);
      await users.setDisplay(target.uid, { nick: target.nick, v: approve ? 1 : 0 });
      return send(res, 200, { ok: true, status: target.verified });
    }

    return send(res, 400, { error: 'unknown action' });
  };
  h.store = verifs;
  var wrapped = utils.withErrorHandling(h);
  wrapped.store = verifs;
  return wrapped;
}

var handler = createHandler(db.users(), db.verifs());
module.exports = handler;
module.exports.createHandler = createHandler;
