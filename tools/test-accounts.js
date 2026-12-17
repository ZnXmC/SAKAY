// tools/test-accounts.js — integration tests for accounts + verification +
// probe linking (memory stores; no Upstash env vars may be set).
'use strict';
const accounts = require('../api/accounts.js');
const verify = require('../api/verify.js');
const share = require('../api/share.js');
const drivers = require('../api/drivers.js');
const db = require('../api/_db.js');
const auth = require('../api/_auth.js');
const utils = require('../api/_utils.js');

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
const D = (method, body, extra) => call(drivers, req(method, body, extra));

const IMG = 'data:image/jpeg;base64,' + Buffer.alloc(9000, 7).toString('base64');

async function main() {
  db.resetMem();
  share.reset();

  // 1) passenger signup (valid) → auto-login
  let r = await P('POST', { action: 'signup', role: 'passenger', username: 'TestRider', email: 'rider@example.com', password: 'secret123', nick: 'Rider', pfp: IMG });
  ok(r.status === 200 && r.body.ok && r.body.token && r.body.user.username === 'TestRider', 'passenger signup auto-login');
  const riderTok0 = r.body.token;
  let riderTok = riderTok0;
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

  // 8) password change needs current; then new works; old JWTs are revoked
  r = await P('POST', { action: 'password', current: 'wrong-cur', next: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 401, 'password change with wrong current rejected');
  const prePwTok = riderTok;
  r = await P('POST', { action: 'password', current: 'secret123', next: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200 && r.body.token, 'password change returns fresh token');
  riderTok = r.body.token;
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + prePwTok } }));
  ok(r.status === 401, 'token issued before password change is revoked');
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + riderTok } }));
  ok(r.status === 200, 'fresh token after password change works');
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

  // 13b) pending driver registrations are protected from anonymous overwrite
  r = await D('POST', { name: 'First Driver', plate: 'PEND 123', phone: '09170000001' });
  ok(r.status === 200 && r.body.status === 'pending', 'anonymous driver registration starts pending');
  r = await D('POST', { name: 'Attacker Name', plate: 'PEND 123', phone: '09170000002' });
  ok(r.status === 409 && r.body.status === 'pending', 'anonymous overwrite of pending plate rejected (409)');
  r = await D('POST', { name: 'Own Driver', plate: 'OWN 456', phone: '09170000003' }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 200 && r.body.status === 'pending', 'authenticated driver registration starts pending');
  r = await D('POST', { name: 'Anon Hijack', plate: 'OWN 456', phone: '09170000004' });
  ok(r.status === 409, 'anonymous cannot overwrite authenticated submitter pending plate');
  const preLogoutDrvTok = drvTok;
  r = await D('POST', { name: 'Own Driver Two', plate: 'OWN 456', phone: '09170000005' }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 200 && r.body.status === 'pending', 'original submitter may update own pending plate');
  r = await D('POST', { action: 'approve', plate: 'OWN 456' }, { headers: { authorization: 'Bearer ' + admTok } });
  ok(r.status === 200 && r.body.status === 'verified', 'admin JWT can approve driver');
  r = await D('GET', null, { headers: { authorization: 'Bearer ' + admTok } });
  const pendRow = (r.body.drivers || []).find((d) => d.plate === 'PEND123');
  ok(pendRow && pendRow.name === 'First Driver', 'pending plate record unchanged after rejected overwrite');

  // 13c) logout revokes user JWT immediately; old token cannot reuse ownership
  r = await P('POST', { action: 'logout' }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 200, 'user logout succeeds');
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + drvTok } }));
  ok(r.status === 401, 'token issued before logout is revoked');
  r = await D('POST', { name: 'Post Logout', plate: 'OWN 456', phone: '09170000006' }, { headers: { authorization: 'Bearer ' + drvTok } });
  ok(r.status === 409, 'revoked submitter token cannot overwrite pending plate');
  r = await P('POST', { action: 'login', id: 'drv_two', password: 'secret123' });
  ok(r.status === 200 && r.body.token, 'login again issues a new valid token');
  const drvTokFresh = r.body.token;
  ok(drvTokFresh !== preLogoutDrvTok, 'new login token differs from revoked token');

  // 13d) admin logout revokes admin JWTs for verify + drivers APIs
  r = await P('POST', { action: 'admin-logout' }, { headers: { authorization: 'Bearer ' + admTok } });
  ok(r.status === 200, 'admin logout succeeds');
  r = await call(verify, req('GET', null, { query: { pending: '1' }, headers: { authorization: 'Bearer ' + admTok } }));
  ok(r.status === 401, 'admin token revoked on verify API after logout');
  r = await D('GET', null, { headers: { authorization: 'Bearer ' + admTok } });
  ok(r.status === 401, 'admin token revoked on drivers API after logout');
  r = await P('POST', { action: 'admin-login', user: 'admin', pass: 'admin123' });
  ok(r.status === 200 && r.body.token, 'admin can log in again after logout');

  // 14) malformed JWT rejected
  ok(auth.jwtVerify('bad.token.here') === null, 'malformed JWT rejected');

  // 15) delete account (wrong password first, then real; indexes freed; token revoked)
  r = await P('POST', { action: 'delete-account', password: 'wrong-pass-1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 401, 'delete with wrong password rejected');
  const preDeleteTok = riderTok;
  r = await P('POST', { action: 'delete-account', password: 'newsecret1' }, { headers: { authorization: 'Bearer ' + riderTok } });
  ok(r.status === 200, 'account deleted');
  r = await call(accounts, req('GET', null, { query: { me: '1' }, headers: { authorization: 'Bearer ' + preDeleteTok } }));
  ok(r.status === 401, 'token issued before delete is revoked');
  r = await P('POST', { action: 'login', id: 'TestRider', password: 'newsecret1' });
  ok(r.status === 401, 'deleted account cannot log in');
  r = await P('POST', { action: 'signup', role: 'passenger', username: 'TestRider', email: 'rider-fresh@example.com', password: 'secret123', nick: 'Fresh', pfp: IMG });
  ok(r.status === 200, 'freed username reusable after delete');

  // 16) production fail-closed: missing SAKAY_* secrets return generic 503
  const cp = require('child_process');
  const path = require('path');
  const failScript =
    "const accounts=require('./api/accounts.js');" +
    "const drivers=require('./api/drivers.js');" +
    "const verify=require('./api/verify.js');" +
    "const auth=require('./api/_auth.js');" +
    "function call(fn,method,body,query){return new Promise(function(resolve){" +
      "const res={headers:{},setHeader:function(k,v){this.headers[k]=v;}," +
      "status:function(c){return {json:function(o){resolve({status:c,body:o});},end:function(){resolve({status:c});}};}};" +
      "Promise.resolve(fn({method:method,body:body===undefined?null:body,headers:{},query:query||{}},res))" +
      ".catch(function(e){resolve({status:500,body:{error:String(e&&e.message)}});});" +
    "});}" +
    "(async function(){var out={authReady:auth.AUTH_READY,configError:auth.CONFIG_ERROR,jwtSecret:auth.JWT_SECRET,adminPin:auth.ADMIN_PIN," +
    "adminLogin:await call(accounts,'POST',{action:'admin-login',user:'admin',pass:'admin123'})," +
    "devLogin:await call(accounts,'POST',{action:'login',id:'admin',password:'admin123'})," +
    "driversGet:await call(drivers,'GET'),verifyGet:await call(verify,'GET',null,{pending:'1'})};" +
    "process.stdout.write(JSON.stringify(out));})();";
  function cleanProdEnv(flag) {
    const env = {};
    for (const k of Object.keys(process.env)) {
      if (/^(SAKAY_|UPSTASH_|VERCEL_ENV$|NODE_ENV$)/.test(k)) continue;
      env[k] = process.env[k];
    }
    if (flag === 'vercel') env.VERCEL_ENV = 'production';
    else env.NODE_ENV = 'production';
    return env;
  }
  for (const flag of ['vercel', 'node']) {
    const sp = cp.spawnSync(process.execPath, ['-e', failScript], {
      cwd: path.join(__dirname, '..'), env: cleanProdEnv(flag), encoding: 'utf8'
    });
    let out = null;
    try { out = JSON.parse(sp.stdout); } catch (e) { out = null; }
    ok(!!out && out.authReady === false, flag + ': auth not ready when production secrets are missing');
    ok(!!out && /SAKAY_JWT_SECRET/.test(out.configError) && /SAKAY_ADMIN_PIN/.test(out.configError), flag + ': config error names missing secrets');
    ok(!!out && out.jwtSecret === '' && out.adminPin === '', flag + ': no dev JWT secret or default PIN in production');
    ok(!!out && out.adminLogin.status === 503 && out.adminLogin.body.error === 'service unavailable', flag + ': admin-login returns generic 503');
    ok(!!out && out.devLogin.status === 503 && out.driversGet.status === 503 && out.verifyGet.status === 503, flag + ': accounts/drivers/verify fail closed with 503');
    ok(!!out && !/admin123|sakay-dev-only-secret|1234/.test(JSON.stringify(out)), flag + ': no fallback secrets leaked in response');
  }

  // 17) Redis-backed rate limiter uses atomic INCR+EXPIRE; Redis outage falls back to memory
  const prevFetch = global.fetch;
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  try {
    process.env.UPSTASH_REDIS_REST_URL = 'https://mock-upstash.invalid';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
    const counts = new Map();
    const seen = [];
    global.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      seen.push({ url: String(url), body });
      const results = body.map((cmd) => {
        if (cmd[0] === 'INCR') {
          const n = (counts.get(cmd[1]) || 0) + 1;
          counts.set(cmd[1], n);
          return { result: n };
        }
        if (cmd[0] === 'EXPIRE') return { result: 1 };
        return { result: null };
      });
      return { ok: true, status: 200, json: async () => results };
    };
    const rl = utils.makeRateLimiter(2, 'unit-' + Date.now());
    const rq = { headers: { 'x-forwarded-for': '203.0.113.9' } };
    const a1 = await rl(rq), a2 = await rl(rq), a3 = await rl(rq);
    ok(a1 === false && a2 === false && a3 === true, 'redis limiter allows up to max then throttles');
    const firstCall = seen[0];
    ok(/\/pipeline$/.test(firstCall.url), 'redis limiter uses Upstash /pipeline endpoint');
    const incr = firstCall.body.find((c) => c[0] === 'INCR');
    const expire = firstCall.body.find((c) => c[0] === 'EXPIRE');
    ok(!!incr && /^sakay:rl:unit-/.test(incr[1]) && incr[1].indexOf('203.0.113.9') !== -1, 'redis limiter keys by bucket + IP + window');
    ok(!!expire && expire[1] === incr[1] && String(expire[2]) === '90', 'redis limiter sets TTL with EXPIRE');
    // Outage: pipeline request throws -> per-instance memory fallback still works.
    global.fetch = async () => { throw new Error('redis down'); };
    const rl2 = utils.makeRateLimiter(1, 'unit-fallback-' + Date.now());
    const b1 = await rl2(rq), b2 = await rl2(rq);
    ok(b1 === false && b2 === true, 'redis outage falls back to in-memory limiter');
  } finally {
    global.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevTok === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
  }

  console.log('\nALL ACCOUNT TESTS PASSED');
}

main().catch((e) => { console.error('ENGINE ERROR:', e); process.exitCode = 1; });
