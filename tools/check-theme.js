// Static invariant checks for the theme/live-count/scroll-lock round.
var fs = require('fs');
var html = fs.readFileSync('public/index.html', 'utf8');
var app = fs.readFileSync('public/app.js', 'utf8');
var sw = fs.readFileSync('public/sw.js', 'utf8');
var audit = fs.readFileSync('tools/audit/audit.html', 'utf8');
var admin = '';
var drivers = '';
try { admin = fs.readFileSync('public/admin.html', 'utf8'); } catch (e) {}
try { drivers = fs.readFileSync('api/drivers.js', 'utf8'); } catch (e) {}
var fail = 0;
function chk(name, ok) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) fail++;
}

// 1) Boot script present and resolves both explicit + auto
chk('boot script sets data-theme', html.indexOf("document.documentElement.setAttribute('data-theme'") !== -1);
chk('boot script syncs theme-color meta', html.indexOf('m.setAttribute(\'content\', dark ? \'#0b0f16\' : \'#ffffff\')') !== -1);

// 2) Theme seg control in HTML with all three values
var m = html.match(/id="theme-seg"[\s\S]*?<\/div>/);
chk('theme-seg in index.html', !!m);
['auto', 'light', 'dark'].forEach(function (v) {
  chk('  theme-seg data-v="' + v + '"', !!(m && m[0].indexOf('data-v="' + v + '"') !== -1));
});

// 3) audit.html has the same row
chk('theme-seg in audit.html', audit.indexOf('id="theme-seg"') !== -1);

// 4) app.js: hoisted wireSeg/setSeg, applyTheme before wireSeg
chk('wireSeg function decl', /^  function wireSeg\(/m.test(app));
chk('setSeg function decl', /^  function setSeg\(/m.test(app));
var iApply = app.indexOf('  applyTheme();');
var iWire = app.indexOf("wireSeg('theme-seg'");
chk('applyTheme() runs before wireSeg (single tile load)', iApply !== -1 && iWire !== -1 && iApply < iWire);

// 5) Single OSM tile source (no CARTO)
chk('no CARTO dark tile URL', app.indexOf('basemaps.cartocdn.com') === -1);
chk('single OSM tile source', app.indexOf('TILE_LIGHT') !== -1);
chk('setTiles creates single tile layer', app.indexOf('function setTiles(') !== -1);

// 6) Live count fix
chk('live count from state.probes.length', app.indexOf("' sharing now" ) !== -1 && app.indexOf('state.probes.length') !== -1);
chk('no j.live display in postProbe', app.indexOf('j.live + ') === -1);

// 7) Scroll lock
chk('html,body overflow hidden', html.indexOf('html, body { overflow: hidden; }') !== -1);
chk('overscroll-behavior none on body', html.indexOf('overscroll-behavior: none;') !== -1);
chk('contain on inner scrollers', html.indexOf('#vehicle-list, .search-results, .corridor-strip, .settings-rows { overscroll-behavior: contain; }') !== -1);

// 8) Glass
chk('panel backdrop-filter with -webkit prefix', html.indexOf('-webkit-backdrop-filter: blur(var(--blur-panel)) saturate(var(--sat));') !== -1);
chk('solid fallback via @supports not', html.indexOf('@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))') !== -1);

// 9) Dark tokens
chk('dark token block', html.indexOf('html[data-theme="dark"] {') !== -1);

// 10) Dark map CSS filter (no CARTO tiles)
chk('dark tile pane CSS filter', html.indexOf('html[data-theme="dark"] .leaflet-tile-pane') !== -1);
chk('invert hue-rotate filter', html.indexOf('invert(1) hue-rotate(180deg)') !== -1);

// 11) em-dash sweep (visible strings): strip HTML comments, CSS comments,
// and the script/style blocks' non-text parts, then require no em-dash in
// tag text content.
var visRe = />[^<>]*—[^<>]*</;
var htmlVisible = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '');
chk('no em-dash in HTML visible text', !visRe.test(htmlVisible));
chk('no em-dash in JS single-quoted display strings (paused/back-live etc.)',
  !/textContent = '[^']*—/.test(app) && !/hint: '[^']*—/.test(app) && !/'[^']*—[^']*'/.test(app.split("FEED_LABELS")[1] ? app.split("'crowd-cebu':")[1].slice(0, 200) : ""));

// 12) sw.js
// sw version check moved to line 293
chk('no cartocdn in sw', sw.indexOf('basemaps.cartocdn.com') === -1);

// 13) matchMedia listener with try/catch + addListener fallback (old Safari/WebView)
chk('MQL change listener guarded', app.indexOf("matchMedia('(prefers-color-scheme: dark)')") !== -1 && app.indexOf('mql.addListener') !== -1);

// 14) Sheet body wrapper (mobile scroll fix)
chk('sheet-body in index.html', html.indexOf('id="sheet-body"') !== -1);
chk('sheet-body CSS', html.indexOf('.sheet-body') !== -1);

// 15) ROUTES catalog (corridor waypoints)
chk('ROUTES catalog in app.js', app.indexOf('var ROUTES') !== -1);
chk('pointAlongRoute helper', app.indexOf('function pointAlongRoute(') !== -1);
chk('nearestPointOnRoute helper', app.indexOf('function nearestPointOnRoute(') !== -1);

// 16) Offline feed cache
chk('FEED_CACHE_KEY', app.indexOf('sakay-lastfeed-v1') !== -1);
chk('saveFeedCache function', app.indexOf('function saveFeedCache(') !== -1);
chk('loadFeedCache function', app.indexOf('function loadFeedCache(') !== -1);

// 17) Trip plans
chk('PLANS_KEY', app.indexOf('sakay-plans-v1') !== -1);
chk('loadPlans function', app.indexOf('function loadPlans(') !== -1);
chk('addPlan function', app.indexOf('function addPlan(') !== -1);
chk('renderPlans function', app.indexOf('function renderPlans(') !== -1);

