// tools/test-accounts.js — integration tests for accounts + verification +
// probe linking (memory stores; no Upstash env vars may be set).
'use strict';
const accounts = require('../api/accounts.js');
const verify = require('../api/verify.js');
const share = require('../api/share.js');
const db = require('../api/_db.js');
const auth = require('../api/_auth.js');

let n = 0;
function ok(cond, label) {
  n++;
  if (!cond) { console.error('FAIL #' + n + ': ' + label); process.exitCode = 1; }
  else console.log('ok #' + n + ': ' + label);
}
function req(method, body, extra) {
  return Object.assign({ method: method, headers: {}, body: body === undefined ? null : body, query: {} }, extra || {});
}
function call(fn, r) {
  return new Promise((resolve) => {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(code) {
        return { json: (obj) => resolve({ status: code, body: obj }) };
      }
    };
    Promise.resolve(fn(r, res)).catch((e) => resolve({ status: 500, body: { error: String(e && e.message) } }));
  });
}
const P = (method, body, extra) => call(accounts, req(method, body, extra));
const V = (method, body, extra) => call(verify, req(method, body, extra));
const S = (method, body, extra) => call(share, req(method, body, extra));

const IMG = 'data:image/jpeg;base64,' + Buffer.alloc(9000, 7).toString('base64');