// 18) Sort by lastLocationUpdatedAt desc (+ nearest/fastest modes)
chk('sortVehicles function', app.indexOf('function sortVehicles(') !== -1);
chk('default sort is ts desc', app.indexOf('return (b.ts || 0) - (a.ts || 0);') !== -1);
chk('nearest sort mode', app.indexOf("state.sortMode === 'nearest'") !== -1);
chk('fastest sort mode', app.indexOf("state.sortMode === 'fastest'") !== -1);
chk('sortMode state', app.indexOf("sortMode: 'recent'") !== -1);
chk('sort-seg in index.html', html.indexOf('id="sort-seg"') !== -1);
['recent', 'nearest', 'fastest'].forEach(function (v) {
  chk('  sort-seg data-v="' + v + '"', html.indexOf('id="sort-seg"') !== -1 && html.indexOf('data-v="' + v + '"') !== -1);
});
chk('sort-seg in audit.html', audit.indexOf('id="sort-seg"') !== -1);
chk('sort URL param', app.indexOf("q.get('sort')") !== -1);

// 18b) No car icon on Locate buttons (map ETA chips keep the pin marker)
chk('no car icon on locate buttons (app)', app.indexOf('🚗 Locate') === -1);
chk('no car icon on locate buttons (audit)', audit.indexOf('🚗 Locate') === -1);
chk('locate buttons still labelled', app.indexOf('>Locate</button>') !== -1);

// 19) No CARTO preconnect in HTML
chk('no CARTO preconnect', html.indexOf('cartocdn') === -1);

// 20) plan-form HTML present
chk('plan-form in index.html', html.indexOf('id="plan-form"') !== -1);
chk('plan-route free input + datalist', html.indexOf('id="plan-route" class="plan-input" list="plan-route-list"') !== -1 && html.indexOf('id="plan-route-list"') !== -1);
chk('plan direction seg', html.indexOf('id="plan-dir-seg"') !== -1);
chk('plan seats input', html.indexOf('id="plan-seats"') !== -1);
chk('plan notes input', html.indexOf('id="plan-notes"') !== -1);
chk('plan-depart input', html.indexOf('id="plan-depart"') !== -1);
chk('plan-days container', html.indexOf('id="plan-days"') !== -1);
chk('plan storage validated', app.indexOf('function validPlan(') !== -1);
chk('plan route match guarded', app.indexOf("String((p && p.routeCode) || '')") !== -1);
chk('plan lastLoc guarded', app.indexOf('isFinite(p.lastLoc.lat)') !== -1);
chk('traffic corridors on map', app.indexOf('function drawTrafficCorridors(') !== -1);
chk('traffic layer exists', app.indexOf('var trafficLayer') !== -1);
chk('corridor legend hint', app.indexOf('lines on map') !== -1);

// 21) Map actually renders: tile layer is created at boot (regression guard
// for the empty-grey-map outage — setTiles() was defined but never called).
chk('setTiles() invoked at boot', /^\s*setTiles\(\);/m.test(app));
chk('tile layer added to map', app.indexOf('.addTo(map)') !== -1);
chk('overlay layers exist before applyTheme()',
  app.indexOf('var routeLayer') !== -1 && app.indexOf('var routeLayer') < app.indexOf('applyTheme();'));

// 22) Panel flex containment (no overflow mess)
chk('vehicle-list min-height:0', html.indexOf('#vehicle-list { overflow-y: auto; flex: 1; min-height: 0;') !== -1);
chk('sheet-body overflow hidden on desktop', html.indexOf('overflow: hidden;') !== -1);
chk('mobile statusbar single line', html.indexOf('flex-wrap: nowrap;') !== -1);
chk('mobile feed-label ellipsis', html.indexOf('#feed-label { flex: 1 1 auto; min-width: 0;') !== -1);

// 23) Boot hydrates cached feed
chk('boot hydrate from cache', app.indexOf('loadFeedCache()') !== -1 && app.indexOf('bootCached') !== -1);

// 24) Plan toggle semantics + live feedback (a11y)
chk('plan-day aria-pressed in index.html', html.indexOf('class="plan-day" data-d="Mon" aria-pressed="false"') !== -1);
chk('day toggle syncs aria-pressed', app.indexOf("setAttribute('aria-pressed'") !== -1);
chk('plan-list is a live region', html.indexOf('id="plan-list" aria-label="Saved route plans" aria-live="polite"') !== -1);
chk('empty plans use CSS class (no inline styles)', app.indexOf('plan-list-empty') !== -1 && app.indexOf('var(--muted);font-size') === -1);
chk('plan-day 44px targets', html.indexOf('width: 44px; height: 44px;') !== -1);

// 25) No route text box (sort pills replaced it)
chk('no route text box in index.html', html.indexOf('id="route-filter"') === -1);
chk('no route text box in audit.html', audit.indexOf('id="route-filter"') === -1);
chk('no dead route input listener', app.indexOf("$('route-filter').addEventListener") === -1);
chk('route deep-link param kept', app.indexOf("q.get('route')") !== -1);

// 26) Traffic read: demo-inclusive (badged) + per-route minis
chk('traffic includes demo probes', app.indexOf('demo data') !== -1);
chk('demo-only read badged', app.indexOf('demo data') !== -1);
chk('per-route breakdown', app.indexOf('byRoute') !== -1 && app.indexOf('traffic-mini') !== -1);
chk('traffic-mini CSS', html.indexOf('.traffic-mini') !== -1);
chk('traffic-mini in audit', audit.indexOf('traffic-mini') !== -1);

// 26b) Map customization controls (Google-Maps layers + locate patterns)
chk('locate-btn in index.html', html.indexOf('id="locate-btn"') !== -1);
chk('locate button labelled', html.indexOf('aria-label="Center map on my location"') !== -1);
chk('locate recenters map', app.indexOf("$('locate-btn')") !== -1 && app.indexOf('setViewBalanced(state.center.lat') !== -1);
chk('traffic-seg in index.html', html.indexOf('id="traffic-seg"') !== -1);
chk('traffic-seg in audit.html', audit.indexOf('id="traffic-seg"') !== -1);
chk('traffic toggle wired', app.indexOf("wireSeg('traffic-seg'") !== -1);
chk('traffic persisted', app.indexOf('sakay-traffic') !== -1);
chk('traffic overlay respected', app.indexOf('if (!state.traffic)') !== -1);
chk('escape collapses sheet', app.indexOf("'Escape'") !== -1 && app.indexOf("setSheet('peek')") !== -1);
chk('sw precaches versioned app.min.js', sw.indexOf('/app.min.js?v=') !== -1);
chk('sw precaches maskable icon', sw.indexOf('maskable-512.png') !== -1);
chk('search has icon', html.indexOf('class="search-icon"') !== -1);
chk('zoom bottom-right', app.indexOf("L.control.zoom({ position: 'bottomright' })") !== -1);
chk('no map-corner attribution control', app.indexOf('attributionControl: false') !== -1);
chk('light header', /\.brand-bar \{[^}]*background: transparent;[^}]*color: var\(--ink\);/.test(html));

// 27) Legacy + speed hardening
chk('Array.find shim', app.indexOf('Array.prototype.find = function') !== -1);
chk('Object.assign shim', app.indexOf('Object.assign = function') !== -1);
chk('rAF shim', app.indexOf('window.requestAnimationFrame = function') !== -1);
chk('MQL addListener fallback', app.indexOf('mql.addListener') !== -1);
chk('single demo pass per tick', app.indexOf('var demo = demoProbes(') !== -1);
chk('fetch guard for ancient browsers', app.indexOf("typeof fetch !== 'function'") !== -1);
chk('no Array.find on routes (lookup instead)', app.indexOf('ROUTES.find') === -1);
chk('inset longhand fallback', html.indexOf('.map-wrap { position: absolute; top: 0; right: 0; bottom: 0; left: 0; inset: 0;') !== -1);
chk('search width fallback', html.indexOf('width: 380px; width: min(380px,') !== -1);

// 28) Center-mode toggle (dead branch → real feature)
chk('center-seg in index.html', html.indexOf('id="center-seg"') !== -1);
chk('center-seg GPS/Map pills', html.indexOf('data-v="device"') !== -1 && html.indexOf('data-v="map"') !== -1);
chk('center mode persisted', app.indexOf("'sakay-center'") !== -1);
chk('center URL param', app.indexOf("q.get('center')") !== -1);
chk('center-seg in audit.html', audit.indexOf('id="center-seg"') !== -1);

// 29) Route chips row removed on request (filter still live via ?route=)
chk('no route-strip in index.html', html.indexOf('id="route-strip"') === -1);
chk('no route-strip in audit.html', audit.indexOf('id="route-strip"') === -1);
chk('no route-chip CSS in index.html', html.indexOf('.route-chip') === -1);
chk('route deep-link filter still live', app.indexOf("q.get('route')") !== -1);

// 29b) Baked street geometry (demos + lines ride real roads)
chk('baked road paths', app.indexOf('road: [[10.') !== -1);
['02B', '13C', '10M', '14D', '03Q', '62B'].forEach(function (code) {
  chk('  baked road for ' + code, app.indexOf("{ code: '" + code + "'") !== -1);
});
chk('corridorPath prefers baked roads', app.indexOf('if (r.road && r.road.length >= 2) return r.road;') !== -1);
chk('distances measured on baked roads', app.indexOf('corridorPath(code)') !== -1);

// 29b2) Map-line accuracy + wayfinding garnish
chk('route terminus names', app.indexOf("to: 'Colon'") !== -1 && app.indexOf("from: 'Talamban'") !== -1);
chk('demo live destinations', app.indexOf('dest: rinfo ?') !== -1);
chk('destination shown on cards', app.indexOf('veh-dest') !== -1);
chk('corridor direction chevrons', app.indexOf('corr-arrow') !== -1);
chk('terminal start/end markers', app.indexOf('starts: ') !== -1 && app.indexOf('ends: ') !== -1);
chk('audit dest sample', audit.indexOf('veh-dest') !== -1);

// 29c) Plain-language plan strings
['Jeepney route', 'Which way?', 'Going', 'Coming back', 'Streets you pass',
 'What time do you leave?', 'How long is the trip? (minutes)',
 'Free seats (optional)', 'Extra notes (optional)', 'Which days?',
 'Yes, repeat every week', 'Planned jeep trips', '+ Plan a trip'].forEach(function (s) {
  chk('  plan says "' + s + '"', html.indexOf(s) !== -1);
});
chk('plan card plain meta', app.indexOf('every week') !== -1 && app.indexOf('free seats') !== -1);

// 30) Plan corridor distance (dead helper → real)
chk('plan dist slot in cards', app.indexOf('plan-item-dist') !== -1);
chk('refreshPlanDistances patcher', app.indexOf('function refreshPlanDistances(') !== -1);
chk('plan corridor-fit locate', app.indexOf('plan-route-btn') !== -1);
chk('feed labels wired from catalogs', app.indexOf('FEED_LABELS[state.feed]') !== -1);

// 31) Battery + offline queue
chk('GPS parked when hidden', app.indexOf('clearWatch(state.shareWatch)') !== -1 && app.indexOf('state.pageHidden') !== -1 && app.indexOf('watchShare()') !== -1);
chk('probe queue durable', app.indexOf('sakay-probequeue-v1') !== -1);
chk('queue flush on reconnect', app.indexOf('flushProbeQueue()') !== -1);
chk('stale queued probes dropped', app.indexOf('PROBE_QUEUE_TTL') !== -1);

// 32) Offline-first instant search (gazetteer before network)
chk('local gazetteer search', app.indexOf('function searchLocal(') !== -1);
chk('routes searchable offline', app.indexOf("kind: 'route'") !== -1);
chk('online merge under local', app.indexOf('local.concat(normRemote') !== -1);
chk('two-char trigger', app.indexOf('q.length < 2') !== -1);

// 32b) Demand signal + thanks + sort memory
chk('passenger waiting label sent', app.indexOf('Waiting for route, e.g. 13C') !== -1);
chk('thanks counter durable', app.indexOf('sakay-thanks-v1') !== -1);
chk('sort mode persisted', app.indexOf("'sakay-sort'") !== -1);