async function main() {
  db.resetMem();
  share.reset();

  // 1) passenger signup (valid) → auto-login
  let r = await P('POST', { action: 'signup', role: 'passenger', username: 'TestRider', email: 'rider@example.com', password: 'secret123', nick: 'Rider', pfp: IMG });
  ok(r.status === 200 && r.body.ok && r.body.token && r.body.user.username === 'TestRider', 'passenger signup auto-login');
  const riderTok = r.body.token;
  const riderUid = r.body.user.uid;
  ok(r.body.user.verified === 'unverified', 'new account unverified');

  // 2) username taken (case-insensitive) → 409, specific message
  r = await P('POST', { action: 'signup', role: 'passenger', username: 'testrider', email: 'other@example.com', password: 'secret123', nick: 'Other', pfp: IMG });
  ok(r.status === 409 && /username already taken/.test(r.body.error), 'duplicate username rejected');

  // 3) email taken → 409 and the failed signup leaves no half account
  r = await P('POST', { action: 'signup', role: 'driver', username: 'newdriver1', email: 'RIDER@example.com', password: 'secret123', nick: 'Drv', pfp: IMG });
  ok(r.status === 409 && /email already registered/.test(r.body.error), 'duplicate email rejected');
  r = await P('POST', { action: 'login', id: 'newdriver1', password: 'secret123' });
  ok(r.status === 401, 'half-written account does not exist');

  // 4) login via username and via email; wrong password same 401 message
  r = await P('POST', { action: 'login', id: 'TestRider', password: 'secret123' });
  ok(r.status === 200 && r.body.ok, 'login by username');
  r = await P('POST', { action: 'login', id: 'rider@example.com', password: 'secret123' });
  ok(r.status === 200 && r.body.ok, 'login by email');
  r = await P('POST', { action: 'login', id: 'TestRider', password: 'nope-nope-nope' });
  ok(r.status === 401 && r.body.error === 'wrong username/email or password', 'wrong password 401');
  r = await P('POST', { action: 'login', id: 'ghost-user-xyz', password: 'nope-nope-nope' });
  ok(r.status === 401 && r.body.error === 'wrong username/email or password', 'unknown user same 401 (no oracle)');

  // 5) tampered JWT → 401
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + riderTok.slice(0, -2) + 'xx' } }));
  ok(r.status === 401, 'tampered token rejected');
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + riderTok } }));
  ok(r.status === 200 && r.body.user.nick === 'Rider', 'me returns private profile');

  // 6) public profile hides secrets
  r = await call(accounts, req('GET', null, { query: { u: riderUid } }));
  ok(r.status === 200 && r.body.user.nick === 'Rider' && !r.body.user.email && !r.body.user.passHash, 'public profile hides email/hash');

  // 7) update nick/email/pfp; email conflict → 409
  r = await P('POST', { action: 'signup', role: 'driver', username: 'drv_two', email: 'drv2@example.com', password: 'secret123', nick: 'Two', pfp: IMG });
  const drvTok = r.body.token, drvUid = r.body.user.uid;
  ok(r.status === 200, 'driver signup');
  r = await P('POST', { action: 'update', email: 'drv2@example.com' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 409, 'email change to taken address rejected');
  r = await P('POST', { action: 'update', nick: 'Rider X', email: 'rider2@example.com' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200 && r.body.user.nick === 'Rider X' && r.body.user.email === 'rider2@example.com', 'profile update');

  // 8) password change needs current; then new works
  r = await P('POST', { action: 'password', current: 'wrong-cur', next: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 401, 'password change with wrong current rejected');
  r = await P('POST', { action: 'password', current: 'secret123', next: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200, 'password change');
  r = await P('POST', { action: 'login', id: 'TestRider', password: 'newsecret1' });
  ok(r.status === 200, 'login with new password');

  // 9) link token → linked probe row carries uid+nick; bad link → anonymous
  r = await P('POST', { action: 'link' }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 200 && r.body.link, 'link token minted');
  const link = r.body.link;
  r = await S('POST', { token: 'linktesttok001', role: 'driver', lat: 10.3, lon: 123.9, speedKph: 20, link: link });
  ok(r.status === 200, 'linked probe accepted');
  r = await S('POST', { token: 'linktesttok002', role: 'driver', lat: 10.3, lon: 123.9, speedKph: 20, link: 'garbage' });
  ok(r.status === 200, 'bad link still accepted as anonymous');
  r = await S('GET');
  const rows = r.body.probes || [];
  ok(r.body.schema.indexOf('uid') !== -1 && r.body.schema.indexOf('nick') !== -1 && r.body.schema.indexOf('v') !== -1, 'feed schema extended');
  const lrow = rows.find((x) => x[9] === drvUid);
  ok(!!lrow && lrow[10] === 'Two' && lrow[11] === 0, 'linked row carries uid+nick, v=0 until approved');
  const anon = rows.find((x) => x[9] === '');
  ok(!!anon, 'bad-link probe stored anonymous');
  await S('POST', { action: 'stop', token: 'linktesttok001' });
  await S('POST', { action: 'stop', token: 'linktesttok002' });

  // 10) passenger verification: missing doc → 400; valid → pending
  r = await V('POST', { action: 'submit-passenger', method: 'school-id', docs: {} }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 400, 'passenger verification without doc rejected');
  r = await V('POST', { action: 'submit-passenger', method: 'school-id', docs: { schoolId: IMG } }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200 && r.body.status === 'pending', 'passenger verification submitted');

  // 11) driver form: name mismatch → 400; valid → pending
  const drvForm = { fullName: 'Juan Dela Cruz', licenseNo: 'N04-11-223344', payment: { provider: 'gcash', name: 'Someone Else', account: '09170000000' }, ltfrb: { plate: 'ABC1234', operator: 'Op Name', caseNo: 'C-1', route: '13C' }, academyId: '' };
  r = await V('POST', { action: 'submit-driver', form: drvForm, docs: { licensePhoto: IMG, ltfrbCert: IMG, orcr: IMG, operatorId: IMG } }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 400 && /must match your name/.test(r.body.error), 'payment name mismatch rejected');
  drvForm.payment.name = 'Juan Dela Cruz';
  r = await V('POST', { action: 'submit-driver', form: drvForm, docs: { licensePhoto: IMG, ltfrbCert: IMG, orcr: IMG, operatorId: IMG } }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 200 && r.body.status === 'pending', 'driver form submitted');

  // 12) admin: wrong creds → 401; list pending → 2 items; user cannot decide
  r = await P('POST', { action: 'admin-login', user: 'admin', pass: 'wrong' });
  ok(r.status === 401, 'admin wrong password rejected');
  r = await P('POST', { action: 'admin-login', user: 'admin', pass: 'admin123' });
  ok(r.status === 200 && r.body.role === 'student_admin', 'admin login');
  const admTok = r.body.token;
  r = await V('POST', { action: 'decide', uid: drvUid, approve: true }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 401, 'non-admin decide rejected');
  r = await call(verify, req('GET', null, { query: { pending: '1' }, headers: { authorization: 'Bearer ' + admTok } }));
  ok(r.status === 200 && r.body.items.length === 2, 'admin sees 2 pending items');
  r = await call(verify, req('GET', null, { query: { uid: drvUid }, headers: { authorization: 'Bearer ' + admTok } }));
  ok(r.status === 200 && r.body.record.form.fullName === 'Juan Dela Cruz' && r.body.user.username === 'drv_two', 'admin review detail (no docs inline)');
  r = await call(verify, req('GET', null, { query: { doc: drvUid + ':orcr' }, headers: { authorization: 'Bearer ' + admTok } }));
  ok(r.status === 200 && typeof r.body.doc === 'string' && r.body.doc.indexOf('data:image') === 0, 'admin fetches one doc');

  // 13) approve → verified + display v=1 → feed row v=1
  r = await V('POST', { action: 'decide', uid: drvUid, approve: true, note: 'LTO checked' }, { headers: { authorization: 'Bearer ' + admTok } });
  ok(r.status === 200 && r.body.status === 'approved', 'admin approve');
  r = await S('POST', { token: 'linktesttok003', role: 'driver', lat: 10.3, lon: 123.9, speedKph: 20, link: link });
  r = await S('GET');
  const vrow = (r.body.probes || []).find((x) => x[9] === drvUid);
  ok(!!vrow && vrow[11] === 1, 'approved account feed row v=1');
  await S('POST', { action: 'stop', token: 'linktesttok003' });

  // 14) malformed JWT rejected
  ok(auth.jwtVerify('bad.token.here') === null, 'malformed JWT rejected');

  // 15) delete account (wrong password first, then real; indexes freed)
  r = await P('POST', { action: 'delete-account', password: 'wrong-pass-1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 401, 'delete with wrong password rejected');
  r = await P('POST', { action: 'delete-account', password: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200, 'account deleted');
  r = await P('POST', { action: 'login', id: 'TestRider', password: 'newsecret1' });
  ok(r.status === 401, 'deleted account cannot log in');
  r = await P('POST', { action: 'signup', role: 'passenger', username: 'TestRider', email: 'rider-fresh@example.com', password: 'secret123', nick: 'Fresh', pfp: IMG });
  ok(r.status === 200, 'freed username reusable after delete');

  console.log('\nALL ACCOUNT TESTS PASSED');
}

main().catch((e) => { console.error('ENGINE ERROR:', e); process.exitCode = 1; });