// 32c) In-app install (non-naggy)
chk('install button in settings', html.indexOf('id="install-btn"') !== -1 &&
  html.indexOf('id="install-btn"') > html.indexOf('id="settings-panel"'));
chk('deferred install prompt', app.indexOf('beforeinstallprompt') !== -1);
chk('dismissal remembered', app.indexOf('sakay-install-no') !== -1);
chk('appinstalled hides button', app.indexOf("'appinstalled'") !== -1 || app.indexOf('"appinstalled"') !== -1);
chk('install button in audit', audit.indexOf('id="install-btn"') !== -1);

// 32d2) Weak-signal + zero-data round
chk('fetch timeout helper', app.indexOf('function fetchJSON(') !== -1);
chk('share poll has timeout', app.indexOf("fetchJSON('/api/share', 10000") !== -1);
chk('weak-signal backoff', app.indexOf('Math.pow(2, state.failStreak)') !== -1);
chk('backoff bypass on user taps', app.indexOf('function tick(force)') !== -1 && app.indexOf('tick(true)') !== -1);
chk('backoff resets on success', app.indexOf('state.failStreak = 0; // link healthy') !== -1);
chk('tile cap raised (viewed only)', sw.indexOf('MAX_TILES = 1000') !== -1);
chk('no bulk prefetch anywhere', app.indexOf('prefetch') === -1 && sw.indexOf('prefetch') === -1);
chk('offline feed-label suffix', app.indexOf("FEED_LABEL_BASE + ' · offline'") !== -1);
chk('readiness meter', app.indexOf('function updateOfflineReadiness(') !== -1);
chk('offline row in settings', html.indexOf('id="offline-hint"') !== -1);
chk('offline row in audit', audit.indexOf('id="offline-hint"') !== -1);

// 33) Revision: route selector, collapsible share, driver identity
chk('route selector overlay', html.indexOf('id="route-selector"') !== -1);
chk('route selector search', html.indexOf('id="rs-search"') !== -1);
chk('route selector list', html.indexOf('id="rs-list"') !== -1);
chk('route selector skip', html.indexOf('id="rs-skip"') !== -1);
// Share card is one button + one status line: no titles, sprites, notes or
// details toggles. Role, route label and plate live in Settings; the plate
// row renders only for the driver role.
chk('share card is a single button', html.indexOf('id="contrib-bar"') !== -1 &&
  html.indexOf('id="contrib-btn"') !== -1 &&
  html.indexOf('id="contrib-toggle"') === -1 &&
  html.indexOf('id="contrib-sprite"') === -1 &&
  html.indexOf('id="contrib-title"') === -1 &&
  html.indexOf('id="contrib-note"') === -1);
chk('role seg in settings (explicit pills, no blind toggle)',
  html.indexOf('id="role-seg"') !== -1 &&
  html.indexOf('data-v="driver"') !== -1 && html.indexOf('data-v="passenger"') !== -1);
chk('route input in settings', html.indexOf('id="settings-panel"') < html.indexOf('id="contrib-route-input"'));
chk('plate input in settings', html.indexOf('id="settings-panel"') < html.indexOf('id="driver-plate-input"'));
chk('plate row gated by role', app.indexOf("$('driver-id-row')") !== -1 &&
  app.indexOf("state.shareRole === 'driver'") !== -1);
chk('install button in settings', html.indexOf('id="install-btn"') > html.indexOf('id="settings-panel"'));
chk('driver identity status badge', html.indexOf('id="driver-id-status"') !== -1);
chk('driver registration form', html.indexOf('id="driver-reg-form"') !== -1);
chk('driver reg name input', html.indexOf('id="reg-name"') !== -1);
chk('driver reg plate input', html.indexOf('id="reg-plate"') !== -1);
chk('driver reg phone input', html.indexOf('id="reg-phone"') !== -1);
chk('admin panel link', html.indexOf('href="/admin.html"') !== -1);
chk('change route button', html.indexOf('id="change-route-btn"') !== -1);
chk('current route hint', html.indexOf('id="current-route-hint"') !== -1);
chk('app.js: route selector logic', app.indexOf('function renderRouteList(') !== -1);
chk('app.js: selectRoute function', app.indexOf('function selectRoute(') !== -1);
chk('app.js: showRouteSelector', app.indexOf('function showRouteSelector(') !== -1);
chk('app.js: share card wired', app.indexOf('wireShareCard') !== -1);
chk('theme defaults to light', app.indexOf("var themePref = 'light'") !== -1 &&
  app.indexOf("getItem('sakay-theme') || 'light'") !== -1 &&
  html.indexOf("getItem('sakay-theme') || 'light'") !== -1);
chk('app.js: driver registration form', app.indexOf('wireDriverReg') !== -1);
chk('app.js: driver plate localStorage', app.indexOf("sakay-driver-plate") !== -1);
chk('app.js: route selector localStorage', app.indexOf("sakay-selected-route") !== -1);
chk('opening role select', html.indexOf('id="rs-role"') !== -1 &&
  html.indexOf('data-role="driver"') !== -1 && html.indexOf('data-role="passenger"') !== -1);
chk('role persisted', app.indexOf("sakay-role") !== -1);
chk('role sync helper', app.indexOf('function syncRsRole(') !== -1);

// 34) Share flow fixes (deep audit round)
chk('POST uses fetchJSON with timeout', app.indexOf("fetchJSON('/api/share', 10000,") !== -1);
chk('fetchInFlight set before updateCenter', app.indexOf('fetchInFlight = true; // claim the slot') !== -1);
// No geofence, by request: nothing may filter by distance, ever.
chk('no geofence filtering', app.indexOf('function geofencedVehicles(') === -1 &&
  app.indexOf('state.radiusKm') === -1 && app.indexOf('drawFence') === -1);
chk('updateCenter safety timeout', app.indexOf('var safetyTimer = setTimeout(function () { safeDone(false); }, 10000)') !== -1);
chk('flushProbeQueue debounce', app.indexOf('var flushInFlight = false') !== -1);
chk('ghost scrub uses fetchJSON', app.indexOf("fetchJSON('/api/share', 10000,") !== -1);
chk('admin.html exists', admin.indexOf('Admin Panel') !== -1);
chk('admin.html: LTO link', admin.indexOf('ltotrackeronline.ph') !== -1);
chk('admin.html: env credential login', admin.indexOf('admin-login') !== -1 && admin.indexOf('user-input') !== -1);
chk('admin.html: verification review tab', admin.indexOf('tab-verify') !== -1 && admin.indexOf("action: 'decide'") !== -1);
chk('drivers.js exists', drivers.indexOf('sakay:drivers') !== -1);
chk('drivers.js: admin verify action', drivers.indexOf("action === 'approve'") !== -1);
chk('drivers.js: PIN fallback kept', drivers.indexOf('x-admin-pin') !== -1);
chk('drivers.js: accepts admin JWT', drivers.indexOf('student_admin') !== -1);
chk('sw VERSION v57', sw.indexOf("sakay-v57") !== -1);

// 32d) Sync-confusion fixes (the cross-device false alarms)
chk('no fence copy in empty state', app.indexOf('sharing outside ') === -1);
chk('show-routes button + handler', app.indexOf('data-act="show-routes"') !== -1 && html.indexOf('.empty-showall') !== -1);
chk('send-failure feedback', app.indexOf('function onProbeFailed(') !== -1 && app.indexOf('Trouble sending') !== -1);
chk('dead shareFails counter removed', app.indexOf('shareFails') === -1);

// 32e1) Share-pin accuracy (gate + stillness + glitch + adaptive + heading)
chk('accuracy gate', app.indexOf('acc != null && acc > accLimit') !== -1);
chk('weak-fix guidance', app.indexOf('Weak GPS fix') !== -1);
chk('stillness filter', app.indexOf('lastPostedFix') !== -1);
chk('glitch rejection 150', app.indexOf('impliedKph > 150') !== -1);
chk('adaptive send rate', app.indexOf('? 2500 : 4000') !== -1);
chk('heading only when moving', app.indexOf('kph >= 5 && pos.coords.heading') !== -1);
chk('accuracy readout on LIVE', app.indexOf("' · ±'") !== -1);

// 32e2) Bug-hunt locks: every fixed defect gets a regression tripwire.
chk('no movement auto-stop', app.indexOf('you stopped moving') === -1 && app.indexOf('lastMovingAt') === -1);
chk('stationary repost keeps pin alive', app.indexOf('var forceRepost = (now - (state.lastPostedAt || 0)) >= 30000;') !== -1);
chk('mobile means touch plus mobile OS', app.indexOf('function isMobileDevice(') !== -1);
chk('antipode-safe distance', app.indexOf('Math.min(1, Math.sqrt(s1 + s2))') !== -1);
chk('tab leadership guard', app.indexOf('sakay-trip-lead') !== -1 &&
  app.indexOf('function claimTripLead(') !== -1 && app.indexOf('function beatTripLead(') !== -1);
chk('sim engine covers antipode + profiles', (function () {
  var fs2 = require('fs');
  var sim = fs2.readFileSync('tools/sim-share.js', 'utf8');
  return sim.indexOf('-56.12275') !== -1 && sim.indexOf('desktop') !== -1 && sim.indexOf('mobile') !== -1;
})());
chk('locate keeps view on GPS failure',
  app.indexOf('safeDone(false)') !== -1 &&
  app.indexOf('GPS fix failed') !== -1 &&
  app.indexOf('Mode flips only on a real fix') !== -1);
// Viewer-side grace-keeping was REMOVED deliberately: resurrecting vanished
// rows manufactured duplicates on every restart. No resurrection, ever.
chk('no viewer-side ghost resurrection', app.indexOf('function smoothProbes(') === -1 &&
  app.indexOf('lastSeenAt') === -1);
// Toggle-storm reliability: stale-trip responses heal by token, stops
// serialize before first posts, dead trips leave no queued replays.
chk('stale-trip heal compares tokens', app.indexOf('if (body.token !== state.shareToken) {') !== -1);
chk('stop serializes before first posts', app.indexOf('state.stopFlight = { done: false }') !== -1 &&
  app.indexOf('var sf = state.stopFlight;') !== -1);
chk('stop purges queued replays', app.indexOf('it.token !== tok') !== -1);
chk('boot purges orphan queue', app.indexOf('saveProbeQueue([])') !== -1);
chk('rotation hides own old pin', app.indexOf('state.hiddenPids[state.sharePid] = true;') !== -1);
chk('stale failures never queue', app.indexOf('body.token !== state.shareToken) return;') !== -1);
chk('stop remembered for retry', app.indexOf('state.lastStop = { token: tok, at: Date.now() };') !== -1);
chk('restart re-fires fresh stop', app.indexOf("action: 'stop', token: tok2") !== -1);
chk('crash scrub joins retry chain', app.indexOf('state.lastStop = { token: ghostToken, at: Date.now() };') !== -1);
chk('all server-mutating posts abortable', (app.split("fetchJSON('/api/share', 10000, {").length - 1) >= 4);
chk('pagehide repaints share button', app.indexOf('/* teardown: best-effort */') !== -1);
chk('instant first pin from viewer fix', app.indexOf('postProbe({ coords:') !== -1);
chk('starting status on share tap', app.indexOf('Starting… waiting for GPS fix') !== -1);
chk('route-filter empty-state honesty', app.indexOf('data-act="show-routes"') !== -1 &&
  app.indexOf('hidden by route filter') !== -1);
chk('chevron recolor keeps triangle',
  app.indexOf('sp.style.borderColor = color;') === -1 &&
  app.indexOf('sp.style.borderBottomColor = color;') !== -1);
chk('single role setter for all role controls',
  (app.match(/function setRole\(/g) || []).length === 1 &&
  app.indexOf('wireSeg(\'role-seg\'') !== -1 &&
  app.indexOf('$(\'contrib-rolesw-btn\')') !== -1);
chk('share-card switch names its destination (the way back)',
  html.indexOf('id="contrib-rolesw-btn"') !== -1 &&
  app.indexOf('Switch to ') !== -1);
chk('no dead feedKind', app.indexOf('function feedKind(') === -1);
chk('flush guard releases on settle', app.indexOf('Promise.all(sends)') !== -1);
chk('stop scrubs local feed cache', app.indexOf('FEED_CACHE_KEY, JSON.stringify(cached)') !== -1);
chk('demo recomputed after fetch', app.indexOf('state.demo ? demoProbes((Date.now() - state.bootAt) / 1000) : []') !== -1);
chk('unlabeled probes excluded from corridors', app.indexOf("indexOf('Shared (') === 0") !== -1);
chk('plan last-seen names a place', app.indexOf('function nearestPlaceName(') !== -1);
chk('share POST rate limited', (function () {
  return require('fs').readFileSync('api/share.js', 'utf8').indexOf('429') !== -1;
})());
chk('drivers action never falls through',
  require('fs').readFileSync('api/drivers.js', 'utf8').indexOf("if (body.action && isAdmin(req))") === -1);

// 32e0) Every JS element lookup resolves (no dead $() references)
chk('all $() ids exist in index.html', (function () {
  var allow = {}; // every $() id must exist in markup (route-strip UI fully removed)
  var re = /\$\('([^']+)'\)/g, m, bad = [];
  while ((m = re.exec(app))) {
    if (html.indexOf('id="' + m[1] + '"') === -1 && !allow[m[1]]) bad.push(m[1]);
  }
  if (bad.length) console.log('   missing: ' + bad.join(', '));
  return bad.length === 0;
})());

// 32e2) Content-blocker-proof share hooks (Fanboy-style lists nuke .share-*)
chk('no share- hooks in index.html', html.indexOf('share-') === -1);
chk('no share- hooks in app.js', app.indexOf('share-') === -1);
chk('no share- hooks in audit.html', audit.indexOf('share-') === -1);
chk('contrib hooks wired', html.indexOf('id="contrib-btn"') !== -1 && app.indexOf("$('contrib-btn')") !== -1);
chk('landscape keeps sort visible', html.indexOf('.controls { display: none; }') === -1);
chk('landscape sheet scrolls', html.indexOf('.sheet-body { overflow-y: auto; overflow-x: hidden; }') !== -1);
chk('desktop statusbar single line', html.indexOf('.statusbar .sep { display: none; }') !== -1);

// 32e) Exit ghosts + share survival (the disconnect round)
chk('beacon stop on exit', app.indexOf('sendBeacon') !== -1 && app.indexOf('function sendStopBeacon(') !== -1);
chk('session ghost scrub on boot', app.indexOf('sakay-last-token') !== -1);
chk('server parses beacon string bodies', (function () {
  var fs2 = require('fs');
  var share = fs2.readFileSync('api/share.js', 'utf8');
  return share.indexOf("typeof body === 'string'") !== -1;
})());
chk('only denial stops sharing', app.indexOf('err.code === 1') !== -1);
chk('waiting-for-fix note', app.indexOf('Waiting for a location fix') !== -1);
chk('no share popups', app.indexOf("alert('Location permission") === -1 && app.indexOf("alert('This browser does not support") === -1);
chk('header title shrinks', html.indexOf('.brand-bar > div:first-child') !== -1);
chk('landscape share wraps', html.indexOf('.contrib-route-input { flex: 1 1 90px; }') !== -1);

// 33) Corridor geometry: baked roads only (the live-snap pipeline was
// dead code — corridorPath returned r.road first, so fetched snaps were
// written to localStorage and never read).
chk('dead OSRM snap pipeline removed', app.indexOf('sakay-corrgeo-v1') === -1 &&
  app.indexOf('requestCorridorGeo') === -1 && app.indexOf('pumpCorridorGeo') === -1);
chk('corridorPath() single source', app.indexOf('function corridorPath(') !== -1);
chk('demo walkers use snapped path', app.indexOf('corridorPath(r.code)') !== -1);
chk('plan fit uses snapped path', app.indexOf('corridorPath(code)') !== -1);

// 33f) Full-source audit round (2026-09-24): dead code + illogic sweep.
chk('flush honors server ack', app.indexOf('j.ok !== true') !== -1);
chk('you pin removed in map mode', app.indexOf('map.removeLayer(state.youMarker)') !== -1);
chk('route line honors filter', app.indexOf('var list = state.routeFilter ? routeFiltered(state.vehicles) : state.vehicles;') !== -1);
chk('first-run route list populated', app.indexOf("renderRouteList('');") !== -1);
chk('local search never throttled', app.indexOf('var local = searchLocal(q);') < app.indexOf('if (now - state.lastSearchAt < 1000) return;'));
chk('locate note self-restores', app.indexOf('GPS fix failed') !== -1 && app.indexOf('if (!state.sharing) setShareUI();') !== -1);
chk('plans re-render on driver touch', app.indexOf('if (updated) { savePlans(); renderPlans(); }') !== -1);
chk('redis success clears cool-off', (function () {
  var share = require('fs').readFileSync('api/share.js', 'utf8');
  return share.indexOf('self.degradedUntil = 0;') !== -1;
})());
chk('sw single navigate branch (no unreachable fallback)', sw.split("req.mode === 'navigate'").length === 2 &&
  sw.indexOf("caches.match('/index.html')") !== -1);

// 33g) Accounts + verification (2026-09-25): opt-in identity layer.
// Anonymous viewing/sharing untouched; these locks pin the new wiring.
// Face scan was removed altogether per user request (33h).
chk('auth overlay markup', html.indexOf('id="auth-view"') !== -1 && html.indexOf('id="auth-submit"') !== -1);
chk('verify overlay markup', html.indexOf('id="verify-view"') !== -1 && html.indexOf('id="vd-orcr"') !== -1 && html.indexOf('id="vp-school"') !== -1);
chk('account panel markup', html.indexOf('id="profile-view"') !== -1 && html.indexOf('id="account-manage"') !== -1 && html.indexOf('id="set-pw"') !== -1);
chk('settings stays slim', html.indexOf('id="settings-panel"') !== -1 && html.indexOf('id="account-open-btn"') !== -1);
chk('account button in header', html.indexOf('id="account-btn"') !== -1);
chk('update banner markup', html.indexOf('id="update-banner"') !== -1 && html.indexOf('id="update-reload"') !== -1);
chk('version row in settings', html.indexOf('id="app-version-hint"') !== -1);
chk('remember-device checkbox', html.indexOf('id="auth-remember"') !== -1 && app.indexOf('TAB_SESSION_KEY') !== -1);
chk('panel hides under overlays', app.indexOf('function setPanelHidden(') !== -1);
chk('account opens for confirmed users', app.indexOf('function openAccountPanel(') !== -1);
chk('avatar placeholders', html.indexOf('data:image/svg+xml') !== -1);
chk('stale session responses ignored', app.indexOf('state.sessionSeq') !== -1);
chk('generic hidden utility', html.indexOf('.hidden:not(.route-selector)') !== -1 &&
  html.indexOf('display: none !important') !== -1);
chk('overlays above panel sheet', html.indexOf('.acct-view {') !== -1 &&
  html.indexOf('z-index: 1300') !== -1);
chk('osm credit lives in settings, map corner clean', html.indexOf('map-credit-link') !== -1 &&
  html.indexOf('openstreetmap.org/copyright') !== -1 &&
  app.indexOf('attributionControl: false') !== -1);
chk('scripts deferred for first paint', html.indexOf('<script defer src="vendor/leaflet.js">') !== -1 &&
  html.indexOf('<script defer src="/app.min.js?v=') !== -1 &&
  html.indexOf('/app.min.js?v=' + '57') !== -1 &&
  sw.indexOf('/app.min.js?v=' + '57') !== -1);
chk('traffic summary dirty-checked', app.indexOf('_lastTrafficHtml') !== -1);
chk('freshness ticker dirty-checked', app.indexOf('_lastFreshTxt') !== -1);
chk('counters dirty-checked', app.indexOf('_lastCount') !== -1);
chk('route selector old-iOS veil', html.indexOf('top: 0; right: 0; bottom: 0; left: 0; inset: 0;') !== -1);
chk('admin verify search', admin.indexOf('id="verify-search"') !== -1);
chk('empty state has no redundant share button', app.indexOf('empty-share') === -1 &&
  app.indexOf('empty-icon') === -1 && html.indexOf('empty-icon') === -1);
chk('auth APIs never cached by SW', sw.indexOf("url.pathname === '/api/accounts'") !== -1 &&
  sw.indexOf("url.pathname === '/api/verify'") !== -1 &&
  sw.indexOf("url.pathname === '/api/drivers'") !== -1);
chk('client signup/login wiring', app.indexOf("action: 'signup'") !== -1 && app.indexOf("action: 'login'") !== -1);
chk('client link token on probes', app.indexOf('getLinkToken') !== -1 && app.indexOf("action: 'link'") !== -1);
chk('feed rows carry identity', app.indexOf('adminVerified: row[11] === 1') !== -1);
chk('nick + verified pills', app.indexOf('role-badge-nick') !== -1 && app.indexOf('role-badge-verified') !== -1);
chk('map popups with lazy PFP', app.indexOf('bindPopup(popupHtml(v)') !== -1 && app.indexOf('data-pfp-for') !== -1);
chk('stale-tab update offer', app.indexOf('controllerchange') !== -1 && app.indexOf('appVersion()') !== -1);
chk('face scan fully removed', (function () {
  var fs2 = require('fs');
  if (fs2.existsSync('public/face.js')) return false;
  var blob = app + html + admin +
    fs2.readFileSync('api/verify.js', 'utf8') +
    fs2.readFileSync('api/accounts.js', 'utf8') +
    fs2.readFileSync('api/_db.js', 'utf8');
  return blob.indexOf('face-enroll') === -1 && blob.indexOf('face-complete') === -1 &&
    blob.indexOf('face-challenge') === -1 && blob.indexOf('SakayFace') === -1 &&
    blob.indexOf('face-view') === -1 && blob.indexOf('face-video') === -1;
})());
chk('accounts API: password hashing', (function () {
  var a = require('fs').readFileSync('api/_auth.js', 'utf8');
  return a.indexOf('scryptSync') !== -1 && a.indexOf('timingSafeEqual') !== -1;
})());
chk('identity stamped at POST time', (function () {
  var s = require('fs').readFileSync('api/share.js', 'utf8');
  return s.indexOf('getDisplay(linkUid)') !== -1 && s.indexOf('p.nick || ') !== -1 &&
    s.indexOf('_dispCache') === -1;
})());

// 33) Offline/Online mode upgrades
chk('offline badge is a button', html.indexOf('id="offline-badge" class="offline-badge"') !== -1 && html.indexOf('<button type="button" id="offline-badge"') !== -1);
chk('queue count on badge', app.indexOf('queued · tap to retry') !== -1);
chk('tap badge retries sync', app.indexOf('wireOfflineBadge') !== -1);
chk('audit badge is a button', audit.indexOf('<button type="button" id="offline-badge"') !== -1);

// 34) Memory-store prune correctness (no immortal stale probes)
chk('prune filters all rows', (function () {
  var fs2 = require('fs');
  var share = fs2.readFileSync('api/share.js', 'utf8');
  return share.indexOf('p.ts >= cutoff') !== -1 && share.indexOf('NOT time-ordered') !== -1;
})());

// 34b) Sync transparency: cross-device mysteries must be curl-diagnosable,
// and a degraded (per-instance) feed must say so instead of looking empty.
chk('feed carries backend + degraded', (function () {
  var fs2 = require('fs');
  var share = fs2.readFileSync('api/share.js', 'utf8');
  return share.indexOf('backend:') !== -1 && share.indexOf('degraded:') !== -1;
})());
chk('client surfaces degraded sync', app.indexOf('sync degraded') !== -1);

// 35) audit.html mirrors index.html shell
chk('audit: statusbar before sheet-body',
  audit.indexOf('id="statusbar"') !== -1 && audit.indexOf('id="sheet-body"') !== -1 &&
  audit.indexOf('id="statusbar"') < audit.indexOf('id="sheet-body"'));
chk('audit: plans section present', audit.indexOf('id="plans-section"') !== -1);
chk('audit: plan-day pressed semantics', audit.indexOf('aria-pressed=') !== -1);
chk('audit: search-wrap in map overlay', (function () {
  var mw = audit.indexOf('<main class="map-wrap">');
  var sw = audit.indexOf('id="search-wrap"');
  var aside = audit.indexOf('<aside class="panel"');
  return mw !== -1 && sw > mw && sw < aside;
})());

// 36) Tutorial tour: Settings button + first-run dialog + wiring
chk('tutorial button in settings', html.indexOf('id="tutorial-open-btn"') !== -1 &&
  html.indexOf('aria-haspopup="dialog"') !== -1);
chk('tour dialog markup', html.indexOf('id="tour-view"') !== -1 &&
  html.indexOf('role="dialog"') !== -1 && html.indexOf('aria-modal="true"') !== -1 &&
  html.indexOf('id="tour-eyebrow"') !== -1 && html.indexOf('id="tour-title"') !== -1 &&
  html.indexOf('id="tour-body"') !== -1 && html.indexOf('id="tour-dots"') !== -1 &&
  html.indexOf('id="tour-back"') !== -1 && html.indexOf('id="tour-skip"') !== -1 &&
  html.indexOf('id="tour-next"') !== -1);
chk('tour hidden by default', html.indexOf('class="tour-view hidden"') !== -1);
chk('tour above account overlays, below update banner', (function () {
  var css = html.split('<style>')[1].split('</style>')[0];
  var m = /\.tour-view \{[^}]*z-index:\s*(\d+)/.exec(css);
  return !!m && +m[1] > 1300 && +m[1] < 1400;
})());
chk('five tour steps', (app.match(/\{ t: '/g) || []).length >= 5 && app.indexOf('TOUR_STEPS') !== -1);
chk('tour seen-flag + open/close/render', app.indexOf('sakay-tour-seen-v1') !== -1 &&
  app.indexOf('function openTutorial(') !== -1 && app.indexOf('function closeTutorial(') !== -1 &&
  app.indexOf('function renderTourStep(') !== -1 && app.indexOf('function maybeShowFirstRunTour(') !== -1);
chk('tour Esc + arrow keys', app.indexOf("'Escape'") !== -1 &&
  app.indexOf("'ArrowRight'") !== -1 && app.indexOf("'ArrowLeft'") !== -1);
chk('tour fires after picker pick + skip + boot', app.indexOf('maybeShowFirstRunTour();') !== -1 &&
  (app.match(/maybeShowFirstRunTour\(\);/g) || []).length >= 3);
chk('tour never over the route picker', app.indexOf("if (rs && !rs.classList.contains('hidden')) return;") !== -1);
chk('?tour=1 deep link', app.indexOf("q.get('tour')") !== -1);
chk('audit: tour dialog replica', audit.indexOf('id="tour-view"') !== -1 &&
  audit.indexOf('id="tutorial-open-btn"') !== -1);

// 37) Role-shaped markers, spotlight tour, desktop scroll
chk('markers: jeep + person glyphs', app.indexOf('JEEP_SVG') !== -1 && app.indexOf('PERSON_SVG') !== -1 &&
  app.indexOf('<svg viewBox="0 0 24 24"') !== -1);
chk('markers: per-device color palette', app.indexOf('PIN_COLORS') !== -1 &&
  app.indexOf('function pinColorFor(') !== -1);
chk('markers: glyph CSS', html.indexOf('.crowd-glyph') !== -1 &&
  html.indexOf('background: var(--pin') !== -1);
chk('markers: callers pass pid + key carries color',
  (app.match(/crowdPinHtml\(v\.role, v\.bearing, v\.demo, v\.id\)/g) || []).length === 2 &&
  app.indexOf('pinColorFor(v.id)') !== -1);
chk('audit: role seg + switch mirror', audit.indexOf('id="role-seg"') !== -1 &&
  audit.indexOf('id="contrib-rolesw-btn"') !== -1);
chk('spotlight markup', html.indexOf('id="tour-modal"') !== -1 &&
  html.indexOf('id="tour-veil-t"') !== -1 && html.indexOf('id="tour-veil-b"') !== -1 &&
  html.indexOf('id="tour-veil-l"') !== -1 && html.indexOf('id="tour-veil-r"') !== -1 &&
  html.indexOf('id="tour-hole"') !== -1 && html.indexOf('id="tour-tip"') !== -1 &&
  html.indexOf('id="tour-title-tip"') !== -1 && html.indexOf('id="tour-next-tip"') !== -1);
chk('spotlight veil CSS (blur + dim)', html.indexOf('.tour-veil') !== -1 &&
  html.indexOf('backdrop-filter: blur(3px)') !== -1);
chk('tour steps target live components', app.indexOf("sel: '#vehicle-list'") !== -1 &&
  app.indexOf("sel: '#contrib-btn'") !== -1 && app.indexOf("sel: '#search-wrap'") !== -1 &&
  app.indexOf("sel: '#settings-toggle'") !== -1);
chk('spotlight layout + fallback + resize', app.indexOf('function layoutSpot(') !== -1 &&
  app.indexOf('getBoundingClientRect()') !== -1 &&
  app.indexOf('showTourModal()') !== -1 &&
  app.indexOf("addEventListener('resize'") !== -1);
chk('spotlight lifts + restores sheet', app.indexOf('function prepSheet(') !== -1 &&
  app.indexOf('function restoreSheet(') !== -1);
chk('desktop list scrolls (no content-visibility)', html.indexOf('content-visibility: auto') === -1 &&
  html.indexOf('#vehicle-list { overflow-y: auto;') !== -1 &&
  html.indexOf('scrollbar-gutter: stable') !== -1);
chk('audit: spotlight mirror', audit.indexOf('id="tour-tip"') !== -1 &&
  audit.indexOf('id="tour-hole"') !== -1);

console.log(fail === 0 ? '\nALL STATIC CHECKS PASS' : '\n' + fail + ' CHECKS FAILED');
process.exit(fail === 0 ? 0 : 1);
