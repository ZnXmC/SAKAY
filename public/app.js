/* app.js — Sakay Cebu · Smart Mobility for All · client logic
 *
 * Two privacy regimes in ONE app (research Ch. 3):
 *
 *  VIEWING (zero-knowledge): position acquisition, filtering and
 *  display all happen on-device. The /api/share GET call
 *  carries no coordinates. Viewers share nothing.
 *
 *  SHARING (opt-in crowdsourcing): a driver or travelling passenger who
 *  flips the toggle agrees to POST their GPS position to /api/share while
 *  they travel. The POST carries: a random client-side session token
 *  (regenerated per trip, never persisted server-side), the chosen role,
 *  lat/lon/speed/heading. The server salts+hashes the token into a
 *  rotating pseudonym and keeps positions in memory for 90 seconds only.
 *  Turning the toggle off stops all transmission immediately.
 */
(function () {
  'use strict';

  /* ---------- legacy shims (old WebViews / old phones) ----------
   * The app itself is ES5-only (var, function, forEach, indexOf). These
   * three fill-ins install ONLY when missing, so modern browsers keep
   * native speed while decade-old devices still boot instead of dying on
   * a ReferenceError. Research: Array core is safe back to WebKit-era
   * WebViews; Array.find / Object.assign / rAF are the known gaps. */
  if (!Array.prototype.find) {
    Array.prototype.find = function (pred, thisArg) {
      for (var i = 0; i < this.length; i++) {
        if (pred.call(thisArg, this[i], i, this)) return this[i];
      }
    };
  }
  if (typeof Object.assign !== 'function') {
    Object.assign = function (t) {
      for (var i = 1; i < arguments.length; i++) {
        var s = arguments[i];
        if (s) for (var k in s) {
          if (Object.prototype.hasOwnProperty.call(s, k)) t[k] = s[k];
        }
      }
      return t;
    };
  }
  if (typeof window.requestAnimationFrame !== 'function') {
    // No smooth demo glide on stone-age browsers; 2 s ticks still move pins.
    window.requestAnimationFrame = function (cb) {
      return setTimeout(function () { cb(Date.now()); }, 16);
    };
  }

  function $(id) { return document.getElementById(id); }

  // fetch with a hard timeout (weak-signal rule: a hung request is worse
  // than a failed one — hanging holds fetchInFlight and freezes updates).
  // AbortController is missing on stone-age browsers: then plain fetch.
  function fetchJSON(url, ms, opts) {
    opts = opts || {};
    if (typeof AbortController === 'function') {
      var ctrl = new AbortController();
      var done = false;
      var to = setTimeout(function () { if (!done) { try { ctrl.abort(); } catch (e) {} } }, ms || 10000);
      opts.signal = ctrl.signal;
      return fetch(url, opts).then(function (r) { done = true; clearTimeout(to); return r; },
        function (e) { done = true; clearTimeout(to); throw e; });
    }
    return fetch(url, opts);
  }

  var FEED_LABELS = {
    'crowd-cebu': 'Cebu City · live crowd'
  };

  var CITY_VIEWS = {
    'crowd-cebu': { lat: 10.2986, lon: 123.8927, zoom: 12 } // Cebu City center
  };

  var CITY_NAMES = {
    'crowd-cebu': 'Cebu City'
  };

  // Real Cebu jeepney routes for demo vehicles (source: LTFRB route codes,
  // commutetour.com route directory 2026). Each demo vehicle rides one of
  // these genuine corridors so the test data matches real geography.
  var DEMO_ROUTES = [
    { code: '02B', name: 'South Bus Terminal → Colon', a: [10.29789, 123.89347], b: [10.29135, 123.89074], kph: 18 },
    { code: '13C', name: 'Talamban → Colon', a: [10.34500, 123.89500], b: [10.29135, 123.89074], kph: 22 },
    { code: '10M', name: 'Bulacao → SM City', a: [10.26800, 123.86900], b: [10.31570, 123.87725], kph: 20 },
    { code: '14D', name: 'Ayala → Colon', a: [10.31781, 123.90459], b: [10.29135, 123.89074], kph: 24 },
    { code: '03Q', name: 'Ayala → SM City', a: [10.31781, 123.90459], b: [10.31570, 123.87725], kph: 26 },
    { code: '62B', name: 'Pit-os → Carbon', a: [10.36800, 123.89700], b: [10.29250, 123.89450], kph: 19 }
  ];

  // ROUTES catalog: full corridor polylines with intermediate waypoints.
  // Passengers use these to plan trips offline; drivers pre-enter their
  // roads from these corridors. Each route has via-streets for easy data entry.
  var ROUTES = [
    { code: '02B', name: 'South Bus Terminal → Colon', from: 'South Bus Terminal', to: 'Colon', corridor: [
      [10.29789, 123.89347], [10.29650, 123.89300], [10.29480, 123.89210],
      [10.29300, 123.89150], [10.29135, 123.89074]
    ], road: [[10.2978,123.89348],[10.29784,123.89364],[10.29847,123.89364],[10.29865,123.89541],[10.2985,123.89566],[10.29731,123.896],[10.29631,123.89259],[10.29453,123.89415],[10.29431,123.89355],[10.29428,123.89342],[10.29524,123.89282],[10.29595,123.89164],[10.29404,123.89207],[10.29399,123.89175],[10.29309,123.89192],[10.29301,123.89176],[10.29319,123.89171],[10.2925,123.8919],[10.29244,123.89152],[10.2912,123.8917],[10.2911,123.89076],[10.29135,123.89074]], streets: 'S. Osmeña Blvd → Plidel St → Colon St' },
    { code: '13C', name: 'Talamban → Colon', from: 'Talamban', to: 'Colon', corridor: [
      [10.34500, 123.89500], [10.33800, 123.89450], [10.33000, 123.89380],
      [10.32200, 123.89300], [10.31500, 123.89200], [10.30800, 123.89150],
      [10.29135, 123.89074]
    ], road: [[10.34497,123.89496],[10.34549,123.89456],[10.3461,123.8936],[10.34547,123.89341],[10.34398,123.89376],[10.34336,123.89343],[10.34323,123.89265],[10.34302,123.89235],[10.34266,123.89226],[10.34149,123.89288],[10.341,123.8921],[10.34029,123.89167],[10.33916,123.89253],[10.33835,123.89289],[10.33818,123.89305],[10.33822,123.89321],[10.33707,123.89366],[10.33705,123.89384],[10.33723,123.89413],[10.33803,123.89392],[10.33827,123.89401],[10.33801,123.89419],[10.33813,123.89499],[10.338,123.89525],[10.33812,123.89572],[10.33748,123.896],[10.3376,123.89655],[10.3373,123.89678],[10.33731,123.89692],[10.33685,123.89707],[10.3351,123.89705],[10.33447,123.89658],[10.33412,123.89657],[10.3331,123.89737],[10.33248,123.89805],[10.33211,123.89878],[10.33183,123.89886],[10.33115,123.89809],[10.32861,123.89737],[10.32852,123.89588],[10.32858,123.89572],[10.32902,123.89552],[10.32922,123.89529],[10.32971,123.89407],[10.33062,123.89253],[10.33053,123.89192],[10.33004,123.89137],[10.32654,123.89224],[10.32599,123.89248],[10.32483,123.89207],[10.32478,123.89092],[10.32437,123.89069],[10.3242,123.89046],[10.32385,123.89061],[10.32301,123.89048],[10.32206,123.89064],[10.32237,123.89105],[10.32221,123.89144],[10.31953,123.89276],[10.31969,123.8932],[10.32126,123.89317],[10.32161,123.89351],[10.32195,123.89336],[10.32161,123.89351],[10.32126,123.89317],[10.31969,123.8932],[10.31942,123.89261],[10.31831,123.89299],[10.31811,123.89291],[10.31562,123.8938],[10.31482,123.89147],[10.31515,123.89136],[10.31535,123.89194],[10.31319,123.8927],[10.31294,123.89198],[10.31058,123.89281],[10.31,123.89249],[10.30931,123.89257],[10.30891,123.89176],[10.30857,123.89189],[10.30824,123.8909],[10.30857,123.89189],[10.30891,123.89176],[10.30814,123.88941],[10.30791,123.88669],[10.30398,123.88677],[10.30049,123.88669],[10.29978,123.88696],[10.29734,123.88824],[10.29623,123.88916],[10.29221,123.88981],[10.29228,123.89065],[10.29135,123.89074]], streets: 'Talamban Rd → N. Escario St → Colon St' },
    { code: '10M', name: 'Bulacao → SM City', from: 'Bulacao', to: 'SM City', corridor: [
      [10.26800, 123.86900], [10.27500, 123.87100], [10.28500, 123.87300],
      [10.29500, 123.87500], [10.30500, 123.87650], [10.31570, 123.87725]
    ], road: [[10.26758,123.86904],[10.26687,123.86893],[10.26641,123.86869],[10.26583,123.86668],[10.2659,123.86656],[10.2654,123.86563],[10.2645,123.86317],[10.26659,123.85627],[10.26531,123.85632],[10.26288,123.85596],[10.26038,123.85703],[10.25928,123.85787],[10.25778,123.85986],[10.25717,123.86004],[10.25867,123.86174],[10.25901,123.86235],[10.25912,123.86299],[10.25896,123.86374],[10.25736,123.86788],[10.25724,123.8684],[10.25728,123.86894],[10.2576,123.86966],[10.25799,123.87008],[10.2655,123.87657],[10.26788,123.87368],[10.2652,123.87132],[10.26858,123.86997],[10.27186,123.86737],[10.27425,123.86793],[10.28232,123.87568],[10.28274,123.87525],[10.28311,123.87461],[10.2829,123.87404],[10.28302,123.8734],[10.28368,123.87291],[10.2836,123.87274],[10.28403,123.87244],[10.28445,123.87298],[10.28403,123.87244],[10.2877,123.87009],[10.28956,123.86957],[10.28972,123.87071],[10.29273,123.87043],[10.29432,123.87011],[10.29607,123.87291],[10.29578,123.87326],[10.29547,123.87328],[10.29445,123.87449],[10.29498,123.87497],[10.29445,123.87449],[10.29547,123.87328],[10.29578,123.87326],[10.29607,123.87291],[10.29654,123.87387],[10.2968,123.87587],[10.2974,123.87772],[10.29755,123.8793],[10.29898,123.87906],[10.30275,123.87786],[10.3036,123.87747],[10.30513,123.87653],[10.30601,123.87622],[10.30726,123.87595],[10.30952,123.87603],[10.31003,123.87613],[10.31058,123.87641],[10.31247,123.87795],[10.31289,123.87852],[10.31344,123.87978],[10.31399,123.88069],[10.31483,123.88042],[10.31549,123.88037],[10.3159,123.87907],[10.31526,123.8788],[10.31489,123.87763],[10.31502,123.87713],[10.31569,123.87729]], streets: 'SRP → F. Vestil St → M.J. Cuenco Ave' },
    { code: '14D', name: 'Ayala → Colon', from: 'Ayala', to: 'Colon', corridor: [
      [10.31781, 123.90459], [10.31200, 123.90200], [10.30500, 123.89900],
      [10.29800, 123.89500], [10.29135, 123.89074]
    ], road: [[10.3173,123.90417],[10.31699,123.90398],[10.31729,123.90364],[10.31778,123.90261],[10.31641,123.90202],[10.3153,123.90163],[10.31262,123.90303],[10.31269,123.90209],[10.31058,123.90176],[10.31029,123.89965],[10.30701,123.89969],[10.30516,123.89989],[10.30471,123.89816],[10.30294,123.89823],[10.30208,123.89584],[10.29773,123.89741],[10.29631,123.89259],[10.29689,123.89242],[10.29788,123.89167],[10.29811,123.89187],[10.29837,123.89277],[10.29866,123.89529],[10.29855,123.8956],[10.29346,123.89703],[10.29244,123.89152],[10.2912,123.8917],[10.2911,123.89076],[10.29135,123.89074]], streets: 'Ayala Access Rd → Fuente Osmeña → Colon St' },
    { code: '03Q', name: 'Ayala → SM City', from: 'Ayala', to: 'SM City', corridor: [
      [10.31781, 123.90459], [10.31700, 123.89800], [10.31650, 123.89100],
      [10.31600, 123.88400], [10.31570, 123.87725]
    ], road: [[10.3173,123.90417],[10.31699,123.90398],[10.31729,123.90364],[10.31778,123.90261],[10.31718,123.90232],[10.31919,123.9013],[10.31859,123.9],[10.31827,123.89865],[10.31738,123.89902],[10.31674,123.89778],[10.31701,123.8983],[10.31672,123.89847],[10.31705,123.89911],[10.31694,123.89937],[10.31731,123.9006],[10.31857,123.89994],[10.3175,123.89459],[10.31607,123.89029],[10.31615,123.89015],[10.31701,123.8898],[10.31711,123.88965],[10.31584,123.88561],[10.31596,123.88539],[10.31657,123.88525],[10.31592,123.8841],[10.31668,123.88381],[10.31592,123.8841],[10.31657,123.88525],[10.31574,123.88542],[10.31549,123.88459],[10.31495,123.8835],[10.3143,123.88124],[10.31399,123.88069],[10.31483,123.88042],[10.31549,123.88037],[10.3159,123.87907],[10.31526,123.8788],[10.31489,123.87763],[10.31502,123.87713],[10.31569,123.87729]], streets: 'Gov. Cuenco Ave → Banilad Rd → SM City loop' },
    { code: '62B', name: 'Pit-os → Carbon', from: 'Pit-os', to: 'Carbon', corridor: [
      [10.36800, 123.89700], [10.35800, 123.89650], [10.34800, 123.89580],
      [10.33800, 123.89500], [10.32800, 123.89480], [10.31800, 123.89460],
      [10.30800, 123.89450], [10.29250, 123.89450]
    ], road: [[10.36766,123.89638],[10.36765,123.89562],[10.36736,123.89488],[10.36688,123.8951],[10.36627,123.89508],[10.3656,123.89464],[10.36522,123.89454],[10.36493,123.89465],[10.3643,123.89463],[10.36412,123.8935],[10.36287,123.89414],[10.36239,123.89454],[10.36264,123.8949],[10.36249,123.89595],[10.36217,123.89737],[10.36165,123.89828],[10.36037,123.8977],[10.36009,123.89697],[10.36028,123.89668],[10.36011,123.89653],[10.35956,123.89682],[10.35727,123.8986],[10.35653,123.89894],[10.3563,123.89844],[10.35653,123.89773],[10.35831,123.89625],[10.35657,123.89766],[10.3563,123.89844],[10.35597,123.89832],[10.35572,123.89794],[10.35569,123.89766],[10.35573,123.89676],[10.35607,123.89598],[10.35586,123.89489],[10.35521,123.89432],[10.35491,123.89368],[10.35559,123.89363],[10.35605,123.89381],[10.35749,123.89244],[10.35734,123.89177],[10.35621,123.89039],[10.35482,123.89002],[10.35424,123.88854],[10.35383,123.88851],[10.3533,123.88814],[10.35267,123.88811],[10.3524,123.88838],[10.35214,123.88894],[10.35157,123.88922],[10.35102,123.88889],[10.35033,123.88814],[10.34999,123.88802],[10.34968,123.88811],[10.34958,123.88826],[10.34963,123.88893],[10.34983,123.8891],[10.35039,123.8903],[10.35061,123.89032],[10.35108,123.89011],[10.35141,123.89014],[10.35132,123.89069],[10.35147,123.89101],[10.35006,123.89192],[10.34972,123.89174],[10.34947,123.89266],[10.34911,123.89318],[10.34897,123.89452],[10.34927,123.89459],[10.34955,123.89575],[10.34955,123.89621],[10.34939,123.89645],[10.34826,123.89655],[10.34826,123.89594],[10.34873,123.89443],[10.34869,123.89382],[10.34876,123.8932],[10.349,123.89258],[10.34897,123.89223],[10.349,123.89258],[10.34876,123.8932],[10.34869,123.89382],[10.34873,123.89443],[10.34826,123.89594],[10.34826,123.89655],[10.34929,123.8965],[10.34947,123.89639],[10.34957,123.89596],[10.34927,123.89459],[10.34897,123.89452],[10.34902,123.89343],[10.34917,123.89308],[10.35013,123.89201],[10.35006,123.89192],[10.35145,123.89106],[10.35132,123.89069],[10.35141,123.89014],[10.35108,123.89011],[10.35061,123.89032],[10.35039,123.8903],[10.34977,123.88903],[10.34963,123.88893],[10.34948,123.88905],[10.34874,123.88885],[10.34854,123.889],[10.34873,123.89037],[10.34861,123.89109],[10.34825,123.89152],[10.34783,123.89163],[10.34754,123.89186],[10.34717,123.89292],[10.34686,123.89332],[10.34642,123.89361],[10.34547,123.89341],[10.34381,123.89386],[10.34336,123.89502],[10.34142,123.89665],[10.34077,123.89679],[10.33897,123.89654],[10.33773,123.89673],[10.33731,123.89692],[10.3373,123.89678],[10.3376,123.89655],[10.33748,123.896],[10.33812,123.89572],[10.338,123.8952],[10.33813,123.89499],[10.33826,123.89506],[10.33813,123.89499],[10.338,123.8952],[10.33812,123.89572],[10.33748,123.896],[10.3376,123.89655],[10.3373,123.89678],[10.33731,123.89692],[10.33685,123.89707],[10.3351,123.89705],[10.33447,123.89658],[10.33412,123.89657],[10.3331,123.89737],[10.33248,123.89805],[10.33211,123.89878],[10.3319,123.89887],[10.33164,123.89872],[10.33115,123.89809],[10.32861,123.89737],[10.32852,123.89588],[10.32839,123.89589],[10.32834,123.89527],[10.32844,123.89481],[10.32884,123.89427],[10.32874,123.89413],[10.32815,123.89397],[10.32874,123.89413],[10.32884,123.89427],[10.32844,123.89481],[10.32834,123.89527],[10.32861,123.89737],[10.3269,123.89792],[10.32536,123.8981],[10.31998,123.89928],[10.31857,123.89994],[10.31753,123.89474],[10.31802,123.89508],[10.31871,123.89491],[10.31852,123.89437],[10.31813,123.89444],[10.31857,123.89438],[10.31871,123.89491],[10.31802,123.89508],[10.31753,123.89474],[10.31708,123.8933],[10.31254,123.89499],[10.31024,123.89542],[10.30991,123.89439],[10.30784,123.89593],[10.30747,123.89504],[10.30773,123.89482],[10.30747,123.89504],[10.30784,123.89593],[10.30483,123.89818],[10.30294,123.89823],[10.30208,123.89584],[10.29773,123.89741],[10.29731,123.896],[10.29346,123.89703],[10.29292,123.89436],[10.29249,123.89446]], streets: 'Pit-os Rd → Gen. Maxilom Ave → Carbon Public Market' }
  ];

  // Helper: interpolate along a corridor polyline at fraction t (0..1).
  // Arc-length cache: pre-computed cumulative distances for each corridor
  // array.  WeakMap keeps the cache alive as long as the corridor is used;
  // demoProbes() calls pointAlongRoute() up to 24x/frame, so this avoids
  // rebuilding the segment array on every single call.
  var _arcCache = new WeakMap();
  function _getArc(corridor) {
    var cached = _arcCache.get(corridor);
    if (cached) return cached;
    var segs = [], total = 0;
    for (var i = 1; i < corridor.length; i++) {
      var d = distKm({ lat: corridor[i - 1][0], lon: corridor[i - 1][1] },
                     { lat: corridor[i][0], lon: corridor[i][1] });
      segs.push(d);
      total += d;
    }
    var arc = { segs: segs, total: total };
    try { _arcCache.set(corridor, arc); } catch (e) { /* WeakMap full – rare */ }
    return arc;
  }

  function pointAlongRoute(corridor, t) {
    if (!corridor || corridor.length < 2) return corridor ? corridor[0] : [0, 0];
    t = Math.max(0, Math.min(1, t));
    var arc = _getArc(corridor);
    var target = t * arc.total;
    var acc = 0;
    for (var j = 0; j < arc.segs.length; j++) {
      if (acc + arc.segs[j] >= target || j === arc.segs.length - 1) {
        var frac = arc.segs[j] > 0 ? (target - acc) / arc.segs[j] : 0;
        return [
          corridor[j][0] + (corridor[j + 1][0] - corridor[j][0]) * frac,
          corridor[j][1] + (corridor[j + 1][1] - corridor[j][1]) * frac
        ];
      }
      acc += arc.segs[j];
    }
    return corridor[corridor.length - 1];
  }

  // Nearest point on a corridor to a given lat/lon (brute-force, <50 pts).
  function nearestPointOnRoute(lat, lon, corridor) {
    var best = null, bestDist = Infinity;
    for (var i = 0; i < corridor.length; i++) {
      var d = distKm({ lat: lat, lon: lon }, { lat: corridor[i][0], lon: corridor[i][1] });
      if (d < bestDist) { bestDist = d; best = corridor[i]; }
    }
    return best ? { lat: best[0], lon: best[1], distKm: bestDist } : null;
  }

  // Fast lookup: route code → ROUTES entry (demoProbes runs up to 60×/s).
  var ROUTE_BY_CODE = {};
  ROUTES.forEach(function (r) { ROUTE_BY_CODE[r.code] = r; });
  // Path lengths (km) cached once — measured on the SAME baked roads the
  // walkers ride, so demo speeds read true.
  var CORRIDOR_KM = {};
  function corridorKm(code) {
    if (CORRIDOR_KM[code] != null) return CORRIDOR_KM[code];
    var path = corridorPath(code);
    if (!path) return 0;
    var total = 0;
    for (var i = 1; i < path.length; i++) {
      total += distKm({ lat: path[i - 1][0], lon: path[i - 1][1] },
                      { lat: path[i][0], lon: path[i][1] });
    }
    CORRIDOR_KM[code] = total;
    return total;
  }

  // Corridor geometry: every ROUTES entry ships pre-baked OSRM street
  // geometry (r.road), so lines hug streets instead of chords and work
  // offline. The old live-fetch + localStorage snap pipeline was removed:
  // corridorPath() returned r.road FIRST for every route, so those fetched
  // results were written and never read (dead requests on every load).
  // Every draw path (traffic lines, plan fit, demo walkers) goes through
  // corridorPath() so lines and vehicles always agree.
  function corridorPath(code) {
    var r = ROUTE_BY_CODE[code];
    if (!r) return null;
    // Baked OSRM street geometry (always on-road, works offline),
    // then raw hand waypoints as the last resort.
    if (r.road && r.road.length >= 2) return r.road;
    return r.corridor;
  }

  // Real Cebu places for the hurried-student quick jump: bus terminals
  // and major CBRT/jeepney nodes (geocoded via OpenStreetMap Nominatim).
  var CEBU_PLACES = [
    { name: 'CSBT (South Bus)', lat: 10.29789, lon: 123.89347 },
    { name: 'North Bus Terminal', lat: 10.34876, lon: 123.91262 },
    { name: 'IT Park', lat: 10.33080, lon: 123.90683 },
    { name: 'Ayala Center', lat: 10.31781, lon: 123.90459 },
    { name: 'Fuente Osmeña', lat: 10.30927, lon: 123.89348 },
    { name: 'Capitol', lat: 10.31570, lon: 123.89094 },
    { name: 'SM City Cebu', lat: 10.31570, lon: 123.87725 },
    { name: 'SM Seaside', lat: 10.28182, lon: 123.88241 },
    { name: 'Colon (downtown)', lat: 10.29135, lon: 123.89074 },
    { name: 'Mandaue (NCRT)', lat: 10.33999, lon: 123.93022 },
    { name: 'Lapu-Lapu (Poblacion)', lat: 10.31169, lon: 123.94202 }
  ];

  var state = {
    feed: 'crowd-cebu',    // Cebu-first: the home crowd is the default
    centerMode: 'device',
    center: null,          // {lat, lon} — never leaves the device
    crowdRefreshMs: 2000,  // Cebu crowd polls every 2s
    failStreak: 0,         // consecutive failed polls (weak-signal backoff)
    lastTickAttempt: 0,    // ms of the last poll attempt (backoff math)
    vehicles: [],          // hydrated vehicles (either crowd probes or feeds)
    probes: [],            // crowd probes (hydrated)
    markers: {},
    routeFilter: '',
    sortMode: 'recent',   // 'recent' | 'nearest' | 'fastest' (fastest = less traffic)
    timer: null,
    ageTimer: null,        // 1s ticker for "x s ago" labels
    serverTime: null,
    shareWatch: null,      // sharer position watch (POSTs to /api/share)

    sharing: false,
    shareRole: 'driver',
    shareRoute: '',        // optional route code label (e.g. "13C")
    shareToken: null,
    shareLastPost: 0,
    sharePid: null,        // our own pseudonym (echoed by server)
    hiddenPids: {},        // our stopped pids: never shown again this page life
    shareStartAt: 0,       // session stats: when this trip's sharing began
    sharePosts: 0,         // session stats: probes successfully sent
    lastPostedFix: null,   // {lat, lon} of the last ACCEPTED fix (accuracy filters)
    lastPostedAt: 0,       // ms of the last accepted fix (glitch detection)
    youMarker: null,
    viewerAccCircle: null,
    lastSearchAt: 0,
    demo: false,           // demo mode: clearly-badged test vehicles
    demoSeed: Math.floor(Math.random() * 1000),
    bootAt: Date.now(),
    pageHidden: (typeof document !== 'undefined' && document.hidden) || false,
    selected: null,        // selected probe id (card tap → route line)
    sheet: 'peek',         // mobile bottom sheet: peek | half | full
    paused: false,         // pauses the 2s loop while tab is hidden
    viewerAt: 0,           // ms of last device-GPS read (re-read every 30 s)
    roadRouteEnabled: true,// route line follows ROADS (OSRM) vs straight line
    traffic: true,        // traffic corridors + summary overlay on the map
    route: null,           // cached road route for the selected probe
    routeAt: 0,            // ms when the route was fetched
    routeKey: '',          // 'sel|lat,lon|clat,clon' the route was built for
    routeFetching: '',     // key of the in-flight OSRM request (1 at a time)
    routeDrawnKey: '',      // what is currently drawn ('road:key'/'straight:key')
    // Offline-first: cached last feed + freshness
    lastFeedAt: 0,          // ms when the offline feed cache was saved
    // Trip plans (driver pre-entered routes + schedules)
    plans: [],              // [{id, routeCode, streets, departTime, tripLenMin, days, recurring, lastLoc, lastLocAt}]
    planEditOpen: false     // trip plan form visibility
  };

  /* ---------- offline feed cache ---------- */
  var FEED_CACHE_KEY = 'sakay-lastfeed-v1';

  function saveFeedCache(data) {
    try {
      localStorage.setItem(FEED_CACHE_KEY, JSON.stringify({ data: data, at: Date.now() }));
    } catch (e) { /* quota or private mode */ }
  }

  function loadFeedCache() {
    try {
      var raw = localStorage.getItem(FEED_CACHE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      state.lastFeedAt = obj.at || 0;
      return obj.data || null;
    } catch (e) { return null; }
  }

  /* ---------- trip plans (driver route/schedule entry) ---------- */
  var PLANS_KEY = 'sakay-plans-v1';

  // Bug fix: never trust stored JSON. A non-array (or a plan missing its
  // fields) used to throw inside renderPlans and kill the entire boot.
  function validPlan(p) {
    return p && typeof p === 'object' && typeof p.routeCode === 'string' && p.routeCode &&
      typeof p.id === 'string' && p.id;
  }
  function loadPlans() {
    try {
      var raw = localStorage.getItem(PLANS_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      state.plans = Array.isArray(parsed) ? parsed.filter(validPlan) : [];
    } catch (e) { state.plans = []; }
  }

  function savePlans() {
    try { localStorage.setItem(PLANS_KEY, JSON.stringify(state.plans)); } catch (e) {}
  }

  function addPlan(plan) {
    plan.id = 'plan-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    plan.lastLoc = null;
    plan.lastLocAt = 0;
    state.plans.push(plan);
    savePlans();
  }

  function deletePlan(id) {
    state.plans = state.plans.filter(function (p) { return p.id !== id; });
    savePlans();
    renderPlans();
  }

  // When the user is sharing as a driver, update the matching plan's lastLoc.
  function planTouchByRoute(lat, lon) {
    if (!state.sharing || state.shareRole !== 'driver' || !state.shareRoute) return;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) return;
    var code = String(state.shareRoute).toUpperCase();
    var updated = false;
    state.plans.forEach(function (p) {
      if (String((p && p.routeCode) || '').toUpperCase() === code) {
        p.lastLoc = { lat: lat, lon: lon };
        p.lastLocAt = Date.now();
        updated = true;
      }
    });
    if (updated) { savePlans(); renderPlans(); }
  }

  /* ---------- utilities ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Haversine distance in kilometres (computed on-device only).
  function distKm(a, b) {
    var rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad;
    var dLon = (b.lon - a.lon) * rad;
    var s1 = Math.sin(dLat / 2) * Math.sin(dLat / 2);
    var s2 = Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    // Clamp: antipodal points evaluate s1+s2 to ~1.0 and float error can
    // push it a hair over, making asin return NaN (poisoning sorts).
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s1 + s2)));
  }

  function fmtClock(ms) {
    var d = new Date(ms);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // Cryptographic random token for the sharing session (client-side only).
  function randomToken() {
    var bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    var s = '';
    for (var j = 0; j < 16; j++) s += ('0' + bytes[j].toString(16)).slice(-2);
    return s;
  }

  /* ---------- map ---------- */

  var map = L.map('map', {
    zoomControl: false, attributionControl: false,
    zoomSnap: 0.5, zoomDelta: 0.5,
    worldCopyJump: true,
    updateWhenIdle: false, updateWhenZooming: false,
    keepBuffer: 2
  });
  map.setView([10.2986, 123.8927], 12); // default: Cebu City
  // Controls sit BOTTOM-RIGHT (Google-Maps style): the zoom stack first,
  // the custom locate button floats just above it via CSS. Map credit lives
  // in Settings (one tap away) instead of on the map: the © OpenStreetMap
  // contributors link is legally required whenever their tiles are shown,
  // so it stays reachable there rather than vanishing entirely.
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  // Google-Maps-style centering on desktop: the floating panel overlays the
  // map's right side, so a plain setView parks the target pin BEHIND it.
  // These helpers shift the view west so the pin lands in the visible map
  // strip. Overlay mode = panel is absolutely positioned (desktop); the
  // mobile sheet (fixed) and landscape split (relative) need no shift.
  function panelOverlaysMap() {
    var panel = document.querySelector('.panel');
    if (!panel) return false;
    // Overlay mode = the panel is absolutely positioned over the full-bleed
    // map (desktop only). The mobile sheet (position: fixed) and the
    // landscape split-pane (position: relative) do not overlay the map
    // horizontally, so they need no westward shift.
    return getComputedStyle(panel).position === 'absolute';
  }
  function overlayShiftPx() {
    // How far the target must move WEST (px) so it centers in the visible
    // strip: half the panel's footprint (width + its 14px right gap).
    if (!panelOverlaysMap()) return 0;
    var panel = document.querySelector('.panel');
    return (panel.offsetWidth + 14) / 2;
  }
  // setView that compensates for the floating panel (desktop overlay only).
  function setViewBalanced(lat, lon, zoom, opts) {
    var z = (zoom != null) ? zoom : map.getZoom();
    var shift = overlayShiftPx();
    if (!shift) { map.setView([lat, lon], z, opts); return; }
    // Move the view CENTER east by shift/2 px so the target ends up
    // shift/2 px west of map-center = centered in the visible strip.
    var pt = map.project([lat, lon], z).add([shift / 2, 0]);
    map.setView(map.unproject(pt, z), z, opts);
  }
  // fitBounds that reserves the panel's strip (desktop overlay only).
  function fitBoundsBalanced(bounds, opts) {
    if (!panelOverlaysMap()) { map.fitBounds(bounds, opts); return; }
    var panel = document.querySelector('.panel');
    var pad = Object.assign({}, opts || {});
    var prevBottom = pad.paddingBottomRight || [0, 24];
    pad.paddingBottomRight = [panel.offsetWidth + 14 + 24, prevBottom[1]];
    map.fitBounds(bounds, pad);
  }

  var TILE_LIGHT = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" rel="noreferrer noopener" target="_blank">OpenStreetMap</a> contributors';
  var tileLayer = null;
  function setTiles() {
    // Single OSM source for both themes: dark recolors via CSS filter on
    // .leaflet-tile-pane — no third-party dark provider, no API key watermark.
    // Called ONCE at boot (theme switches never touch the tiles).
    if (tileLayer) {
      if (map.hasLayer(tileLayer)) return; // already on the map
      map.removeLayer(tileLayer);
    }
    tileLayer = L.tileLayer(TILE_LIGHT, { maxZoom: 19, attribution: TILE_ATTR }).addTo(map);
  }

  // Map overlay layers must exist before applyTheme() can recolor them.
  var routeLayer = L.layerGroup().addTo(map);   // Google-Maps-style line: you → selected driver
  var trafficLayer = L.layerGroup().addTo(map); // per-route congestion corridors
  var markerLayer = L.layerGroup().addTo(map);

  /* ---------- theme (light / dark / auto) ---------- */

  // The boot script in index.html already resolved the theme pre-paint.
  // Here we OWN the runtime: read the preference, create the map tiles for
  // the resolved theme (single load, no light-then-swap), keep the
  // status-bar tint meta in sync, and react to the device setting while in
  // Auto. Default LIGHT. Persistence key: 'sakay-theme'.
  var themePref = 'light'; // 'light' | 'dark' | 'auto'
  try { themePref = localStorage.getItem('sakay-theme') || 'light'; } catch (e) { /* stay light */ }

  function resolvedTheme() {
    if (themePref === 'light' || themePref === 'dark') return themePref;
    return (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }

  function applyTheme() {
    var t = resolvedTheme();
    var changed = document.documentElement.getAttribute('data-theme') !== t;
    document.documentElement.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0b0f16' : '#ffffff');
    // Tiles are ONE source (OSM); dark recolors them via the CSS filter on
    // the tile pane, so a theme switch never reloads the map — instant.
    // Recolor map overlays immediately on an actual switch (route
    // casing/line, traffic corridors) so the change feels instant instead
    // of lagging a tick.
    if (changed && state.center) {
      drawTrafficCorridors();
      if (state.selected) drawRouteLine();
    }
  }

  // Auto mode: follow the device setting live (addListener fallback for
  // pre-Safari-14 / old WebViews whose MediaQueryList has no addEventListener).
  if (window.matchMedia) {
    try {
      var mql = matchMedia('(prefers-color-scheme: dark)');
      var onThemeChange = function () {
        if (themePref === 'auto') applyTheme();
      };
      if (mql.addEventListener) mql.addEventListener('change', onThemeChange);
      else if (mql.addListener) mql.addListener(onThemeChange);
    } catch (e) { /* theming stays static — app still works */ }
  }

  // Create the tile layer FIRST (without it the map is an empty grey box),
  // then resolve the theme before wiring the control so the correct
  // basemap starts loading immediately.
  setTiles();
  applyTheme();

  wireSeg('theme-seg', function (val) {
    themePref = val === 'light' || val === 'dark' ? val : 'auto';
    try { localStorage.setItem('sakay-theme', themePref); } catch (e) { /* private mode */ }
    applyTheme();
  });
  setSeg('theme-seg', themePref);

  // Theme-aware brand hue for map overlays (fence circle, accuracy circle):
  // dark brightens the same blue so it stays visible on dark tiles.
  function brandHue() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? '#6f9ef5' : '#1557d0';
  }

  /* ---------- zero-knowledge centre (viewer) ---------- */

  // Re-read device GPS at most every 30 s (a walking person moves ~50 m in
  // 30 s; re-reading GPS on every 2 s tick would drain battery for nothing).
  // done(ok): ok=true means a REAL origin (GPS fix or user-chosen map
  // center). ok=false means we fell back (or kept the old center) because
  // GPS failed or is unavailable — callers must NOT reframe the map or the
  // geofence on a fallback, or one denied permission wipes every visible
  // probe and teleports the map to the city centre.
  function updateCenter(done) {
    var doneCalled = false;
    function safeDone(ok) {
      if (doneCalled) return;
      doneCalled = true;
      done(ok !== false);
    }
    // Safety: if GPS hangs (some broken WebViews never callback), force
    // the poll loop to continue after 10s so fetchFeed still fires.
    var safetyTimer = setTimeout(function () { safeDone(false); }, 10000);

    if (state.centerMode === 'device') {
      var stale = !state.center || (Date.now() - state.viewerAt > 30000);
      if (!stale && state.center) { clearTimeout(safetyTimer); safeDone(true); return; }
      if (navigator.geolocation && navigator.geolocation.getCurrentPosition) {
        navigator.geolocation.getCurrentPosition(
          function (pos) {
            clearTimeout(safetyTimer);
            state.center = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
            state.viewerAt = Date.now();
            safeDone(true);
          },
          function () {
            clearTimeout(safetyTimer);
            // Keep the last good center: overwriting it with the city
            // fallback would reframe the fence and hide every live probe.
            if (!state.center) {
              var v = CITY_VIEWS[state.feed];
              state.center = { lat: v.lat, lon: v.lon };
            }
            state.viewerAt = Date.now();
            safeDone(false);
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 30000 }
        );
      } else {
        clearTimeout(safetyTimer);
        // Same rule: never clobber a working center with the fallback.
        if (!state.center) {
          var v2 = CITY_VIEWS[state.feed];
          state.center = { lat: v2.lat, lon: v2.lon };
        }
        safeDone(false);
      }
    } else {
      clearTimeout(safetyTimer);
      var c = map.getCenter();
      state.center = { lat: c.lat, lon: c.lng };
      safeDone(true);
    }
  }

  // No geofence, by request: every synced probe is visible everywhere.
  // state.center still exists for honest distances, ETAs, nearest-sort and
  // the you-pin — it just never hides anything anymore.
  function routeFiltered(list) {
    if (!state.routeFilter) return list;
    var q = state.routeFilter.toLowerCase();
    return list.filter(function (v) {
      return String(v.route || '').toLowerCase().indexOf(q) !== -1;
    });
  }

  // Sort the visible list. Recent = lastLocationUpdatedAt desc (default,
  // works fully offline). Nearest = closest to you first (falls back to
  // recent when there is no position yet). Fastest = highest speed first,
  // i.e. the jeeps moving through less traffic; ties break by recency.
  function sortVehicles(list) {
    var arr = list.slice();
    if (state.sortMode === 'nearest' && state.center) {
      arr.sort(function (a, b) {
        var da = (a.lat == null) ? Infinity : distKm(state.center, a);
        var db = (b.lat == null) ? Infinity : distKm(state.center, b);
        if (da !== db) return da - db;
        return (b.ts || 0) - (a.ts || 0);
      });
    } else if (state.sortMode === 'fastest') {
      arr.sort(function (a, b) {
        var sa = (a.speedKph == null || !isFinite(a.speedKph)) ? -1 : a.speedKph;
        var sb = (b.speedKph == null || !isFinite(b.speedKph)) ? -1 : b.speedKph;
        if (sb !== sa) return sb - sa;
        return (b.ts || 0) - (a.ts || 0);
      });
    } else {
      arr.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    }
    return arr;
  }

  /* ---------- data fetch ---------- */

  // Hydrate crowd probes (from GET /api/share):
  // [pid, role, lat, lon, speedKph, heading, ts, label, demo, uid, nick, v]
  // uid/nick/v ride along only for account-linked rows (opt-in identity);
  // anonymous rows carry ''/''/0 and render exactly as before.
  function hydrateProbes(data) {
    return (data.probes || []).filter(function (row) {
      // A probe we stopped sharing must never come back from an in-flight
      // poll (snapshot taken before the server dropped it).
      return !state.hiddenPids[row[0]];
    }).map(function (row) {
      var demo = row[8] === true;
      return {
        id: row[0],
        role: row[1],
        route: row[7] ? String(row[7]) : (row[1] === 'driver' ? 'Shared (driver)' : 'Shared (passenger)'),
        lat: row[2],
        lon: row[3],
        bearing: row[5],
        speedKph: row[4],
        status: null,
        ts: row[6],
        demo: demo,
        label: row[7] || '',
        uid: row[9] || '',
        nick: row[10] || '',
        adminVerified: row[11] === 1
      };
    });
  }

  // NOTE (reverted v40 smoothing): viewer-side grace-keeping was REMOVED on
  // purpose. Holding vanished probes across polls resurrected just-stopped
  // rows on every restart and manufactured the exact duplicates users
  // reported. The feed is trusted as-is: 2 s polls over a 90 s TTL already
  // absorb replica lag and thin polls without inventing rows.
  function fetchFeed() {
    return fetchJSON('/api/share', 10000, { headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        state.probes = hydrateProbes(data);
        state.serverTime = data.serverTime;
        state.serverAt = Date.now();
        // Save to offline cache for later hydration.
        saveFeedCache(data);
        return data;
      });
  }

  /* ---------- sharing (opt-in crowdsourcing) ---------- */

  // Offline probe queue: a dead spot must not eat a driver's trail. Failed
  // POST bodies persist to localStorage (cap 15) and flush when connectivity
  // returns — the page-side half of the Background-Sync pattern, and the
  // half that works in every browser (SW sync tags are Chromium-only).
  // Honesty bound: queued probes older than 60 s are dropped at flush time
  // (server rows live 90 s; replaying ancient positions would mislead).
  var PROBE_QUEUE_KEY = 'sakay-probequeue-v1';
  var PROBE_QUEUE_MAX = 15;
  var PROBE_QUEUE_TTL = 60000;

  function loadProbeQueue() {
    try {
      var a = JSON.parse(localStorage.getItem(PROBE_QUEUE_KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function saveProbeQueue(q) {
    try { localStorage.setItem(PROBE_QUEUE_KEY, JSON.stringify(q.slice(-PROBE_QUEUE_MAX))); } catch (e) { /* quota */ }
  }
  function enqueueProbe(body) {
    if (!body || typeof body.lat !== 'number') return;
    var q = loadProbeQueue();
    body._at = Date.now();
    q.push(body);
    saveProbeQueue(q);
    updateOfflineBadge();
  }
  var flushInFlight = false;
  function flushProbeQueue() {
    if (flushInFlight) return;
    if (typeof fetch !== 'function') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    var now = Date.now();
    var fresh = loadProbeQueue().filter(function (it) {
      return it && it._at && (now - it._at) <= PROBE_QUEUE_TTL && typeof it.lat === 'number';
    });
    saveProbeQueue(fresh); // stale items die here, never replayed
    updateOfflineBadge();
    if (!fresh.length) return;
    flushInFlight = true;
    // The guard must release when the requests SETTLE, not when the loop
    // ends: resetting synchronously after forEach blocks nothing because
    // every POST is still in flight (online event + tick could double-flush
    // and duplicate reports).
    var sends = fresh.map(function (it) {
      var b = { token: it.token, role: it.role, lat: it.lat, lon: it.lon,
                speedKph: it.speedKph, heading: it.heading };
      if (it.label) b.label = it.label;
      // Preserve the opt-in account link so a replayed offline probe still
      // carries its nickname/verified badge instead of silently downgrading
      // to anonymous on the feed.
      if (it.link) b.link = it.link;
      return fetchJSON('/api/share', 10000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(b)
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          // Only a CONFIRMED acceptance clears the queue: 429/400 answers
          // are JSON too, and dropping the replay on any parseable body
          // silently discarded rate-limited probes (postProbe checks j.ok
          // the same way). Unconfirmed items stay until their 60 s TTL.
          if (!(r && r.ok) || !j || j.ok !== true) return;
          var q = loadProbeQueue().filter(function (x) {
            return !(x && x._at === it._at && x.token === it.token && x.lat === it.lat && x.lon === it.lon);
          });
          saveProbeQueue(q);
        });
      }).catch(function () { /* stays queued for the next flush */ });
    });
    Promise.all(sends).then(function () { flushInFlight = false; updateOfflineBadge(); });
  }

  // Share card is one button + one status line (role/route/plate live in
  // Settings). Untapped taps share anonymously: rotating pseudonym, no
  // account, plate never transmitted.
  function setShareUI() {
    var bar = $('contrib-bar');
    var btn = $('contrib-btn');
    var sub = $('contrib-sub');
    if (!bar || !btn) return;
    if (state.sharing) {
      bar.classList.add('sharing');
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = 'Stop Sharing';
      btn.classList.remove('pulse-idle');
      if (sub) sub.textContent = state.shareRole === 'driver'
        ? 'LIVE · anonymous jeep pin · tap Stop anytime'
        : 'LIVE · anonymous probe · tap Stop anytime';
    } else {
      bar.classList.remove('sharing');
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = 'Share my location';
      btn.classList.add('pulse-idle');
      if (sub) sub.textContent = 'Anonymous · off in one tap' + thanksText();
    }
    // Share card switch always names its destination (the way back) + the
    // Settings seg mirrors the same state.
    var swLabel = $('contrib-rolesw-label');
    if (swLabel) swLabel.textContent = state.shareRole === 'driver' ? 'Sharing as Driver' : 'Sharing as Passenger';
    var swBtn = $('contrib-rolesw-btn');
    if (swBtn) {
      var dest = state.shareRole === 'driver' ? 'Passenger' : 'Driver';
      swBtn.textContent = 'Switch to ' + dest;
      swBtn.setAttribute('aria-label', 'Switch sharing role to ' + dest);
    }
    syncRoleSeg();
    // Both roles label their trips now: drivers tag their jeep, waiting
    // passengers flag the route they need.
    var ri = $('contrib-route-input');
    if (ri) {
      ri.style.display = '';
      var ph = state.shareRole === 'driver' ? 'Route code, e.g. 13C' : 'Waiting for route, e.g. 13C';
      ri.setAttribute('placeholder', ph);
      ri.setAttribute('aria-label', state.shareRole === 'driver' ? 'Optional jeepney route code' : 'Which route are you waiting for?');
    }
    updatePlansVisibility();
  }

  // Contrib-note writer that skips identical rewrites (watchPosition can
  // fire every second; pointless DOM writes cost battery).
  function setShareNote(txt) {
    var sub = $('contrib-sub');
    if (sub && sub.textContent !== txt) sub.textContent = txt;
  }

  // Driver-only UI lives here (top level) so there is exactly ONE role-flip
  // handler in the whole app: the plate field and the registration form
  // exist only for the driver role. Passengers never see a plate box.
  function updateRegVisibility() {
    var show = state.shareRole === 'driver';
    var section = $('driver-reg-section');
    if (section) {
      section.style.display = show ? '' : 'none';
    }
    var plateRow = $('driver-id-row');
    if (plateRow) {
      plateRow.style.display = show ? '' : 'none';
    }
  }

  // Opening-screen role pills mirror state.shareRole both ways: paint from
  // state, and persist taps (same key Settings restores from).
  function syncRsRole() {
    var seg = $('rs-role');
    if (!seg) return;
    var pills = seg.querySelectorAll('button');
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.toggle('on', pills[i].getAttribute('data-role') === state.shareRole);
    }
  }

  // Settings role seg paints the same state (explicit pills, no blind
  // toggle: a mis-tap is fixed by tapping the other visible pill).
  function syncRoleSeg() {
    var seg = $('role-seg');
    if (!seg) return;
    var pills = seg.querySelectorAll('button');
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.toggle('on', pills[i].getAttribute('data-v') === state.shareRole);
    }
  }

  // THE single role setter: every role control (opening pills, Settings
  // seg, share card switch) funnels through here so persistence, UI sync
  // and the share restart stay in lockstep.
  function setRole(role) {
    if (role !== 'driver' && role !== 'passenger') return;
    if (role === state.shareRole) { syncRsRole(); syncRoleSeg(); return; }
    state.shareRole = role;
    try { localStorage.setItem(ROLE_KEY, state.shareRole); } catch (e) { /* private mode */ }
    // Role change: rotate the pseudonym so the role switch can't be linked.
    if (state.sharing) {
      stopSharing();
      startSharing();
    }
    setShareUI();
    updateRegVisibility();
    syncRsRole();
    syncRoleSeg();
  }

  // Mobile means touch hardware AND a mobile OS. Touchscreen laptops
  // report touch points but geolocate like desktops (coarse WiFi fixes), so
  // they get desktop thresholds and the WiFi fallback instead of phone-grade
  // expectations they can never meet.
  function isMobileDevice() {
    var touch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    if (!touch) return false;
    try { return /android|iphone|ipad|ipod|mobile/i.test(window.navigator.userAgent || ''); }
    catch (e) { return true; }
  }

  function postProbe(pos) {
    if (!state.sharing) return;
    // Hidden page = paused sharing (privacy: no background tracking, even
    // on platforms where watchPosition keeps firing while hidden).
    if (state.pageHidden) return;
    // Stop-then-start serialization: while the previous trip's stop request
    // is still in flight (max 3 s of patience), hold our first posts so the
    // old row is deleted BEFORE the new row is created — never overlapping
    // as a duplicate. After 3 s we post anyway (a hung stop must not wedge
    // sharing); the token-compared heal cleans up any straggler.
    var sf = state.stopFlight;
    if (sf && !sf.done && (Date.now() - (state.shareStartAt || Date.now()) < 3000)) return;
    // No movement auto-off, ever: sharing stops ONLY on an explicit Stop
    // tap, a role flip, a hidden tab (battery/privacy parking), or tab
    // close (exit beacon). A waiting passenger, a parked jeep, and a desk
    // PC all keep sharing — panning, zooming, and selecting vehicles never
    // touch the share session. Stale pins are impossible by construction:
    // the server drops rows after 90 s and the stationary repost below
    // refreshes live ones every 45 s.
    var kph = pos.coords.speed != null ? pos.coords.speed * 3.6 : null;
    var now = Date.now();
    var acc = (pos.coords.accuracy != null && isFinite(pos.coords.accuracy)) ? pos.coords.accuracy : null;
    var here = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    // 1) ACCURACY GATE: a >500 m blob (cell-tower fix indoors) must never
    // pose as a live jeep pin. Hold it with an honest note instead — the
    // user walks outdoors and the next fix lands. Desktop WiFi fixes can
    // report 500–1000 m; use a relaxed gate (1500 m) for non-touch devices
    // so desktop sharing actually works.  (Phone GPS is usually <50 m.)
    var isDesktop = !isMobileDevice();
    var accLimit = isDesktop ? 1500 : 500;
    if (acc != null && acc > accLimit) {
      setShareNote('Weak GPS fix (±' + Math.round(acc) + ' m) · move outdoors or near a window for an accurate pin');
      return;
    }
    // 2) STILLNESS FILTER: a parked phone's GPS wanders 10–30 m, spamming
    // jitter pins and fake speed. Inside the accuracy radius + slow = sit
    // still: skip the POST (clock untouched, so a real move sends instantly).
    // STATIONARY REPOST (all devices): a waiting passenger or desk PC would
    // otherwise decay off the server after 90 s while their UI still says
    // LIVE. So every 30 s we re-post even when still — three beats per TTL,
    // so one failed send never blinks the pin. Two quiet POSTs a minute
    // cost nothing next to the radio already spent on the GPS watch itself.
    if (state.lastPostedFix) {
      var movedM = distKm(state.lastPostedFix, here) * 1000;
      var stillR = Math.max(15, acc || 25);
      var forceRepost = (now - (state.lastPostedAt || 0)) >= 30000;
      if (!forceRepost && movedM < stillR && (kph == null || kph < 8)) return;
      // 3) GLITCH REJECTION: teleports (>150 km/h implied, disagreeing with
      // the reported speed) are GPS jumps, not jeeps — drop them so traffic
      // medians and ETAs stay truthful.
      var dtSec = (now - (state.lastPostedAt || 0)) / 1000;
      if (dtSec > 0) {
        var impliedKph = (movedM / 1000) / (dtSec / 3600);
        if (impliedKph > 150 && (kph == null || kph < impliedKph / 2)) return;
      }
    }
    // 4) ADAPTIVE RATE: fast movers report every 2.5 s (fresher fast pins),
    // everyone else every 4 s (battery + data courtesy).
    var interval = (kph != null && kph >= 30) ? 2500 : 4000;
    if (now - state.shareLastPost < interval) return;
    state.shareLastPost = now;
    var body = {
      token: state.shareToken,
      role: state.shareRole,
      lat: pos.coords.latitude,
      lon: pos.coords.longitude,
      speedKph: pos.coords.speed != null ? Math.round(pos.coords.speed * 3.6) : null,
      // 5) HEADING only when actually moving (still-phone headings spin).
      heading: (kph != null && kph >= 5 && pos.coords.heading != null) ? Math.round(pos.coords.heading) : null
    };
    // Waiting-passenger demand signal (JeePS "Wait a Ride" pattern): a
    // passenger's route label tells drivers someone needs THAT jeep here.
    if (state.shareRoute) {
      body.label = state.shareRoute;
    }
    // Linked identity (opt-in): attach a fresh account link token so our
    // rows carry nickname + verified badge. Anonymous when logged out or
    // when the link fetch fails — sharing never blocks on accounts.
    getLinkToken(function (link) {
      if (link) body.link = link;
      fetchJSON('/api/share', 10000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok) {
        // Update the matching trip plan's lastLoc when sharing as driver.
        planTouchByRoute(pos.coords.latitude, pos.coords.longitude);
        // Stale-trip heal (token-compared): a response belongs to THIS trip
        // only if its token is still the live one. A POST that was in flight
        // across a Stop, a Stop+Share tap, or a role flip would otherwise
        // land its row AFTER the stop and linger as a duplicate ghost for up
        // to 90 s. Comparing tokens (not just the sharing flag) closes every
        // permutation: stopped (token nulled), restarted (token replaced),
        // or flipped (token replaced). The dead row is deleted at once.
        if (body.token !== state.shareToken) {
          state.hiddenPids = state.hiddenPids || {};
          state.hiddenPids[j.pid] = true;
          state.probes = state.probes.filter(function (p) { return p.id !== j.pid; });
          state.vehicles = state.vehicles.filter(function (v) { return v.id !== j.pid; });
          // body.token (closure) is the exact token that created this
          // probe — state.shareToken already moved on or nulled.
          // Abortable like every other server-mutating post (a hung delete
          // must settle, never wedge a later trip).
          fetchJSON('/api/share', 10000, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'stop', token: body.token })
          }).catch(function () { /* decays in ≤90 s */ });
          renderCurrentView();
          return;
        }
        // Salt rotation hands us a new pid mid-trip: hide our own previous
        // pin at once so we never double ourselves locally (viewers drop the
        // orphan by server expiry).
        if (state.sharePid && state.sharePid !== j.pid) {
          state.hiddenPids = state.hiddenPids || {};
          state.hiddenPids[state.sharePid] = true;
        }
        state.sharePid = j.pid;
        state.sharePosts++;
        state.lastPostedFix = here;
        state.lastPostedAt = now;
        // Remember every pid the server has echoed for us this trip — the
        // rotating salt can assign us a new pid mid-trip (old row lingers
        // ≤90 s). On stop, ALL of them must vanish.
        state.sharePids = state.sharePids || {};
        state.sharePids[j.pid] = true;
        var sub = $('contrib-sub');
        if (sub) {
          // Transit-GO-style cost transparency: show the actual bytes out
          // so riders can see it costs less than one text message.
          // Live count comes from the last GET poll (state.probes) — the
          // Redis-backed POST response returns live: 0 by design (no HLEN
          // round-trip per report; halving sharer command cost matters on
          // the free tier).
          var kb = Math.round(state.sharePosts * 0.22 * 10) / 10;
          // Accuracy readout proves the pin quality to the sharer.
          var accTxt = (acc != null) ? ' · ±' + Math.round(acc) + ' m' : '';
          sub.textContent = 'LIVE ' + fmtClock(Date.now()) + accTxt + ' · ' + state.probes.length +
            ' sharing now · ' + kb + ' KB sent · tap Share to stop';
        }
      } else {
        // Server answered but refused the probe — say so, don't go silent.
        onProbeFailed(body);
      }
    }).catch(function () {
      // Offline: queue the probe — it flushes when connectivity returns.
      onProbeFailed(body);
    });
    }); // end getLinkToken
  }

  // A send that never landed: queue it AND tell the sharer plainly, so a
  // dead share never looks like a live one (the other #1 false alarm).
  function onProbeFailed(body) {
    // Stale-trip failures must neither queue nor rewrite the status: a dead
    // trip's retries would resurrect it as a ghost row on the next flush.
    if (!state.sharing || body.token !== state.shareToken) return;
    enqueueProbe(body);
    var sub = $('contrib-sub');
    if (sub) {
      var n = loadProbeQueue().length;
      sub.textContent = 'Trouble sending · ' + n + ' queued · will retry automatically · check connection';
    }
  }

  // One place that owns the sharer GPS watch (start + hidden-tab resume).
  function watchShare() {
    if (!navigator.geolocation || !navigator.geolocation.watchPosition) return;
    if (state.shareWatch != null || !state.sharing) return;
    // Desktop fallback: if enableHighAccuracy fails (some desktops return
    // POSITION_UNAVAILABLE or TIMEOUT), retry with highAccuracy=false so
    // the WiFi/IP fix can come through.  Keep the original watch alive —
    // the fallback replaces it.
    var highAccWatch = navigator.geolocation.watchPosition(
      postProbe,
      function (err) {
        var denied = err && (err.code === 1 || err.code === err.PERMISSION_DENIED);
        var sub = $('contrib-sub');
        if (denied) {
          stopSharing();
          if (sub) sub.textContent = 'Location is blocked \u00b7 allow it in the browser address bar (tap the lock icon), then tap Share again.';
          return;
        }
        // On desktop, if enableHighAccuracy fails, fall back to low-accuracy
        // (WiFi/IP) which is usually available.  Replace the failing watch.
        var isDesktop = !isMobileDevice();
        if (isDesktop && state.shareWatch != null && !state._lowAccFallback) {
          try { navigator.geolocation.clearWatch(state.shareWatch); } catch (e) {}
          state.shareWatch = null;
          state._lowAccFallback = true;
          state.shareWatch = navigator.geolocation.watchPosition(
            postProbe,
            function () { /* give up silently — both modes failed */ },
            { enableHighAccuracy: false, timeout: 30000, maximumAge: 10000 }
          );
          if (sub && state.sharing) sub.textContent = 'Trying WiFi location\u2026';
          return;
        }
        if (sub && state.sharing) {
          var iosHint = '';
          try { if (/iphone|ipad|ipod/i.test(window.navigator.userAgent || '')) iosHint = ' \u00b7 on iPhone turn on Precise Location for your browser'; } catch (e) {}
          sub.textContent = 'Waiting for a location fix\u2026 \u00b7 stay put with this tab open' + iosHint;
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
    );
    state.shareWatch = highAccWatch;
  }

  // Same-tab double guard: two tabs sharing from ONE browser mint two pins
  // at one spot (indistinguishable from a real duplicate on viewers).
  // Leadership heartbeat in localStorage; a second tab backs off with an
  // honest note instead of doubling. Crashed tabs stop beating, so a fresh
  // tab takes over after 15 s of silence. Other devices and browsers keep
  // their own storage and are never affected.
  var TRIP_LEAD_KEY = 'sakay-trip-lead';
  function tripLeadId() {
    if (!state.tabId) {
      try {
        var sid = sessionStorage.getItem('sakay-tab-id');
        if (!sid) { sid = randomToken().slice(0, 12); sessionStorage.setItem('sakay-tab-id', sid); }
        state.tabId = sid;
      } catch (e) {
        state.tabId = 'mem' + String(Math.random()).slice(2, 10);
      }
    }
    return state.tabId;
  }
  function readTripLead() {
    try {
      var raw = localStorage.getItem(TRIP_LEAD_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.id || typeof o.at !== 'number') return null;
      return o;
    } catch (e) { return null; }
  }
  // True when THIS tab may share now (claims leadership as a side effect).
  function claimTripLead() {
    var me = tripLeadId();
    var lead = readTripLead();
    if (lead && lead.id !== me && (Date.now() - lead.at) < 15000) return false;
    try { localStorage.setItem(TRIP_LEAD_KEY, JSON.stringify({ id: me, at: Date.now() })); } catch (e) {}
    return true;
  }
  function beatTripLead() {
    // Heartbeat + deterministic yield: if another live tab holds the lead
    // and its id sorts higher, THIS tab stands down (both tabs compute the
    // same winner, so no flap).
    var me = tripLeadId();
    var lead = readTripLead();
    if (lead && lead.id !== me && (Date.now() - lead.at) < 15000) {
      if (lead.id > me) {
        stopSharing();
        var sub = $('contrib-sub');
        if (sub) sub.textContent = 'Sharing continues in your other tab · this one stood down to avoid a duplicate pin.';
        return;
      }
    }
    try { localStorage.setItem(TRIP_LEAD_KEY, JSON.stringify({ id: me, at: Date.now() })); } catch (e) {}
  }
  function releaseTripLead() {
    try {
      var lead = readTripLead();
      if (lead && lead.id === tripLeadId()) localStorage.removeItem(TRIP_LEAD_KEY);
    } catch (e) {}
  }

  function startSharing() {
    if (!navigator.geolocation || !navigator.geolocation.watchPosition) {
      // Silent inline note instead of a popup (popups train users to deny).
      var sub0 = $('contrib-sub');
      if (sub0) sub0.textContent = 'This browser cannot share location · try Chrome, Edge, Safari, or Firefox.';
      return;
    }
    if (!claimTripLead()) {
      var subL = $('contrib-sub');
      if (subL) subL.textContent = 'Already sharing in another tab · close it there first to avoid a duplicate pin.';
      return;
    }
    state.shareToken = randomToken(); // new pseudonym session per trip
    // Remember this tab's token across reloads/crashes so boot can scrub
    // the ghost (reopening used to show your own stale probe as a stranger).
    try { sessionStorage.setItem('sakay-last-token', state.shareToken); } catch (e) { /* private mode */ }
    // A previous trip stopped <90 s ago may still own its row (failed or
    // slow stop): re-fire its delete NOW, on the same flight scheme, so it
    // can never sit beside our first posts as a duplicate. Idempotent.
    var ls = state.lastStop;
    if (ls && ls.token && (Date.now() - ls.at) < 90000) {
      (function (tok2) {
        var flight2 = state.stopFlight = { done: false };
        fetchJSON('/api/share', 10000, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'stop', token: tok2 })
        }).catch(function () { /* decay covers the rest */ })
          .then(function () { flight2.done = true; });
      })(ls.token);
    }
    state.shareLastPost = 0;
    state.lastPostedFix = null;
    state.lastPostedAt = 0;
    state._lowAccFallback = false;
    state.sharePids = {};             // fresh pid trail for this trip
    state.sharePosts = 0;             // trip stats (KB-sent display)
    state.shareStartAt = Date.now();
    state.sharing = true;
    setShareUI();
    watchShare();
    // Instant first pin (cold-start mask): a phone GPS can need 30 s to
    // minutes for its first fix (cold start, indoors, urban canyon) while
    // desktop WiFi answers instantly — that physics gap is why one role or
    // device "appears slow". If the viewer fix is fresh (<60 s) and real
    // (device GPS with accuracy — never a map-center guess), post it NOW
    // through the normal pipeline: accuracy, stillness, glitch, cadence
    // and stop-flight gates all still apply, and the live watch corrects
    // the pin within seconds.
    var sub1 = $('contrib-sub');
    if (sub1) sub1.textContent = 'Starting… waiting for GPS fix';
    if (state.centerMode === 'device' && state.center && state.center.acc != null &&
        (Date.now() - (state.viewerAt || 0)) < 60000) {
      try {
        postProbe({ coords: {
          latitude: state.center.lat,
          longitude: state.center.lon,
          accuracy: state.center.acc,
          speed: null,
          heading: null
        } });
      } catch (e) { /* the watch delivers the real fix shortly */ }
    }
  }

  function stopSharing() {
    // Bank this trip toward the lifetime thanks counter (60 s+ counts —
    // role-switch restarts and pocket taps don't inflate it).
    try {
      var dur = Date.now() - (state.shareStartAt || Date.now());
      if (state.sharing && dur >= 60000) {
        var th = loadThanks();
        th.trips++;
        th.ms += dur;
        localStorage.setItem(THANKS_KEY, JSON.stringify(th));
      }
    } catch (e) { /* counter is best-effort */ }
    state.sharing = false;
    releaseTripLead();
    if (state.shareWatch != null) {
      try { navigator.geolocation.clearWatch(state.shareWatch); } catch (e) { /* already gone */ }
      state.shareWatch = null;
    }
    // Tell the server to drop our probe NOW instead of letting it linger
    // for the full 90 s decay window. Fire-and-forget: if this request
    // fails (offline, tab closing), the probe decays on its own within
    // 90 s — same behavior as before this existed.
    if (state.shareToken) {
      var tok = state.shareToken;
      var pids = state.sharePids || {};
      var pid = state.sharePid;
      if (pid) pids[pid] = true;
      // From this instant, never show our own probe(s) again — even if an
      // in-flight poll returns a snapshot taken before the server removed
      // it, or an older salt-window row is still decaying, the card/pin
      // must vanish with the button tap.
      state.hiddenPids = state.hiddenPids || {};
      Object.keys(pids).forEach(function (k) { state.hiddenPids[k] = true; });
      // Track the stop in flight (done-flag, never nulled: rapid
      // stop/start/stop storms stay ordered). postProbe holds first posts
      // until this settles (or 3 s pass).
      // Remember this stop: if the next trip starts within 90 s, its first
      // act is re-firing THIS delete (a failed or slow stop must not leave
      // the old row beside the new one — the toggle duplicate). Idempotent:
      // re-deleting an already-deleted row is a no-op.
      state.lastStop = { token: tok, at: Date.now() };
      var flight = state.stopFlight = { done: false };
      fetchJSON('/api/share', 10000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop', token: tok })
      }).catch(function () { /* offline: probe decays in ≤90 s anyway */ })
        .then(function () { flight.done = true; });
      // Drop this trip's queued replays: flushing them later would resurrect
      // the dead trip as a ghost row for up to 90 s (a second duplicate).
      try {
        var qq = loadProbeQueue().filter(function (it) { return !it || it.token !== tok; });
        saveProbeQueue(qq);
      } catch (e) { /* best-effort */ }
      // Immediate visual update: strip our probe(s) from the merged list
      // and re-render without waiting for the next 2 s poll.
      state.probes = state.probes.filter(function (p) { return !pids[p.id]; });
      state.vehicles = state.vehicles.filter(function (v) { return !pids[v.id]; });
      // Scrub the offline feed cache too: otherwise the next boot (offline,
      // or before the first online poll) rehydrates our own stopped probe
      // from localStorage and renders it as an anonymous stranger.
      try {
        var cached = JSON.parse(localStorage.getItem(FEED_CACHE_KEY) || 'null');
        if (cached && cached.data && Array.isArray(cached.data.probes)) {
          cached.data.probes = cached.data.probes.filter(function (row) { return !pids[row[0]]; });
          localStorage.setItem(FEED_CACHE_KEY, JSON.stringify(cached));
        }
      } catch (e) { /* best-effort */ }
      if (pid && state.selected === pid) {
        state.selected = null;
        clearRouteObjects();
      }
      renderCurrentView();
    }
    state.shareToken = null;
    state.sharePid = null;
    try { sessionStorage.removeItem('sakay-last-token'); } catch (e) { /* private mode */ }
    setShareUI();
  }

  $('contrib-btn').addEventListener('click', function () {
    if (state.sharing) stopSharing();
    else startSharing();
  });

  // The ONE AND ONLY role-flip handler: flip, rotate the pseudonym so the
  // role switch can't be linked, repaint the card, re-gate driver-only UI.
  // (setShareUI owns the status text, so the thanks counter survives flips.)
  wireSeg('role-seg', function (val) { setRole(val); });
  // Share card role switch: the button always names its DESTINATION
  // ("Switch to Passenger"), so a mis-tap is undone by tapping again —
  // no Settings dive needed to go back.
  var roleSw = $('contrib-rolesw-btn');
  if (roleSw) roleSw.addEventListener('click', function () {
    setRole(state.shareRole === 'driver' ? 'passenger' : 'driver');
  });

  var routeInput = $('contrib-route-input');
  if (routeInput) {
    routeInput.addEventListener('input', function () {
      state.shareRoute = this.value.replace(/[^\w\s\-.()/]/g, '').slice(0, 24);
    });
  }

  // Hidden tab = GPS watch fully parked (battery research rule #1: remove
  // location updates when not needed — skipping POSTs is not enough, the
  // chip stays hot while a watch is registered). Privacy holds too: nothing
  // is even acquired while away. The watch resumes when you come back.
  document.addEventListener('visibilitychange', function () {
    state.pageHidden = document.hidden;
    if (document.hidden && state.sharing) {
      if (state.shareWatch != null) {
        try { navigator.geolocation.clearWatch(state.shareWatch); } catch (e) { /* already gone */ }
        state.shareWatch = null;
      }
      var sub0 = $('contrib-sub');
      if (sub0) sub0.textContent = 'Paused · page hidden. GPS off, nothing is sent while you are away.';
    } else if (!document.hidden && state.sharing) {
      state.shareLastPost = 0; // post immediately on return
      watchShare();
      var sub = $('contrib-sub');
      if (sub) sub.textContent = 'Back LIVE · sharing resumed';
    }
  });

  // Exit-time stop that SURVIVES page teardown: plain fetch() is cancelled
  // by the browser mid-unload (the ghost-probe bug — you closed the app but
  // stayed on everyone's list for 90 s). sendBeacon outlives the page.
  function sendStopBeacon() {
    if (!state.shareToken) return false;
    var payload = JSON.stringify({ action: 'stop', token: state.shareToken });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon('/api/share', payload)) return true;
    } catch (e) { /* fall through to keepalive fetch */ }
    try {
      fetch('/api/share', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).catch(function () { /* 90 s decay is the backstop */ });
      return true;
    } catch (e) { return false; }
  }

  window.addEventListener('pagehide', function () {
    if (state.sharing) {
      sendStopBeacon();
      state.sharing = false;
      state.shareToken = null;
      // Repaint now: on back-forward-cache restore the page comes back with
      // sharing already false — the button must say Share, not Stop.
      try { setShareUI(); } catch (e) { /* teardown: best-effort */ }
    }
  });

  /* ---------- demo vehicles (clearly-badged test probes) ---------- */

  // Deterministic pseudo-random from seed + t (no Math.random jitter per
  // render — positions are stable for a given clock time).
  function demoRand(seed) {
    var x = Math.sin(seed * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  }

  // One demo vehicle per route, walking the corridor with time; t = seconds
  // since page load. Returns crowd-probe-shaped objects (demo: true).
  // Uses the cached corridor length (no per-frame distance math) and a real
  // heading from the corridor segment so direction arrows render again.
  function demoProbes(t) {
    if (!state.demo) return [];
    var out = [];
    var now = Date.now();
    DEMO_ROUTES.forEach(function (r, i) {
      // Walk the SAME path the map draws (snapped when cached) so demo
      // jeeps ride exactly on their traffic lines.
      var corridor = corridorPath(r.code) || (ROUTE_BY_CODE[r.code] ? ROUTE_BY_CODE[r.code].corridor : [r.a, r.b]);
      var kmTotal = corridorKm(r.code) || distKm(
        { lat: corridor[0][0], lon: corridor[0][1] },
        { lat: corridor[corridor.length - 1][0], lon: corridor[corridor.length - 1][1] });
      if (!kmTotal || !isFinite(kmTotal)) kmTotal = 1;
      var lapSec = (kmTotal / r.kph) * 3600;
      var phase = ((t * 1000 + state.demoSeed * 977 + i * 13000) % (2 * lapSec * 1000)) / 1000;
      var going = phase < lapSec;
      var frac = going ? phase / lapSec : 2 - (phase / lapSec);
      // Heading from the segment BEHIND the probe (direction of travel).
      // The old ahead-probe collapsed to 0° at corridor ends (turnaround),
      // snapping the arrow north for a frame every lap.
      var path = going ? corridor : corridor.slice().reverse();
      var pt = pointAlongRoute(path, frac);
      var back = Math.max(0, frac - 0.004);
      var heading;
      if (back < frac) {
        var pb = pointAlongRoute(path, back);
        heading = bearingFrom([pb[0], pb[1]], [pt[0], pt[1]]);
      } else {
        // Start of path: nothing behind yet, probe ahead instead.
        var pa = pointAlongRoute(path, Math.min(1, frac + 0.004));
        heading = bearingFrom([pt[0], pt[1]], [pa[0], pa[1]]);
      }
      var midBias = Math.sin(frac * Math.PI);
      var kph = Math.max(4, Math.round(r.kph * (0.55 + 0.45 * midBias) + (demoRand(i + Math.floor(t / 10)) - 0.5) * 6));
      // Live destination (wayfinding research: pair the code with where it
      // is headed — "13C to Colon" beats a bare "13C").
      var rinfo = ROUTE_BY_CODE[r.code];
      out.push({
        id: 'demo-' + r.code,
        role: 'driver',
        route: r.code,
        label: r.code,
        lat: pt[0],
        lon: pt[1],
        bearing: heading,
        speedKph: kph,
        status: null,
        ts: now,
        demo: true,
        dest: rinfo ? (going ? rinfo.to : rinfo.from) : ''
      });
    });
    return out;
  }

  // Great-circle bearing from point a to point b (degrees 0-360).
  function bearingFrom(a, b) {
    var φ1 = a[0] * Math.PI / 180, φ2 = b[0] * Math.PI / 180;
    var Δλ = (b[1] - a[1]) * Math.PI / 180;
    var y = Math.sin(Δλ) * Math.cos(φ2);
    var x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  /* ---------- ETA + distance (viewer ↔ probe, on-device) ---------- */

  // Is the current center a REAL origin (device GPS or user-picked map
  // center)? If GPS was denied we fall back to the city centre — ETAs then
  // measure from "Cebu City centre", not from you, and the UI must say so.
  function centerIsReal() {
    if (!state.center) return false;
    return !!(state.center.acc || state.centerMode === 'map');
  }

  // Distance from the viewer's position to a probe, in km (never transmitted).
  function etaFor(v) {
    if (!state.center || v.lat == null || v.lon == null) return null;
    var km = distKm(state.center, v);
    if (!isFinite(km) || km < 0) return null;
    var walkMin = Math.max(1, Math.ceil(km / 4.8 * 60)); // avg walking 4.8 km/h (round up: early is fine, late is a missed jeep)
    if (v.role === 'driver' && v.speedKph != null && isFinite(v.speedKph) && v.speedKph >= 5) {
      // Jeep ETA assumes the vehicle keeps its current speed toward you
      // (straight-line lower bound, honestly labeled as estimate). Rounded
      // UP — a late jeep loses the trip; an early one is a gift.
      var vehMin = Math.max(1, Math.ceil(km / v.speedKph * 60));
      return { km: km, walkMin: walkMin, vehMin: vehMin };
    }
    return { km: km, walkMin: walkMin, vehMin: null };
  }

  // The "nearest" pick: prefer the nearest DRIVER (that is who you wait for);
  // fall back to the nearest probe of any role if no driver is visible.
  function nearestVehicleTo(list) {
    var best = null, bestKm = Infinity;
    var bestAny = null, bestAnyKm = Infinity;
    if (!state.center) return null;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v.lat == null) continue;
      var km = distKm(state.center, v);
      if (v.role === 'driver' && km < bestKm) { bestKm = km; best = v; }
      if (km < bestAnyKm) { bestAnyKm = km; bestAny = v; }
    }
    return best || bestAny;
  }

  function fmtKm(km) {
    if (!isFinite(km) || km < 0) km = 0;
    if (km < 1) return Math.round(km * 1000) + ' m';
    return (Math.round(km * 10) / 10) + ' km';
  }

  /* ---------- traffic estimation (floating-car method) ---------- */

  // Traffic class from a median speed (floating-car-data practice: probe
  // speeds collapse into a qualitative scale — heavy / moderate / flowing —
  // mirroring LOS-style bands used in FCD literature for urban arterials).
  function trafficClassForSpeed(median) {
    if (median < 10) return { label: 'Heavy traffic', cls: 'traffic-heavy' };
    if (median < 25) return { label: 'Moderate traffic', cls: 'traffic-moderate' };
    return { label: 'Flowing', cls: 'traffic-flowing' };
  }

  function medianOf(sortedSpeeds) {
    var n = sortedSpeeds.length;
    if (!n) return null;
    var mid = Math.floor(n / 2);
    return n % 2 ? sortedSpeeds[mid] : Math.round((sortedSpeeds[mid - 1] + sortedSpeeds[mid]) / 2);
  }

  // Median probe speed → traffic class. With <3 probes we show "no data"
  // rather than a misleading guess (low probe penetration is the known
  // weak point of floating-car estimation).
  function trafficFromProbes(list) {
    var speeds = [];
    list.forEach(function (p) {
      if (p.speedKph != null && p.speedKph >= 0) speeds.push(p.speedKph);
    });
    if (speeds.length < 3) {
      return { label: 'No traffic read yet', cls: 'traffic-none', n: speeds.length,
               hint: 'Needs 3+ probes sharing · tap Share to be one!' };
    }
    speeds.sort(function (a, b) { return a - b; });
    var median = medianOf(speeds);
    var c = trafficClassForSpeed(median);
    return { label: c.label, cls: c.cls, n: speeds.length, median: median };
  }

  // Off-branch shares the same dirty-check so the hidden pill never
  // flashes stale text when toggled back on.
  function renderTrafficOff(el) {
    if (el._trafficOn !== false) {
      el._trafficOn = false;
      el._lastTrafficHtml = null;
      el.classList.remove('show');
      el.innerHTML = '';
    }
  }
  function renderTraffic() {
    var el = $('traffic-summary');
    if (!el) return;
    if (!state.traffic || state.feed !== 'crowd-cebu') { renderTrafficOff(el); return; }
    el._trafficOn = true;
    // Real sharers AND demo probes feed the read, so Demo mode shows a live
    // picture too. Honesty rule: a demo-only read is badged "demo data" and
    // demo probes never inflate the real-probe count.
    var list = state.vehicles;
    var real = 0, i;
    for (i = 0; i < list.length; i++) { if (!list[i].demo) real++; }
    var t = trafficFromProbes(list);
    var html = '<span class="traffic-pill ' + t.cls + '">' + esc(t.label) + '</span>';
    if (t.median != null) html += '<span>median ' + esc(t.median) + ' km/h</span>';
    if (t.n != null) html += '<span>· ' + esc(t.n) + ' probe' + (t.n === 1 ? '' : 's') + '</span>';
    if (list.length > 0 && real === 0) html += '<span>· demo data</span>';
    else if (t.hint) html += '<span>· ' + esc(t.hint) + '</span>';
    // Per-route breakdown: median speed per route code, busiest routes
    // first (max 4), so riders see WHICH corridors are congested.
    var byRoute = {};
    list.forEach(function (p) {
      if (p.speedKph == null || p.speedKph < 0) return;
      var k = String(p.route || '?');
      // Unlabeled probes hydrate as "Shared (driver/passenger)" — that is
      // not a corridor, so it must never become a per-route pill.
      if (k.indexOf('Shared (') === 0) return;
      if (!byRoute[k]) byRoute[k] = [];
      byRoute[k].push(p.speedKph);
    });
    var routes = Object.keys(byRoute).map(function (k) {
      var s = byRoute[k].slice().sort(function (a, b) { return a - b; });
      return { code: k, n: s.length, median: medianOf(s) };
    }).sort(function (a, b) { return b.n - a.n; }).slice(0, 4);
    routes.forEach(function (r) {
      var c = trafficClassForSpeed(r.median);
      html += '<span class="traffic-pill traffic-mini ' + c.cls + '">' +
        esc(r.code) + ' ' + esc(r.median) + '</span>';
    });
    // Dirty-checked like the cards: identical HTML must not rewrite the DOM
    // every 2 s (layout churn + screen-reader re-announce for zero change).
    var full = html + (state.trafficCorridors > 0 ? '<span>· lines on map</span>' : '');
    if (el._lastTrafficHtml !== full) {
      el._lastTrafficHtml = full;
      el.innerHTML = full;
    }
    if (!el.classList.contains('show')) el.classList.add('show');
  }

  // Paint the traffic read ONTO the map: each route corridor with live data
  // gets a congestion-colored line (same <10/<25 thresholds as the pills,
  // brightened for dark tiles). Routes with no probes stay undrawn so the
  // map never fills with meaningless grey. Demo-only corridors get a demo
  // tooltip suffix. Count is kept for the summary's "lines on map" hint.
  // Persistent corridor layers keyed by route code — reused across ticks so
  // Leaflet only calls setLatLngs / setStyle instead of destroying and
  // recreating 24 SVG/DOM elements every 2 seconds.  Objects are added on
  // first draw and removed once a route goes quiet.
  var _corrLayers = {};  // code -> { line, chev, termA, termB, tipTxt }

  // Drop every corridor layer (used when the overlay is toggled off and on
  // theme switches that need a clean repaint).
  function clearTrafficCorridors() {
    if (!window.L) return;
    Object.keys(_corrLayers).forEach(function (code) {
      var rec = _corrLayers[code];
      if (rec.line) trafficLayer.removeLayer(rec.line);
      if (rec.chev) trafficLayer.removeLayer(rec.chev);
      if (rec.termA) trafficLayer.removeLayer(rec.termA);
      if (rec.termB) trafficLayer.removeLayer(rec.termB);
      delete _corrLayers[code];
    });
    state.trafficCorridors = 0;
  }

  function drawTrafficCorridors() {
    state.trafficCorridors = 0;
    if (!window.L) return;
    // Overlay toggle (map customization): when off, clear any drawn lines
    // and draw nothing — the pills stay hidden via renderTraffic.
    if (!state.traffic) { clearTrafficCorridors(); return; }
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var list = state.vehicles;
    var byRoute = {};
    list.forEach(function (p) {
      if (p.speedKph == null || p.speedKph < 0 || !p.route) return;
      var k = String(p.route);
      // Same unlabeled-probe guard as renderTraffic: "Shared (...)" rows
      // carry no corridor meaning, so they draw no line.
      if (k.indexOf('Shared (') === 0) return;
      if (!byRoute[k]) byRoute[k] = { speeds: [], real: 0 };
      byRoute[k].speeds.push(p.speedKph);
      if (!p.demo) byRoute[k].real++;
    });

    var active = {};

    ROUTES.forEach(function (r) {
      var b = byRoute[r.code];
      if (!b || !b.speeds.length) return;
      var s = b.speeds.slice().sort(function (a, b2) { return a - b2; });
      var med = medianOf(s);
      if (med == null) return;
      var color = med < 10
        ? (dark ? '#f46d5d' : '#b3261e')
        : (med < 25 ? (dark ? '#e5b76a' : '#96601a') : (dark ? '#3ecf8e' : '#0e7a44'));
      var path = corridorPath(r.code) || r.corridor;
      var tipTxt = r.code + ' \u00b7 ' + med + ' km/h' + (b.real === 0 ? ' \u00b7 demo' : '');
      active[r.code] = true;

      var rec = _corrLayers[r.code];
      if (!rec) {
        // First draw: create persistent objects and add to the layer.
        var line = L.polyline(path, {
          color: color, weight: 5, opacity: dark ? 0.85 : 0.7,
          lineCap: 'round', lineJoin: 'round'
        }).addTo(trafficLayer).bindTooltip(tipTxt, { direction: 'top', sticky: true });

        var chev = null, termA = null, termB = null;
        try {
          var midA = pointAlongRoute(path, 0.485);
          var midB = pointAlongRoute(path, 0.515);
          var mid = pointAlongRoute(path, 0.5);
          var bearing = Math.round(bearingFrom([midA[0], midA[1]], [midB[0], midB[1]]));
          chev = L.marker([mid[0], mid[1]], {
            icon: L.divIcon({
              className: 'corr-arrow-wrap',
              html: '<span class="corr-arrow" style="transform: rotate(' + bearing + 'deg); border-bottom-color: ' + color + '"></span>',
              iconSize: [0, 0]
            }),
            interactive: false, keyboard: false
          }).addTo(trafficLayer);
          var termStyle = { radius: 5, color: color, weight: 3, fillColor: '#ffffff', fillOpacity: 1 };
          termA = L.circleMarker([path[0][0], path[0][1]], termStyle).addTo(trafficLayer)
            .bindTooltip(r.code + ' starts: ' + r.from, { direction: 'top', sticky: true });
          var last = path[path.length - 1];
          termB = L.circleMarker([last[0], last[1]], termStyle).addTo(trafficLayer)
            .bindTooltip(r.code + ' ends: ' + r.to, { direction: 'top', sticky: true });
        } catch (e) { /* garnish never breaks the line */ }

        _corrLayers[r.code] = { line: line, chev: chev, termA: termA, termB: termB, tipTxt: tipTxt };
      } else {
        // Update existing: geometry + style in place (no DOM create/destroy).
        rec.line.setLatLngs(path);
        rec.line.setStyle({ color: color, opacity: dark ? 0.85 : 0.7 });
        if (rec.line._tooltip) rec.line._tooltip.setContent(tipTxt);
        try {
          var midA2 = pointAlongRoute(path, 0.485);
          var midB2 = pointAlongRoute(path, 0.515);
          var mid2 = pointAlongRoute(path, 0.5);
          var bearing2 = Math.round(bearingFrom([midA2[0], midA2[1]], [midB2[0], midB2[1]]));
          if (rec.chev) {
            rec.chev.setLatLng([mid2[0], mid2[1]]);
            var chevEl = rec.chev.getElement();
            if (chevEl) { var sp = chevEl.querySelector('.corr-arrow'); if (sp) { sp.style.borderBottomColor = color; sp.style.transform = 'rotate(' + bearing2 + 'deg)'; } }
          }
          if (rec.termA) { rec.termA.setLatLng([path[0][0], path[0][1]]); rec.termA.setStyle({ color: color }); }
          if (rec.termB) { var last2 = path[path.length - 1]; rec.termB.setLatLng([last2[0], last2[1]]); rec.termB.setStyle({ color: color }); }
        } catch (e) { /* garnish is best-effort */ }
      }
      state.trafficCorridors++;
    });

    // Remove corridors that no longer have data.
    Object.keys(_corrLayers).forEach(function (code) {
      if (!active[code]) {
        var rec = _corrLayers[code];
        if (rec.line) trafficLayer.removeLayer(rec.line);
        if (rec.chev) trafficLayer.removeLayer(rec.chev);
        if (rec.termA) trafficLayer.removeLayer(rec.termA);
        if (rec.termB) trafficLayer.removeLayer(rec.termB);
        delete _corrLayers[code];
      }
    });
  }

  /* ---------- rendering ---------- */

  // Age of a probe in seconds (server clock offset corrected).
  function ageSec(ts) {
    var now = state.serverTime ? (state.serverTime + (Date.now() - state.serverAt)) : Date.now();
    return Math.max(0, Math.round((now - ts) / 1000));
  }
  function ageClass(sec) {
    if (sec <= 15) return 'fresh';
    if (sec <= 45) return 'recent';
    return 'stale';
  }

  // Keyed DOM: each probe id keeps ONE <li> across ticks — we create missing
  // nodes, patch changed text, and remove gone nodes. No full innerHTML
  // rebuild every 2 s (that destroyed scroll position, focus, and caused
  // layout thrash). This is the single biggest performance win in the app.
  var vehDom = {};    // id -> { li }
  var vehOrder = [];

  // Human duration from minutes: "3 min", "1 h 05", "1 d 2 h", "2 d 14 h"…
  // Never a bare "90 min" wall — compact and honest about its precision.
  // ROUNDS UP on purpose: an ETA that arrives early is a pleasant
  // surprise; an ETA that arrives late made you miss the jeep (Transit's
  // ETA benchmark treats early as the failure case — we bias the other
  // way). Defensive: null/NaN/negative all degrade to a safe floor.
  function fmtDur(min) {
    min = Number(min);
    if (!isFinite(min) || min < 1) min = 1;
    min = Math.ceil(min);
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    if (h < 24) return m ? h + ' h ' + (m < 10 ? '0' + m : m) : h + ' h';
    var d = Math.floor(h / 24), h2 = h % 24;
    return d + ' d' + (h2 ? ' ' + h2 + ' h' : '');
  }

  function cardData(v, nearest) {
    var isDriver = v.role === 'driver';
    var badges =
      (v.demo ? '<span class="role-badge-demo">DEMO TEST</span>' : '') +
      (v.nick ? '<span class="role-badge-nick">' + esc(v.nick) + '</span>' : '') +
      (v.adminVerified ? '<span class="role-badge-verified">Verified</span>' : '') +
      (isDriver ? '<span class="role-badge-driver">Driver</span>' : '<span class="role-badge-passenger">Passenger</span>') +
      (state.sharePid && v.id === state.sharePid ? '<span class="role-badge-you">You</span>' : '');
    var speed = v.speedKph != null ? '<b>' + esc(v.speedKph) + ' km/h</b>' : 'n/a';
    var e = etaFor(v);
    var eta = '';
    if (e) {
      // Honest origin label: "from you" only with real GPS or chosen map
      // center; otherwise distances are from Cebu City centre and say so.
      var fromTxt = centerIsReal() ? 'from you' : 'from city centre';
      var selRoad = (state.roadRouteEnabled && state.selected === v.id && state.route);
      if (selRoad) {
        // Selected + road route known: REAL road distance + ETA in days/
        // hours/minutes so long jeepney trips read naturally.
        eta = '🚗 about <b>' + fmtDur(state.route.etaMin) + '</b> · <b>' + fmtKm(state.route.km) + '</b> by road ' + fromTxt;
      } else {
        eta = '<b>' + fmtKm(e.km) + '</b> ' + fromTxt;
      }
      if (v.id === nearest) eta += ' <span class="eta-nearest">NEAREST</span>';
      if (!selRoad && e.vehMin != null) eta += ' · about <b>' + fmtDur(e.vehMin) + '</b> to reach you';
      if (!selRoad && e.vehMin == null) eta += ' · ' + fmtDur(e.walkMin) + ' walk';
    }
    var sec = ageSec(v.ts);
    return {
      badges: badges,
      route: v.route || '?',
      dest: v.dest || '',
      pid: v.id || '',
      ageSec: sec, ageCls: ageClass(sec),
      meta: 'Speed ' + speed,
      eta: eta,
      isNearest: v.id === nearest,
      isSelected: v.id === state.selected
    };
  }

  function buildCard(v, nearest) {
    var c = cardData(v, nearest);
    var li = document.createElement('li');
    li.setAttribute('data-vid', v.id);
    li.className = c.isSelected ? 'selected' : (c.isNearest ? 'nearest' : '');
    li.innerHTML =
      '<div class="veh-main">' +
      '<div class="veh-badges">' + c.badges + '</div>' +
      '<div class="veh-line2">' +
      '<span class="veh-route">' + esc(c.route) + '</span>' +
      (c.dest ? '<span class="veh-dest">to ' + esc(c.dest) + '</span>' : '') +
      '<span class="veh-id">' + esc(c.pid) + '</span>' +
      '<span class="veh-age ' + c.ageCls + '" data-ts="' + esc(v.ts) + '">' + c.ageSec + 's</span>' +
      '</div>' +
      '<div class="veh-meta">' + c.meta + '</div>' +
      (c.eta ? '<div class="veh-eta">' + c.eta + '</div>' : '') +
      '</div>' +
      '<button type="button" class="veh-focus-btn" data-lat="' + esc(v.lat) + '" data-lon="' + esc(v.lon) + '" data-vid="' + esc(v.id) + '">Locate</button>';
    // Cache element refs + last values so patchCard() avoids querySelector + DOM writes when nothing changed.
    var rec = {
      li: li,
      _badges: null, _route: null, _dest: null, _pid: null, _ageSec: null,
      _meta: null, _eta: null, _lat: null, _lon: null, _cls: null
    };
    rec.badgesEl = li.querySelector('.veh-badges');
    rec.routeEl = li.querySelector('.veh-route');
    rec.destEl = li.querySelector('.veh-dest');
    rec.idEl = li.querySelector('.veh-id');
    rec.ageEl = li.querySelector('.veh-age');
    rec.metaEl = li.querySelector('.veh-meta');
    rec.etaEl = li.querySelector('.veh-eta');
    rec.btn = li.querySelector('.veh-focus-btn');
    vehDom[v.id] = rec;
    return li;
  }

  function patchCard(id, v, nearest) {
    var rec = vehDom[id];
    if (!rec) return;
    var c = cardData(v, nearest);
    var li = rec.li;
    // Class: only write if changed (avoids forced reflow).
    var cls = c.isSelected ? 'selected' : (c.isNearest ? 'nearest' : '');
    if (rec._cls !== cls) { rec._cls = cls; li.className = cls; }
    // Badges (innerHTML): skip if identical.
    if (rec._badges !== c.badges) { rec._badges = c.badges; if (rec.badgesEl) rec.badgesEl.innerHTML = c.badges; }
    // Route text.
    if (rec._route !== c.route) { rec._route = c.route; if (rec.routeEl) rec.routeEl.textContent = c.route; }
    // Destination.
    if (rec._dest !== c.dest) {
      rec._dest = c.dest;
      if (c.dest && rec.destEl) rec.destEl.textContent = 'to ' + c.dest;
      else if (c.dest && !rec.destEl && rec.routeEl && rec.routeEl.parentNode) {
        var nd = document.createElement('span');
        nd.className = 'veh-dest';
        nd.textContent = 'to ' + c.dest;
        rec.routeEl.parentNode.insertBefore(nd, rec.routeEl.nextSibling);
        rec.destEl = nd;
      } else if (!c.dest && rec.destEl) { rec.destEl.parentNode.removeChild(rec.destEl); rec.destEl = null; }
    }
    // Probe ID.
    if (rec._pid !== c.pid) { rec._pid = c.pid; if (rec.idEl) rec.idEl.textContent = c.pid; }
    // Age.
    if (rec._ageSec !== c.ageSec) { rec._ageSec = c.ageSec; if (rec.ageEl) rec.ageEl.textContent = c.ageSec + 's'; }
    // Meta (speed).
    if (rec._meta !== c.meta) { rec._meta = c.meta; if (rec.metaEl) rec.metaEl.innerHTML = c.meta; }
    // ETA (only rebuild if changed).
    if (rec._eta !== c.eta) {
      rec._eta = c.eta;
      if (c.eta && rec.etaEl) rec.etaEl.innerHTML = c.eta;
      else if (c.eta && !rec.etaEl) {
        var d = document.createElement('div');
        d.className = 'veh-eta';
        d.innerHTML = c.eta;
        var meta2 = rec.metaEl;
        if (meta2 && meta2.nextSibling) meta2.parentNode.insertBefore(d, meta2.nextSibling);
        else if (meta2) meta2.parentNode.appendChild(d);
        rec.etaEl = d;
      } else if (!c.eta && rec.etaEl) { rec.etaEl.parentNode.removeChild(rec.etaEl); rec.etaEl = null; }
    }
    // Focus button lat/lon.
    if (rec._lat !== String(v.lat)) { rec._lat = String(v.lat); if (rec.btn) rec.btn.setAttribute('data-lat', rec._lat); }
    if (rec._lon !== String(v.lon)) { rec._lon = String(v.lon); if (rec.btn) rec.btn.setAttribute('data-lon', rec._lon); }
    if (rec.btn) rec.btn.setAttribute('data-vid', v.id);
  }

  function renderVehicles() {
    // No fence: the only thing that can hide a synced probe is the route
    // filter (remembered route / ?route= link).
    var shown = sortVehicles(routeFiltered(state.vehicles));
    var realCount = state.vehicles.filter(function (v) { return !v.demo; }).length;
    var demoCount = state.vehicles.length - realCount;
    // Counters change rarely: dirty-check the writes like everything else.
    var vc = $('veh-count'), gc = $('geo-count');
    var vt = realCount + (demoCount > 0 ? '+' + demoCount + ' demo' : '');
    var gt = String(shown.length);
    if (vc && vc._lastCount !== vt) { vc._lastCount = vt; vc.textContent = vt; }
    if (gc && gc._lastCount !== gt) { gc._lastCount = gt; gc.textContent = gt; }

    // Nearest DRIVER to the viewer (fallback: nearest any role).
    var nearest = state.center ? nearestVehicleTo(shown) : null;
    var nearestId = nearest ? nearest.id : null;

    var list = $('vehicle-list');
    if (!shown.length) {
      vehDom = {};
      vehOrder = [];
      // Honest empty state: with no geofence, an empty list means either
      // nobody is sharing or the route filter hides everything — say which.
      // Sharing users get a waiting variant (their own pin is live, just
      // nobody else is around) instead of an invitation to share twice.
      var extra = '';
      // Route-filter honesty: a remembered route hides every probe whose
      // label doesn't match (unlabeled probes never match). Say so plainly
      // instead of showing a bare "nobody is sharing".
      if (state.routeFilter) {
        var rHidden = state.vehicles.length - shown.length;
        if (rHidden > 0) {
          extra += '<div class="empty-note"><p><b>' + rHidden + ' hidden by route filter ' + esc(state.routeFilter) + '</b> · probes without that label never match.</p>' +
            '<p><button type="button" class="empty-showall" data-act="show-routes">Show all routes</button></p></div>';
        }
      }
      var emptyTitle = state.sharing ? 'You are live · waiting for others' : 'No one is sharing yet';
      var emptySub = state.sharing
        ? 'Your pin is on the map. Other sharers will appear here.'
        : 'The map is quiet right now. Be the first: press Share above while riding.';
      var emptyHint = state.sharing ? '' :
        '<p class="empty-hint">Or preview with Demo mode in Settings.</p>';
      list.innerHTML = '<li class="empty">' +
        '<h3>' + emptyTitle + '</h3>' +
        '<p class="empty-sub">' + emptySub + '</p>' + extra + emptyHint + '</li>';
      return;
    }
    // First render: drop the initial "Loading live data" li and any empty state.
    var stale = list.querySelector('li.empty');
    if (stale) list.removeChild(stale);
    var loadingLi = list.querySelector('li.loading');
    if (loadingLi) list.removeChild(loadingLi);

    // Remove nodes whose probe is gone.
    var seen = {};
    shown.forEach(function (v) { seen[v.id] = true; });
    Object.keys(vehDom).forEach(function (id) {
      if (!seen[id]) {
        if (vehDom[id].li.parentNode) vehDom[id].li.parentNode.removeChild(vehDom[id].li);
        delete vehDom[id];
      }
    });
    // Build missing nodes.
    var frag = document.createDocumentFragment();
    shown.forEach(function (v) {
      if (!vehDom[v.id]) frag.appendChild(buildCard(v, nearestId));
    });
    if (frag.childNodes.length) list.appendChild(frag);
    // Reorder only if the visible order changed.
    var orderNow = shown.map(function (v) { return v.id; });
    if (orderNow.join('|') !== vehOrder.join('|')) {
      shown.forEach(function (v) {
        var rec = vehDom[v.id];
        if (rec) list.appendChild(rec.li);
      });
      vehOrder = orderNow;
    }
    // Patch text (cheap).
    shown.forEach(function (v) { patchCard(v.id, v, nearestId); });
  }

  // 1-second ticker: refresh the age badges in place (no re-render).
  // Skips the DOM sweep entirely while the tab is hidden — the badges are
  // invisible then, and a hidden-page sweep is pure wasted work (battery).
  function startAgeTicker() {
    if (state.ageTimer) clearInterval(state.ageTimer);
    state.ageTimer = setInterval(function () {
      if (document.hidden) return;
      var badges = document.querySelectorAll('.veh-age[data-ts]');
      for (var i = 0; i < badges.length; i++) {
        var b = badges[i];
        var sec = ageSec(parseInt(b.getAttribute('data-ts'), 10));
        b.textContent = sec + 's';
        var cls = ageClass(sec);
        if (cls !== b.className.replace('veh-age', '').trim()) {
          b.className = 'veh-age ' + cls;
        }
      }
    }, 1000);
  }



  // Build a live crowd pin: pulsing ring + role glyph + heading arrow.
  // SHAPE carries the role (mini jeepney = driver, person = passenger);
  // COLOR carries the device: a stable hash of the pseudonym into a
  // colorblind-safe qualitative palette (Okabe-Ito, minus yellow/black),
  // so sibling jeeps on one route are told apart. Demo pins stay violet.
  var PIN_COLORS = ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#D55E00', '#56B4E9'];
  function pinColorFor(pid) {
    var s = String(pid == null ? '?' : pid);
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (((h * 31) + s.charCodeAt(i)) >>> 0);
    return PIN_COLORS[h % PIN_COLORS.length];
  }
  var JEEP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="#fff" d="M2.5 15.2V9.6c0-.8.7-1.5 1.5-1.5H12l2.4-3.2c.3-.4.7-.6 1.2-.6h2.9c.8 0 1.5.7 1.5 1.5v9.4h-2.1c-.3 1-1.2 1.8-2.3 1.8s-2-0.8-2.3-1.8H9.4c-.3 1-1.2 1.8-2.3 1.8s-2-0.8-2.3-1.8H2.5z"/>' +
    '<rect x="12.8" y="6.6" width="5" height="2.6" rx="0.8" fill="currentColor"/>' +
    '<circle cx="7.1" cy="15.2" r="1.7" fill="currentColor"/>' +
    '<circle cx="15.6" cy="15.2" r="1.7" fill="currentColor"/></svg>';
  var PERSON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<circle cx="12" cy="7.5" r="4" fill="#fff"/>' +
    '<path fill="#fff" d="M12 12.5c-4.2 0-7 2.1-7 5.2v.8c0 .8.7 1.5 1.5 1.5h11c.8 0 1.5-.7 1.5-1.5v-.8c0-3.1-2.8-5.2-7-5.2z"/></svg>';
  function crowdPinHtml(role, heading, demo, pid) {
    var cls = demo ? 'demo' : (role === 'driver' ? 'driver' : 'passenger');
    var color = demo ? '' : pinColorFor(pid);
    var glyph = role === 'driver' ? JEEP_SVG : PERSON_SVG;
    var arrow = '';
    if (heading != null && isFinite(heading)) {
      arrow = '<span class="direction-arrow" style="transform: rotate(' + heading + 'deg)"></span>';
    }
    return '<span class="crowd-pin-inner ' + cls + '"' +
      (color ? ' style="color:' + color + ';--pin:' + color + '"' : '') + '>' +
      arrow +
      '<span class="crowd-ping"></span>' +
      '<span class="crowd-glyph">' + glyph + '</span>' +
      '</span>';
  }

  // "You" marker for the viewer's on-device position.
  function drawYouMarker() {
    // Map mode (or no device fix): the on-device pin + accuracy circle must
    // be REMOVED — switching Settings > Center to "map" used to leave a
    // stale "You (on-device)" pin behind with nothing to ever clear it.
    if (!state.center || state.centerMode !== 'device' || !state.center.acc) {
      if (state.youMarker) { map.removeLayer(state.youMarker); state.youMarker = null; }
      if (state.viewerAccCircle) { map.removeLayer(state.viewerAccCircle); state.viewerAccCircle = null; }
      return;
    }
    var pos = [state.center.lat, state.center.lon];
    // Reuse existing layers (setLatLng) instead of removeLayer+addTo — saves
    // two DOM destroy+create cycles per tick when the device GPS is active.
    if (state.youMarker) {
      state.youMarker.setLatLng(pos);
    } else {
      var icon = L.divIcon({
        className: 'you-pin-wrap',
        html: '<span class="you-pin"><span class="you-dot"></span></span>',
        iconSize: [34, 34],
        iconAnchor: [17, 17]
      });
      state.youMarker = L.marker(pos, { icon: icon, zIndexOffset: 900, keyboard: false }).addTo(map);
      state.youMarker.bindTooltip('You (on-device)', { direction: 'top' });
    }
    if (state.viewerAccCircle) {
      state.viewerAccCircle.setLatLng(pos).setRadius(state.center.acc);
    } else {
      state.viewerAccCircle = L.circle(pos, {
        radius: state.center.acc, color: brandHue(), weight: 1, fillColor: brandHue(), fillOpacity: 0.08, className: 'viewer-acc'
      }).addTo(map);
    }
  }

  // Marker reuse: like the card list, markers are keyed by id and moved with
  // setLatLng instead of clearLayers()+rebuild — 2 s ticks then cost ~0 DOM
  // (Leaflet reuses the DOM node and just updates transform).
  function renderMarkers() {
    var list = state.vehicles;
    if (state.routeFilter) list = routeFiltered(list);
    var seen = {};
    list.forEach(function (v) {
      if (v.lat == null || v.lon == null) return;
      // Skip our own probe — the "you" pin already shows it.
      if (state.sharePid && v.id === state.sharePid) return;
      seen[v.id] = true;
      var existing = state.markers[v.id];
      var e = etaFor(v);
      var tip =
        (v.demo ? 'DEMO · ' : '') +
        (v.role === 'driver' ? 'Route ' + (v.label || v.route || '?') + (v.dest ? ' to ' + v.dest : '') : 'Passenger') +
        ' · ' + (v.speedKph != null ? v.speedKph + ' km/h' : 'n/a') +
        (e ? ' · ' + fmtKm(e.km) + ' ' + (centerIsReal() ? 'from you' : 'from city centre') : '') +
        (state.selected === v.id ? ' · tap card to track' : '');
      // Icon key: only rebuild the pin DOM when something visual changed
      // (role, heading bucket, demo, selection, or per-device color).
      var iconKey = v.role + '|' + (v.bearing != null ? Math.round(v.bearing / 5) : 'x') + '|' + (v.demo ? 1 : 0) + '|' + (state.selected === v.id ? 1 : 0) + '|' + (v.demo ? 'demo' : pinColorFor(v.id));
      if (existing) {
        existing.setLatLng([v.lat, v.lon]);
        if (existing._iconKey !== iconKey) {
          existing._iconKey = iconKey;
          existing.setIcon(L.divIcon({
            className: 'crowd-pin' + (v.demo ? ' demo' : '') + (state.selected === v.id ? ' sel' : ''),
            html: crowdPinHtml(v.role, v.bearing, v.demo, v.id),
            iconSize: [30, 30],
            iconAnchor: [15, 15]
          }));
        }
        if (existing._lastTip !== tip) { existing._lastTip = tip; existing.setTooltipContent(tip); }
      } else {
        var icon = L.divIcon({
          className: 'crowd-pin' + (v.demo ? ' demo' : '') + (state.selected === v.id ? ' sel' : ''),
          html: crowdPinHtml(v.role, v.bearing, v.demo, v.id),
          iconSize: [30, 30],
          iconAnchor: [15, 15]
        });
        var marker = L.marker([v.lat, v.lon], { icon: icon, keyboard: false, riseOnHover: true });
        marker._iconKey = iconKey;
        marker.bindTooltip(tip, { direction: 'top' });
        // Tap marker: popup with nickname + picture + role (+ verified),
        // plus the existing card-select behavior. Picture lazy-loads on
        // popupopen so the 2 s feed stays tiny.
        marker.bindPopup(popupHtml(v), { closeButton: true, maxWidth: 240 });
        marker.on('click', function () { selectVehicle(v.id); });
        marker.addTo(markerLayer);
        state.markers[v.id] = marker;
      }
    });
    // Remove gone markers.
    Object.keys(state.markers).forEach(function (id) {
      if (!seen[id]) {
        markerLayer.removeLayer(state.markers[id]);
        delete state.markers[id];
      }
    });
  }

  // Google-Maps-style route line from YOU to the SELECTED vehicle.
  // By default the line FOLLOWS ROADS: we ask the free OSRM demo server
  // (router.project-osrm.org) for a driving route between the two points
  // and draw its actual geometry — white casing + solid brand line, with a
  // glass ETA chip on top. If routing fails (offline / rate-limited), we
  // fall back to the honest straight line rather than showing nothing.
  //
  // Honesty guard: only draw when the origin is a real position — either
  // device GPS (center.acc) or an explicit "map center" choice by the user.
  // Never from the no-GPS city-centre fallback (that would fake "you").
  //
  // Privacy: OSRM receives the two endpoints (your position + the vehicle),
  // which for the selected vehicle is the minimum needed to route. This is
  // NOT a probe POST: nothing is stored, and only the selected trip is ever
  // routed. (Viewing without selecting shares nothing with anyone.)
  var TRAY_PEEK_PX = 128; // must equal the .sheet-peek CSS height (128px)

  function routeKeyFor(selId, v) {
    // Defensive: NaN/null coords must not throw here.
    return selId + '|' + Number(v.lat).toFixed(5) + ',' + Number(v.lon).toFixed(5) + '|' +
      Number(state.center.lat).toFixed(5) + ',' + Number(state.center.lon).toFixed(5);
  }

  // Persistent route-line objects: casing + brand line + ETA chip are created
  // ONCE and updated in place (setLatLngs / setLatLng / setIcon only when the
  // text changes). That makes per-tick and per-demo-frame redraws flicker-free
  // — no DOM is rebuilt while the vehicle slides along its route.
  var routeCasing = null, routeLine = null, routeChip = null, routeChipTxt = '';

  // Route-line colors follow the resolved theme (single-accent rule:
  // dark keeps the same hue, brightened for dark tiles).
  function routeColors() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      casing: dark ? '#0b0f16' : '#ffffff',
      line: dark ? '#6f9ef5' : '#1557d0'
    };
  }

  function ensureRouteObjects() {
    if (routeCasing) return;
    var c = routeColors();
    routeCasing = L.polyline([], { color: c.casing, weight: 9, opacity: .9, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
    routeLine = L.polyline([], { color: c.line, weight: 5, opacity: .95, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
    routeChip = L.marker([0, 0], {
      icon: L.divIcon({ className: 'eta-chip-wrap', html: '', iconSize: [0, 0] }),
      interactive: false, keyboard: false, zIndexOffset: 800
    }).addTo(routeLayer);
    routeChipTxt = '';
  }

  function clearRouteObjects() {
    routeLayer.clearLayers();
    routeCasing = routeLine = routeChip = null;
    routeChipTxt = '';
    state.routeDrawnKey = '';
  }

  // Road vs straight differ in stroke weight/dash — set in place.
  function setRouteLine(pts, isRoad) {
    var c = routeColors();
    routeCasing.setLatLngs(pts);
    routeLine.setLatLngs(pts);
    routeCasing.setStyle(isRoad ? { weight: 10, color: c.casing } : { weight: 9, color: c.casing });
    routeLine.setStyle(isRoad ? { weight: 6, dashArray: null, color: c.line } : { weight: 5, dashArray: '1 9', color: c.line });
  }

  function setRouteChip(at, txt) {
    if (!at) return;
    if (txt !== routeChipTxt) {
      routeChipTxt = txt;
      routeChip.setIcon(L.divIcon({
        className: 'eta-chip-wrap',
        html: '<span class="eta-chip">' + txt + '</span>',
        iconSize: [0, 0]
      }));
    }
    routeChip.setLatLng(at);
  }

  function chipText(v, e, onRoad) {
    var road = onRoad && state.roadRouteEnabled && state.route;
    return (v.demo ? 'DEMO · ' : '') +
      (road
        ? '🚗 about ' + fmtDur(state.route.etaMin) + ' · ' + fmtKm(state.route.km) + ' by road'
        : (e.vehMin != null
          ? '🚗 about ' + fmtDur(e.vehMin) + ' · ' + fmtKm(e.km)
          : '🚗 about ' + fmtDur(e.walkMin) + ' walk · ' + fmtKm(e.km)));
  }

  // Middle point of a polyline (for placing the ETA chip on top of the line).
  function midpointOf(pts) {
    return pts[Math.floor(pts.length / 2)];
  }

  // The cached road path is throttled-refreshed (shared free server), so
  // between refreshes the vehicle drifts along its route: trim the path at
  // the vertex closest to the vehicle's LIVE position (extending past the end
  // if it went further), so the line always ends exactly at the pin.
  function trimmedRoute(coords, v) {
    if (coords.length < 2) return coords;
    var bestI = 0, bestD = Infinity;
    for (var i = 0; i < coords.length; i++) {
      var d = Math.abs(coords[i][0] - v.lat) + Math.abs(coords[i][1] - v.lon);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    return coords.slice(0, bestI + 1).concat([[v.lat, v.lon]]);
  }

  function drawRouteLine() {
    if (!state.selected || !state.center ||
        !(state.center.acc || state.centerMode === 'map')) {
      if (state.routeDrawnKey) clearRouteObjects();
      return;
    }
    // Only a VISIBLE vehicle may hold the route line: the list and markers
    // honor the route filter, so a line drawn to a filtered-out pin would
    // point at nothing on screen (stale selection after a filter change).
    var list = state.routeFilter ? routeFiltered(state.vehicles) : state.vehicles;
    var v = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === state.selected) { v = list[i]; break; }
    }
    if (!v || v.lat == null) {
      if (state.routeDrawnKey) clearRouteObjects();
      return;
    }
    ensureRouteObjects();
    // Cached road path for this selection: draw it (trimmed to the pin).
    // The drawn route keys on selection only, so a vehicle moving along its
    // road keeps the road path instead of flicking back to a straight line.
    if (state.roadRouteEnabled && state.route && state.route.selId === state.selected) {
      var pts = trimmedRoute(state.route.coords, v);
      setRouteLine(pts, true);
      var e = etaFor(v);
      if (e) setRouteChip(midpointOf(pts), chipText(v, e, true));
      state.routeDrawnKey = 'road:' + state.selected;
      fetchRoadRoute(v);
      return;
    }
    // No road route yet: straight line NOW (instant feedback); OSRM's
    // answer swaps in the real geometry.
    var a = [state.center.lat, state.center.lon];
    var b = [v.lat, v.lon];
    setRouteLine([a, b], false);
    var e2 = etaFor(v);
    if (e2) setRouteChip(midpointOf([a, b]), chipText(v, e2, false));
    state.routeDrawnKey = 'straight:' + state.selected;
    if (state.roadRouteEnabled) fetchRoadRoute(v);
  }

  // Fetch a driving route from OSRM (free, no key). One request at a time,
  // at most one ATTEMPT every 8 s (a moving vehicle re-routes on that cadence,
  // not on every 2 s tick or 60 fps demo frame — OSRM's demo server is shared).
  var routeFetchAt = 0; // ms of last OSRM attempt (success or failure)
  function fetchRoadRoute(v) {
    var now = Date.now();
    // Defensive: bad endpoints (null/NaN coords) → skip instead of throwing.
    if (!v || v.lat == null || v.lon == null) return;
    var c = state.center;
    if (!c || c.lat == null || c.lon == null) return;
    var key = routeKeyFor(state.selected, v);
    if (state.routeFetching) return;                         // in flight
    if (now - routeFetchAt < 8000) return;                   // attempt throttle
    if (state.routeKey === key && now - state.routeAt < 8000) return; // fresh
    routeFetchAt = now;
    state.routeFetching = key;
    var url = 'https://router.project-osrm.org/route/v1/driving/' +
      c.lon.toFixed(6) + ',' + c.lat.toFixed(6) + ';' +
      v.lon.toFixed(6) + ',' + v.lat.toFixed(6) +
      '?overview=full&geometries=geojson&steps=false';
    fetchJSON(url, 12000)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        state.routeFetching = '';
        routeFetchAt = Date.now();
        // Validate the shape before using anything: OSRM can return an
        // empty/odd body under load — fall back to the straight line then.
        if (!j || !j.routes || !j.routes.length) return;
        var r0 = j.routes[0];
        var geo = r0.geometry && r0.geometry.coordinates;
        if (!geo || geo.length < 2) return;
        if (!isFinite(r0.distance) || !isFinite(r0.duration)) return;
        var coords = geo.map(function (c2) { return [c2[1], c2[0]]; });
        state.route = {
          selId: v.id,
          coords: coords,
          km: r0.distance / 1000,
          durSec: r0.duration,
          etaMin: Math.max(1, Math.ceil(r0.duration / 60)) // round up: late loses the trip
        };
        state.routeKey = key;
        state.routeAt = Date.now();
        // Only swap in the road path if the user hasn't moved on; update the
        // card too so the road ETA appears the moment the route lands.
        if (state.selected === v.id) {
          drawRouteLine();
          renderVehicles();
        }
      })
      .catch(function () { state.routeFetching = ''; routeFetchAt = Date.now(); });
  }

  // Card / pin selection → route line + highlighted card.
  function selectVehicle(id) {
    state.selected = (state.selected === id) ? null : id;
    // New selection = new endpoints: drop the cached road route and let the
    // new route fetch immediately (bypass the 8 s attempt throttle).
    state.route = null; state.routeKey = ''; state.routeAt = 0; state.routeFetching = '';
    routeFetchAt = 0;
    drawRouteLine();
    renderMarkers();
    renderVehicles();
    // On mobile, snap the sheet to PEEK so the map + route line stay visible
    // (the compact tray keeps ~85% of the map on screen).
    if (isSheetMode()) setSheet('peek');
  }

  /* ---------- update cycle ---------- */

  // Freshness language (UX research: absolute clocks force mental math;
  // "8s ago" is instantly readable, and stale data must visibly decay).
  var lastGoodDataAt = 0;
  function updateFreshness() {
    var el = $('last-update');
    if (!el || document.hidden) return;
    var txt, stale;
    if (!lastGoodDataAt) { txt = 'connecting…'; stale = false; }
    else {
      var age = (Date.now() - lastGoodDataAt) / 1000;
      var isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (isOffline) {
        var seen = age < 60
          ? Math.max(1, Math.round(age)) + 's'
          : fmtDur(age / 60);
        txt = 'offline · last seen ' + seen + ' ago'; stale = true;
      } else if (age < 30) {
        txt = 'live · ' + Math.max(1, Math.round(age)) + 's ago'; stale = false;
      } else if (age < 90) {
        txt = 'recent · ' + Math.round(age) + 's old'; stale = true;
      } else {
        txt = 'stale · ' + Math.round(age / 60) + ' min old'; stale = true;
      }
    }
    // 1 s ticker: skip identical writes (a textContent set always replaces
    // DOM nodes, so an unchecked write costs layout every single second).
    if (el._lastFreshTxt !== txt) {
      el._lastFreshTxt = txt;
      el.textContent = txt;
    }
    if (stale) el.classList.add('stale');
    else el.classList.remove('stale');
  }
  setInterval(updateFreshness, 1000);

  // Offline/Online mode: the badge is a live sync button. It shows the
  // queued-probe count while offline and tapping it forces a retry now.
  function updateOfflineBadge() {
    var badge = $('offline-badge');
    if (!badge || !badge.classList.contains('show')) return;
    var n = loadProbeQueue().length;
    badge.textContent = n > 0
      ? 'Offline · ' + n + ' queued · tap to retry'
      : 'Offline · cached data · tap to retry';
  }

  // Zero-data honesty: the feed label itself carries the offline state, so
  // a student on an empty SIM sees it without opening anything.
  var FEED_LABEL_BASE = '';
  function setOnline(isOnline) {
    var dot = $('live-dot');
    var badge = $('offline-badge');
    var fl = $('feed-label');
    if (!FEED_LABEL_BASE && fl) FEED_LABEL_BASE = fl.textContent;
    if (isOnline) {
      dot.classList.remove('live-off');
      dot.setAttribute('aria-label', 'Live data indicator: connected');
      badge.classList.remove('show');
      if (fl && FEED_LABEL_BASE) fl.textContent = FEED_LABEL_BASE;
    } else {
      dot.classList.add('live-off');
      dot.setAttribute('aria-label', 'Live data indicator: offline');
      badge.classList.add('show');
      if (fl && FEED_LABEL_BASE) fl.textContent = FEED_LABEL_BASE + ' · offline';
      updateOfflineBadge();
    }
  }

  function renderCurrentView() {
    renderVehicles();
    renderMarkers();
    drawTrafficCorridors();
    renderTraffic();
    drawRouteLine();
  }

  // One in-flight fetch at a time: if a poll is slow, skip ticks instead of
  // stacking requests (the #1 cause of jank under flaky mobile networks).
  var fetchInFlight = false;

  // Weak-signal backoff: each failed poll doubles the wait (2 s → 30 s
  // max) instead of hammering a dying link every 2 s — saves battery,
  // promo data, and server load. User taps (force=true) always go now.
  function tick(force) {
    if (state.paused || fetchInFlight) return;
    fetchInFlight = true; // claim the slot BEFORE the async updateCenter
    if (!force && state.failStreak > 0) {
      var wait = Math.min(30000, 2000 * Math.pow(2, state.failStreak));
      // Backoff skip: release the slot before returning, otherwise the next
      // tick sees fetchInFlight and the poll loop deadlocks until a manual
      // retry (live view would freeze after one failed poll).
      if (Date.now() - (state.lastTickAttempt || 0) < wait) { fetchInFlight = false; return; }
    }
    state.lastTickAttempt = Date.now();
    // One demo pass per tick, reused below (demoProbes walks every corridor,
    // so computing it twice per 2 s tick was pure waste).
    var demo = demoProbes((Date.now() - state.bootAt) / 1000);
    state.vehicles = state.probes.concat(demo);
    updateCenter(function () {
      drawYouMarker();
      refreshPlanDistances();
      // Stone-age browsers without fetch: show whatever is cached/visible.
      if (typeof fetch !== 'function') {
        fetchInFlight = false;
        setOnline(false);
        renderCurrentView();
        return;
      }
      fetchFeed()
        .then(function (data) {
          fetchInFlight = false;
          // Recompute demo positions HERE, not from the pre-fetch snapshot:
          // after a slow fetch the tick-start demo pass reads seconds stale.
          state.vehicles = state.probes.concat(
            state.demo ? demoProbes((Date.now() - state.bootAt) / 1000) : []
          );
          setOnline(true);
          state.failStreak = 0; // link healthy — back to full rate
          // Sync transparency: when the server answers from its memory
          // fallback (Redis unreachable), the crowd is per-instance and
          // cross-device rows may be missing — say so on the feed label
          // instead of showing a mysteriously partial list.
          var fl2 = $('feed-label');
          if (fl2 && FEED_LABEL_BASE) {
            fl2.textContent = (data && data.degraded) ? FEED_LABEL_BASE + ' · sync degraded' : FEED_LABEL_BASE;
          }
          lastGoodDataAt = Date.now();
          updateFreshness();
          flushProbeQueue();
          if (state.sharing) beatTripLead();
          renderCurrentView();
        })
        .catch(function (err) {
          fetchInFlight = false;
          console.warn('fetch failed', err);
          state.failStreak = Math.min(8, (state.failStreak || 0) + 1); // back off
          setOnline(false);
          // Offline: hydrate from last cached feed so routes remain visible.
          var cached = loadFeedCache();
          if (cached) {
            state.probes = hydrateProbes(cached);
            state.serverTime = cached.serverTime;
            state.serverAt = state.lastFeedAt || Date.now();
            state.vehicles = state.probes.concat(
              state.demo ? demoProbes((Date.now() - state.bootAt) / 1000) : []
            );
            lastGoodDataAt = state.lastFeedAt;
            updateFreshness();
          }
          renderCurrentView();
        });
    });
  }

  // Demo vehicles move smoothly BETWEEN polls via requestAnimationFrame —
  // only when the tab is visible. Cost: ~60 fps transform updates, zero
  // network, and it stops the moment demo mode is off.
  var demoRAF = null;
  var demoLineAt = 0; // ms of last route-line redraw (throttled off the 60fps path)
  function startDemoAnimation() {
    if (demoRAF != null || !state.demo) return;
    var loop = function () {
      if (!state.demo) { demoRAF = null; return; }
      if (!state.paused && state.selected) {
        // Move only the selected (route-line) probe smoothly; others move
        // per tick. The marker follows at full 60 fps, and the route line
        // (persistent objects, update-in-place) redraws ~8x per second —
        // cheap: no DOM rebuild, just setLatLngs + setLatLng.
        var t = (Date.now() - state.bootAt) / 1000;
        var d = demoProbes(t);
        var hit = false;
        for (var i = 0; i < d.length; i++) {
          if (d[i].id === state.selected) {
            var merged = state.probes.concat(d);
            state.vehicles = merged;
            var m = state.markers[d[i].id];
            if (m) m.setLatLng([d[i].lat, d[i].lon]);
            if (Date.now() - demoLineAt > 125) {
              demoLineAt = Date.now();
              drawRouteLine();
            }
            hit = true;
            break;
          }
        }
        if (!hit) state.vehicles = state.probes.concat(d);
      }
      demoRAF = requestAnimationFrame(loop);
    };
    demoRAF = requestAnimationFrame(loop);
  }

  function restartTimer() {
    if (state.timer) clearInterval(state.timer);
    // Realtime: Cebu crowd polls every 2 s by default. On slow networks
    // or data-saver mode (PH promo data, 2G areas), stretch to 5 s — the
    // probes themselves are 90 s fresh, so 5 s polling loses nothing
    // real and halves the data cost. (Save-Data/Network Information API
    // research guidance: honor the user's cost preference.)
    var ms = state.crowdRefreshMs;
    try {
      var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn && (conn.saveData || /2g/i.test(conn.effectiveType || ''))) ms = Math.max(ms, 5000);
    } catch (e) { /* best-effort */ }
    state.timer = setInterval(tick, ms);
  }

  // Pause the loop while the tab is hidden (battery + data saver); resume
  // with an immediate tick on return.
  document.addEventListener('visibilitychange', function () {
    state.paused = document.hidden;
    if (!document.hidden) tick(true);
  });

  /* ---------- place chips (real terminals) ----------
   * NOTE: the route quick-pick chip row was removed on request. Route
   * filtering still works via the route selector, ?route= deep links, and
   * the state.routeFilter field consumed by routeFiltered(). */

  function renderPlaces() {
    var strip = $('place-strip');
    if (!strip) return;
    strip.innerHTML = '';
    if (state.feed !== 'crowd-cebu') {
      strip.classList.remove('show');
      return;
    }
    CEBU_PLACES.forEach(function (p) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'corridor-chip';
      chip.textContent = p.name;
      chip.setAttribute('data-lat', String(p.lat));
      chip.setAttribute('data-lon', String(p.lon));
      chip.setAttribute('aria-label', 'Fly to ' + p.name);
      strip.appendChild(chip);
    });
    strip.classList.add('show');
  }

  /* ---------- place search (offline-first gazetteer + Nominatim) ----------
   * Research (JeePS/Abang studies): route + stop information is the #2
   * passenger need after live tracking — and it must work with zero data.
   * So search ALWAYS answers instantly from the on-device gazetteer (Cebu
   * terminals + jeepney routes); when online, Nominatim results merge
   * underneath. Typing "13C" offline jumps to that corridor. */
  function searchLocal(q) {
    q = String(q || '').toLowerCase().trim();
    if (q.length < 2) return [];
    var out = [];
    var i, score;
    for (i = 0; i < CEBU_PLACES.length; i++) {
      var p = CEBU_PLACES[i];
      var n = p.name.toLowerCase();
      score = n.indexOf(q) === 0 ? 0 : (n.indexOf(q) !== -1 ? 1 : -1);
      if (score !== -1) out.push({ kind: 'place', score: score, name: p.name, detail: 'Cebu terminal · tap to fly there', lat: p.lat, lon: p.lon });
    }
    for (i = 0; i < ROUTES.length; i++) {
      var r = ROUTES[i];
      var hay = (r.code + ' ' + r.name + ' ' + r.streets + ' ' + r.from + ' ' + r.to).toLowerCase();
      score = r.code.toLowerCase().indexOf(q) === 0 ? 0 : (hay.indexOf(q) !== -1 ? 1 : -1);
      if (score !== -1) {
        var mid = pointAlongRoute(corridorPath(r.code) || r.corridor, 0.5);
        out.push({ kind: 'route', score: score, name: r.code + ' · ' + r.from + ' → ' + r.to, detail: 'Jeepney route · ' + r.streets, lat: mid[0], lon: mid[1] });
      }
    }
    out.sort(function (a, b) { return a.score - b.score; });
    return out.slice(0, 6);
  }

  var searchDebounce = null;

  function hideSearchResults() {
    var box = $('search-results');
    if (box) { box.setAttribute('hidden', 'hidden'); box.innerHTML = ''; }
  }

  function normRemote(items) {
    return (items || []).map(function (it) {
      var disp = it.display_name || '';
      return {
        kind: 'web',
        name: it.name || disp.split(',')[0] || 'Place',
        detail: disp.split(',').slice(1, 4).join(',').trim(),
        lat: parseFloat(it.lat),
        lon: parseFloat(it.lon)
      };
    }).filter(function (it) { return isFinite(it.lat) && isFinite(it.lon); });
  }

  function doSearch(q) {
    // Local gazetteer answers INSTANTLY (and is the whole answer offline).
    // It must run on EVERY keystroke: the 1 s throttle below exists for
    // Nominatim policy only, and returning before the local render left
    // stale results on screen while the input held newer text.
    var local = searchLocal(q);
    renderSearchResults(local);
    // Nominatim usage policy: 1 req/s, require a valid UA (browsers send
    // their own). We debounce at 700 ms and cache the last timestamp.
    var now = Date.now();
    if (now - state.lastSearchAt < 1000) return;
    state.lastSearchAt = now;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (typeof fetch !== 'function') return;
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6' +
      '&accept-language=en&viewbox=123.75,11.30,124.10,10.20&bounded=0' +
      '&q=' + encodeURIComponent(q);
    fetchJSON(url, 10000, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (items) {
        // Stale-response guard: the user may have typed on; never let an
        // old network answer overwrite newer instant results.
        var cur = ($('place-search') || {}).value || '';
        if (cur.trim() !== q) return;
        // Merge online results UNDER the instant local ones (dedup by name).
        var seen = {};
        local.forEach(function (it) { seen[it.name] = true; });
        var merged = local.concat(normRemote(items).filter(function (it) {
          if (seen[it.name]) return false;
          seen[it.name] = true;
          return true;
        }));
        renderSearchResults(merged.slice(0, 8));
      })
      .catch(function () { /* local results already on screen */ });
  }

  function renderSearchResults(items) {
    var box = $('search-results');
    if (!box) return;
    box.innerHTML = '';
    if (!items || !items.length) {
      var d = document.createElement('div');
      d.className = 'search-hint';
      d.innerHTML = 'No matches here. Try a route like <b>13C</b>, or <b>colon</b>, <b>SM Seaside</b>, <b>IT Park</b>.';
      box.appendChild(d);
    } else {
      items.forEach(function (it) {
        if (!isFinite(it.lat) || !isFinite(it.lon)) return;
        var div = document.createElement('div');
        div.className = 'search-result';
        div.setAttribute('role', 'option');
        div.setAttribute('data-lat', it.lat);
        div.setAttribute('data-lon', it.lon);
        div.setAttribute('data-name', it.name || 'Place');
        div.innerHTML =
          '<span class="sr-name">' + esc(it.name || 'Place') + '</span>' +
          (it.detail ? '<div class="sr-detail">' + esc(it.detail) + '</div>' : '');
        box.appendChild(div);
      });
      if (!box.firstChild) {
        var d2 = document.createElement('div');
        d2.className = 'search-hint';
        d2.textContent = 'No matches here. Try a route like 13C.';
        box.appendChild(d2);
      }
    }
    box.removeAttribute('hidden');
  }

  function wireSearch() {
    var input = $('place-search');
    var clearBtn = $('search-clear');
    var box = $('search-results');
    if (!input) return;

    input.addEventListener('input', function () {
      var q = input.value.trim();
      if (clearBtn) clearBtn.hidden = q.length === 0;
      if (q.length < 2) { hideSearchResults(); return; }
      if (searchDebounce) clearTimeout(searchDebounce);
      searchDebounce = setTimeout(function () { doSearch(q); }, 700);
    });

    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        input.value = '';
        if (clearBtn) clearBtn.hidden = true;
        hideSearchResults();
      }
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        input.value = '';
        clearBtn.hidden = true;
        hideSearchResults();
        input.focus();
      });
    }

    if (box) {
      box.addEventListener('click', function (ev) {
        var item = ev.target.closest ? ev.target.closest('.search-result') : null;
        if (!item) return;
        var lat = parseFloat(item.getAttribute('data-lat'));
        var lon = parseFloat(item.getAttribute('data-lon'));
        hideSearchResults();
        input.value = item.getAttribute('data-name').split(',')[0];
        if (clearBtn) clearBtn.hidden = false;
        if (!isNaN(lat) && !isNaN(lon)) {
          setViewBalanced(lat, lon, 16, { animate: true });
          // Drop a temporary destination pin (solid navy dot, same visual
          // language as the crowd pins — no emoji).
          var destIcon = L.divIcon({
            className: 'dest-pin',
            html: '<div class="dest-dot"></div>',
            iconSize: [18, 18], iconAnchor: [9, 9]
          });
          var pin = L.marker([lat, lon], { icon: destIcon, zIndexOffset: 1000, keyboard: false }).addTo(map);
          pin.bindTooltip(esc(item.getAttribute('data-name')), { direction: 'top' });
          setTimeout(function () { map.removeLayer(pin); }, 30000);
        }
      });
    }

    // Click outside closes the results
    document.addEventListener('click', function (ev) {
      if (!ev.target.closest || !ev.target.closest('#search-wrap')) hideSearchResults();
    });
  }

  /* ---------- events ---------- */

  $('settings-toggle').addEventListener('click', function () {
    var panel = $('settings-panel');
    var btn = $('settings-toggle');
    var open = panel.hasAttribute('hidden');
    if (open) {
      panel.removeAttribute('hidden');
      btn.setAttribute('aria-expanded', 'true');
      updateOfflineReadiness();
      // On mobile the settings panel sits below the tray fold — expand the
      // sheet to at least half so the controls are actually visible.
      if (isSheetMode() && state.sheet === 'peek') setSheet('half');
    } else {
      panel.setAttribute('hidden', 'hidden');
      btn.setAttribute('aria-expanded', 'false');
    }
  });

  /* ---------- settings: one-tap pill segments (no dropdowns) ---------- */

  // Wire a segmented control: clicking a pill moves the "on" state, then
  // fires the callback with the new value.
  function wireSeg(id, onChange) {
    var seg = $(id);
    if (!seg) return;
    seg.addEventListener('click', function (ev) {
      var btn = ev.target;
      if (!btn || !btn.getAttribute || btn.getAttribute('data-v') == null) return;
      var val = btn.getAttribute('data-v');
      var pills = seg.querySelectorAll('button');
      for (var i = 0; i < pills.length; i++) pills[i].classList.remove('on');
      btn.classList.add('on');
      onChange(val);
    });
  }
  // Reflect a value into a segment's pill states (for URL params / boot).
  function setSeg(id, val) {
    var seg = $(id);
    if (!seg) return;
    var pills = seg.querySelectorAll('button');
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.toggle('on', pills[i].getAttribute('data-v') === String(val));
    }
  }

  wireSeg('demo-seg', function (val) {
    state.demo = val === 'on';
    if (state.demo) startDemoAnimation();
    tick(true);
  });

  wireSeg('roads-seg', function (val) {
    state.roadRouteEnabled = val === 'roads';
    // Switching to Straight: drop the cached road route and redraw the
    // honest straight line immediately. Switching to Roads: request a road
    // route now.
    state.route = null; state.routeKey = ''; state.routeAt = 0; state.routeFetching = '';
    routeFetchAt = 0;
    state.routeDrawnKey = '';
    drawRouteLine();
    renderVehicles();
  });

  // Traffic overlay on/off (map customization, Google-Maps layers pattern):
  // persisted across launches, default on. Redraws immediately — no poll.
  try {
    var savedTraffic = localStorage.getItem('sakay-traffic');
    if (savedTraffic === 'off') state.traffic = false;
  } catch (e) { /* private mode: stay on */ }
  wireSeg('traffic-seg', function (val) {
    state.traffic = val !== 'off';
    try { localStorage.setItem('sakay-traffic', state.traffic ? 'on' : 'off'); } catch (e) { /* private mode */ }
    drawTrafficCorridors();
    renderTraffic();
  });
  setSeg('traffic-seg', state.traffic ? 'on' : 'off');

  // Dead branch → real feature: GPS-denied users pan the map to their area
  // and get honest distances/ETAs measured from the map center instead of
  // nothing. Persisted across launches.
  try {
    var savedCenter = localStorage.getItem('sakay-center');
    if (savedCenter === 'map') state.centerMode = 'map';
  } catch (e) { /* private mode: stay on GPS */ }
  wireSeg('center-seg', function (val) {
    state.centerMode = val === 'map' ? 'map' : 'device';
    try { localStorage.setItem('sakay-center', state.centerMode); } catch (e) { /* private mode */ }
    // Force a re-read WITHOUT blanking: viewerAt=0 makes updateCenter treat
    // the center as stale, and a failed GPS read keeps the last good view
    // instead of teleporting the fence to the city fallback.
    state.viewerAt = 0;
    tick(true);
  });

  // Locate-me button (Google-Maps crosshair pattern): one tap switches the
  // location source back to GPS, re-reads the fix, and centers the map on
  // it. On denial or failure the poll loop still refreshes from the city
  // fallback, so the button never dead-ends.
  (function wireLocate() {
    var btn = $('locate-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      // Never blank the center first: if GPS fails we keep the last good
      // view (and its probes) instead of recentering the fence on the city
      // fallback and hiding everything. Mode flips only on a real fix.
      state.viewerAt = 0; // force a fresh GPS read
      if (isSheetMode() && state.sheet === 'full') setSheet('half');
      updateCenter(function (ok) {
        if (ok && state.center) {
          state.centerMode = 'device';
          try { localStorage.setItem('sakay-center', 'device'); } catch (e) { /* private mode */ }
          setSeg('center-seg', 'device');
          setViewBalanced(state.center.lat, state.center.lon, Math.max(map.getZoom(), 14));
          drawYouMarker();
        } else {
          setShareNote('GPS fix failed · showing your last view; probes unchanged.');
          // The share card's status line is the wrong home for a map-note;
          // when we are not sharing, restore the normal "Anonymous" status
          // after a beat instead of showing a locate error forever.
          setTimeout(function () { if (!state.sharing) setShareUI(); }, 8000);
        }
        tick(true);
      });
    });
  })();

  // Note: the route text box was removed from the UI (sort pills replace
  // it). state.routeFilter stays for ?route= deep links, which still filter.
  // Contributor thanks (crowdsourcing research: volunteers stay when the
  // app remembers their help). Lifetime trips + minutes, on-device only.
  var THANKS_KEY = 'sakay-thanks-v1';
  function loadThanks() {
    try {
      var o = JSON.parse(localStorage.getItem(THANKS_KEY) || '{}');
      return { trips: o.trips > 0 ? Math.floor(o.trips) : 0, ms: o.ms > 0 ? o.ms : 0 };
    } catch (e) { return { trips: 0, ms: 0 }; }
  }
  function thanksText() {
    var t = loadThanks();
    if (!t.trips) return '';
    return ' · thank you: ' + t.trips + ' trip' + (t.trips === 1 ? '' : 's') +
      ' · ' + fmtDur(t.ms / 60000) + ' shared';
  }

  wireSeg('sort-seg', function (val) {
    state.sortMode = (val === 'nearest' || val === 'fastest') ? val : 'recent';
    try { localStorage.setItem('sakay-sort', state.sortMode); } catch (e) { /* private mode */ }
    renderVehicles();
  });
  try {
    var savedSort = localStorage.getItem('sakay-sort');
    if (savedSort === 'nearest' || savedSort === 'fastest' || savedSort === 'recent') {
      state.sortMode = savedSort;
      setSeg('sort-seg', savedSort);
    }
  } catch (e) { /* private mode: stay on recent */ }
  $('vehicle-list').addEventListener('click', function (ev) {
    var btn = ev.target;
    // Route-filter escape hatch: a remembered route (selector/?route=) hides
    // every probe whose label doesn't match — including unlabeled ones.
    if (btn && btn.getAttribute && btn.getAttribute('data-act') === 'show-routes') {
      state.routeFilter = '';
      try { localStorage.removeItem(ROUTE_SEL_KEY); } catch (e) { /* private mode */ }
      var rhint = $('current-route-hint');
      if (rhint) rhint.textContent = 'No route selected';
      tick(true);
      ev.stopPropagation();
      return;
    }
    // Locate button: fly to the vehicle AND select it (draws the route line).
    if (btn && btn.classList && btn.classList.contains('veh-focus-btn')) {
      var lat = parseFloat(btn.getAttribute('data-lat'));
      var lon = parseFloat(btn.getAttribute('data-lon'));
      var vid = btn.getAttribute('data-vid');
      if (vid) selectVehicle(vid);
      if (!isNaN(lat) && !isNaN(lon)) {
        // Frame the WHOLE route (you → vehicle) when we have a real origin;
        // on mobile, pad the bottom so the tray never covers the endpoints.
        if (state.center && (state.center.acc || state.centerMode === 'map')) {
          fitBoundsBalanced(
            [[state.center.lat, state.center.lon], [lat, lon]],
            {
              paddingTopLeft: [24, isSheetMode() ? 76 : 24],
              paddingBottomRight: [24, isSheetMode() ? (TRAY_PEEK_PX + 24) : 24],
              maxZoom: 16
            }
          );
        } else {
          setViewBalanced(lat, lon, Math.max(map.getZoom(), 14), { animate: true });
        }
      }
      ev.stopPropagation();
      return;
    }
    // Card body: toggle selection (route line to that driver/passenger).
    var li = ev.target.closest ? ev.target.closest('li[data-vid]') : null;
    if (li && li.getAttribute('data-vid')) {
      selectVehicle(li.getAttribute('data-vid'));
    }
  });

  $('place-strip').addEventListener('click', function (ev) {
    var chip = ev.target;
    if (!chip || !chip.classList || !chip.classList.contains('corridor-chip')) return;
    var lat = parseFloat(chip.getAttribute('data-lat'));
    var lon = parseFloat(chip.getAttribute('data-lon'));
    if (!isNaN(lat) && !isNaN(lon)) {
      setViewBalanced(lat, lon, 14, { animate: true });
    }
  });

  window.addEventListener('online', function () { setOnline(true); state.failStreak = 0; flushProbeQueue(); updateOfflineReadiness(); tick(true); });
  window.addEventListener('offline', function () { setOnline(false); });

  // Offline badge doubles as a "sync now" button.
  (function wireOfflineBadge() {
    var badge = $('offline-badge');
    if (!badge) return;
    badge.addEventListener('click', function () {
      flushProbeQueue();
      fetchInFlight = false; // a stuck poll must not block the manual retry
      tick(true);
    });
  })();

  /* ---------- mobile bottom sheet (peek / half / full) ---------- */

  // Only active on the mobile layout (media query adds .sheet class when the
  // bottom-sheet breakpoint is live). We detect it via the visible handle.
  function isSheetMode() {
    var h = $('sheet-handle');
    return !!(h && h.offsetParent !== null);
  }

  function setSheet(mode) {
    var panel = document.querySelector('.panel');
    if (!panel || !isSheetMode()) return;
    state.sheet = mode;
    panel.classList.remove('sheet-peek', 'sheet-half', 'sheet-full');
    panel.classList.add('sheet-' + mode);
    // Tell Leaflet the map viewport may have changed (it is full-screen on
    // mobile, so a no-op there, but keeps things honest if the layout shifts).
    setTimeout(function () { map.invalidateSize(); }, 320);
  }

  (function wireSheet() {
    var handle = $('sheet-handle');
    var panel = document.querySelector('.panel');
    if (!handle || !panel) return;
    var startY = 0, startT = 0, startH = 0, dragging = false, moved = false;

    // Floating-card sheet (Google-Maps look): the panel GROWS UPWARD from
    // its anchored bottom edge (bottom: 12px + safe-b). All four rounded
    // corners and the map gap beneath them stay on screen in every state,
    // unlike the old slide-down sheet whose bottom half hung off-screen.
    // Drag math works in HEIGHTS now, not translateY offsets.
    //
    // Safe-area ground truth: env() only resolves inside REAL properties —
    // custom properties hand back the raw token. Two invisible fixed probes
    // (one pinned to the top inset, one to the bottom) measure the exact
    // px on every device, no dependency on other elements' CSS.
    var probeT = document.createElement('div');
    var probeB = document.createElement('div');
    var probeCss = 'position:fixed;left:0;width:0;height:0;visibility:hidden;pointer-events:none;';
    probeT.style.cssText = probeCss + 'top:env(safe-area-inset-top);';
    probeB.style.cssText = probeCss + 'bottom:env(safe-area-inset-bottom);';
    document.body.appendChild(probeT);
    document.body.appendChild(probeB);
    function safeTopPx() {
      var t = probeT.getBoundingClientRect().top;
      return (t >= 0 && t < 200) ? t : 0;
    }
    function safeBottomPx() {
      var vh = window.innerHeight || document.documentElement.clientHeight;
      var b = vh - probeB.getBoundingClientRect().top;
      return (b >= 0 && b < 200) ? b : 0;
    }
    function sheetMaxH() {
      // Mirror --sheet-max: viewport minus the 12px floating gaps (top and
      // bottom) minus both safe areas — the card never covers them.
      var vh = window.innerHeight || document.documentElement.clientHeight;
      return Math.max(TRAY_PEEK_PX, Math.round(vh - 24 - safeBottomPx() - safeTopPx()));
    }
    function sheetH(mode) {
      if (mode === 'peek') return TRAY_PEEK_PX;
      if (mode === 'full') return sheetMaxH();
      return Math.max(TRAY_PEEK_PX, Math.round(sheetMaxH() * .48)); // half
    }

    handle.addEventListener('pointerdown', function (e) {
      if (!isSheetMode()) return;
      dragging = true; moved = false;
      startY = e.clientY; startT = Date.now();
      startH = panel.offsetHeight; // ground truth, whatever the class says
      panel.classList.add('dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    handle.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dy = e.clientY - startY;
      if (Math.abs(dy) > 6) moved = true;
      // 1:1 finger follow: dragging UP grows the card (dy negative = up).
      // Clamped to the peek(128px)..full(anchored max) band.
      var h = Math.min(sheetH('full'), Math.max(TRAY_PEEK_PX, startH - dy));
      panel.style.height = h + 'px';
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      panel.classList.remove('dragging');
      var dt = Date.now() - startT;
      if (!moved && dt < 350) {
        // Tap: cycle peek → half → full → peek
        panel.style.height = '';
        setSheet(state.sheet === 'peek' ? 'half' : (state.sheet === 'half' ? 'full' : 'peek'));
      } else {
        // Drag: snap to the state whose HEIGHT is nearest the release
        // height. Read offsetHeight FIRST (inline drag height still
        // applied), then hand height control back to the classes.
        var rel = panel.offsetHeight;
        panel.style.height = '';
        var dFull = Math.abs(rel - sheetH('full'));
        var dHalf = Math.abs(rel - sheetH('half'));
        var dPeek = Math.abs(rel - sheetH('peek'));
        if (dFull <= dHalf && dFull <= dPeek) setSheet('full');
        else if (dHalf <= dPeek) setSheet('half');
        else setSheet('peek');
      }
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    // Keyboard: Enter/Space cycles like a tap.
    handle.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setSheet(state.sheet === 'peek' ? 'half' : (state.sheet === 'half' ? 'full' : 'peek'));
      }
    });
  })();

  // Escape collapses an expanded sheet back to peek (keyboard / desktop
  // equivalent of the swipe-down dismiss; inputs keep their own Escape).
  document.addEventListener('keydown', function (e) {
    if (!e || (e.key !== 'Escape' && e.key !== 'Esc')) return;
    var t = e.target;
    if (t && t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (isSheetMode() && state.sheet !== 'peek') setSheet('peek');
  });

  /* ---------- in-app install (PWA research patterns) ----------
   * The button appears ONLY after the browser fires beforeinstallprompt
   * (never nagging), hides for good on dismiss or after install, and iOS
   * (no prompt event) gets one-tap manual instructions instead. */
  var deferredInstall = null;
  function hideInstallBtn(remember) {
    var b = $('install-btn');
    if (b) b.setAttribute('hidden', 'hidden');
    deferredInstall = null;
    if (remember) {
      try { localStorage.setItem('sakay-install-no', '1'); } catch (e) { /* private mode */ }
    }
  }
  function installDismissed() {
    try { return localStorage.getItem('sakay-install-no') === '1'; } catch (e) { return false; }
  }
  function installedAlready() {
    try {
      if (window.matchMedia && matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
    } catch (e) { /* assume browser tab */ }
    return false;
  }
  (function wireInstall() {
    var btn = $('install-btn');
    if (!btn || installedAlready() || installDismissed()) return;
    var isiOS = false;
    try { isiOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent || ''); } catch (e) {}
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstall = e;
      btn.removeAttribute('hidden');
    });
    window.addEventListener('appinstalled', function () { hideInstallBtn(true); });
    btn.addEventListener('click', function () {
      if (deferredInstall) {
        var ev = deferredInstall;
        hideInstallBtn(false);
        try {
          var p = ev.prompt();
          // One shot per event either way; a dismissal is remembered so the
          // button never nags (a fresh event refires only in a later visit).
          if (p && p.then) {
            p.then(function () {
              if (ev.userChoice && ev.userChoice.then) {
                ev.userChoice.then(function () { hideInstallBtn(true); });
              } else { hideInstallBtn(true); }
            });
          } else { hideInstallBtn(true); }
        } catch (e) { /* prompt unavailable after all */ }
      } else if (isiOS) {
        // No install event on iOS: teach the manual path once, then stop.
        alert('To install Sakay Cebu: tap Share in Safari, then Add to Home Screen. It works offline and costs almost no storage.');
        hideInstallBtn(true);
      }
    });
    // iOS never fires the event: offer the manual path (once ever).
    if (isiOS) btn.removeAttribute('hidden');
  })();

  /* ---------- offline readiness meter (zero-data confidence) ----------
   * Students on empty SIMs need to KNOW the app works before they need it.
   * Counts what this browser actually banked (shell + viewed map tiles) —
   * no bulk downloading involved, so tile rules stay respected. */
  function updateOfflineReadiness() {
    var hint = $('offline-hint');
    if (!hint) return;
    if (!('caches' in window)) {
      hint.textContent = 'This browser cannot save offline data.';
      return;
    }
    caches.keys().then(function (keys) {
      var jobs = [];
      var tileN = 0, shell = false;
      keys.forEach(function (k) {
        if (k.indexOf('sakay-') !== 0) return;
        jobs.push(caches.open(k).then(function (c) { return c.keys(); }).then(function (reqs) {
          if (k.indexOf('-tiles') !== -1) tileN += reqs.length;
          if (k.indexOf('-shell') !== -1) {
            for (var i = 0; i < reqs.length; i++) {
              if (reqs[i].url.indexOf('/index.html') !== -1 || reqs[i].url.charAt(reqs[i].url.length - 1) === '/') { shell = true; break; }
            }
          }
        }));
      });
      return Promise.all(jobs).then(function () {
        if (shell && tileN >= 50) {
          hint.textContent = 'Ready for zero-data days · ' + tileN + ' map pieces + routes saved';
        } else if (shell) {
          hint.textContent = 'App saved · browse Cebu on WiFi once and streets stay saved automatically';
        } else {
          hint.textContent = 'Saving… keep this page open while online once';
        }
      });
    }).catch(function () { /* leave the last text in place */ });
  }

  /* ---------- service worker ---------- */

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function (e) {
      console.warn('SW registration failed', e);
    });
  }

  /* ---------- trip plans (driver route/schedule entry) ---------- */

  // Nearest named place to a coordinate (on-device gazetteer): plan cards
  // say "Last seen near Fuente Osmeña", not raw lat/lon.
  function nearestPlaceName(lat, lon) {
    var best = null, bestKm = Infinity, i, d;
    for (i = 0; i < CEBU_PLACES.length; i++) {
      d = distKm({ lat: lat, lon: lon }, CEBU_PLACES[i]);
      if (d < bestKm) { bestKm = d; best = CEBU_PLACES[i]; }
    }
    return best ? best.name + ' · ' + fmtKm(bestKm) : null;
  }

  function renderPlans() {
    var section = $('plans-section');
    var list = $('plan-list');
    if (!section || !list) return;
    // Show plans section only for drivers or when plans exist.
    if (state.shareRole !== 'driver' && state.plans.length === 0) {
      section.setAttribute('hidden', 'hidden');
      return;
    }
    section.removeAttribute('hidden');
    list.innerHTML = '';
    if (!state.plans.length) {
      list.innerHTML = '<li class="plan-list-empty">No planned trips yet. Tap + Plan a trip above to add your route and schedule.</li>';
      return;
    }
    state.plans.forEach(function (p) {
      var li = document.createElement('li');
      li.className = 'plan-item';
      var daysStr = (p.days && p.days.length ? p.days : []).join(', ') || 'Any day';
      var locStr = '';
      var hasLoc = p.lastLoc && isFinite(p.lastLoc.lat) && isFinite(p.lastLoc.lon);
      if (hasLoc) {
        var ageMin = Math.round((Date.now() - (p.lastLocAt || 0)) / 60000);
        var nearName = nearestPlaceName(p.lastLoc.lat, p.lastLoc.lon);
        locStr = '<div class="plan-item-loc">Last seen near ' + esc(nearName || (Number(p.lastLoc.lat).toFixed(4) + ', ' + Number(p.lastLoc.lon).toFixed(4))) + ' · ' + (ageMin < 60 ? ageMin + ' min ago' : Math.round(ageMin / 60) + ' h ago') + '</div>';
      }
      li.innerHTML =
        '<div class="plan-item-route">' + esc(p.routeCode || '?') + '</div>' +
        (p.streets ? '<div class="plan-item-streets">' + esc(p.streets) + '</div>' : '') +
        '<div class="plan-item-meta">' +
        (p.departTime ? '<b>' + esc(p.departTime) + '</b> · ' : '') +
        (p.tripLenMin ? 'about ' + esc(p.tripLenMin) + ' min · ' : '') +
        esc(daysStr) +
        (p.recurring ? ' · every week' : '') +
        (p.direction === 'return' ? ' · coming back' : ' · going') +
        (p.seats ? ' · ' + esc(p.seats) + ' free seats' : '') +
        '</div>' +
        (p.notes ? '<div class="plan-item-streets">' + esc(p.notes) + '</div>' : '') +
        '<div class="plan-item-dist" data-route="' + esc(p.routeCode || '') + '"></div>' +
        locStr +
        '<div class="plan-item-actions">' +
        (hasLoc ? '<button type="button" class="plan-locate-btn" data-lat="' + p.lastLoc.lat + '" data-lon="' + p.lastLoc.lon + '">Locate</button>' : '') +
        (!hasLoc && ROUTE_BY_CODE[p.routeCode] ? '<button type="button" class="plan-route-btn" data-route="' + esc(p.routeCode) + '">Route</button>' : '') +
        '<button type="button" class="plan-delete-btn" data-pid="' + esc(p.id) + '">Delete</button>' +
        '</div>';
      list.appendChild(li);
    });
    refreshPlanDistances();
  }

  // Direction for the plan form (module-level so save + reset share it).
  var planDirection = 'outbound';

  // Wire the plan form.
  (function wirePlanForm() {
    var addBtn = $('plans-add-btn');
    var form = $('plan-form');
    var cancelBtn = $('plan-cancel');
    var saveBtn = $('plan-save');
    var daysContainer = $('plan-days');
    if (!addBtn || !form) return;

    wireSeg('plan-dir-seg', function (val) {
      planDirection = val === 'return' ? 'return' : 'outbound';
    });

    addBtn.addEventListener('click', function () {
      state.planEditOpen = !state.planEditOpen;
      form.hidden = !state.planEditOpen;
      addBtn.textContent = state.planEditOpen ? '✕ Cancel' : '+ Plan a trip';
    });
    if (cancelBtn) cancelBtn.addEventListener('click', function () {
      state.planEditOpen = false;
      form.hidden = true;
      addBtn.textContent = '+ Plan a trip';
    });

    // Day pills toggle (visual + screen-reader state stay in sync).
    if (daysContainer) {
      daysContainer.addEventListener('click', function (ev) {
        var btn = ev.target;
        if (btn && btn.classList && btn.classList.contains('plan-day')) {
          var on = btn.classList.toggle('on');
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      });
    }

    if (saveBtn) saveBtn.addEventListener('click', function () {
      // Free entry, sanitized: letters/digits only, uppercased, max 8.
      var routeCode = String(($('plan-route') || {}).value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!routeCode) { alert('Type or pick your jeepney route (e.g. 13C).'); return; }
      var route = ROUTE_BY_CODE[routeCode];
      var streets = String(($('plan-streets') || {}).value || '').trim().slice(0, 80) || (route ? route.streets : '');
      var departTime = ($('plan-depart') || {}).value || '';
      var tripLenMin = parseInt(($('plan-trip-len') || {}).value, 10);
      if (!isFinite(tripLenMin)) tripLenMin = 45;
      tripLenMin = Math.max(5, Math.min(240, tripLenMin));
      var seats = parseInt(($('plan-seats') || {}).value, 10);
      seats = isFinite(seats) ? Math.max(1, Math.min(60, seats)) : null;
      var notes = String(($('plan-notes') || {}).value || '').trim().slice(0, 60);
      var dayBtns = daysContainer ? daysContainer.querySelectorAll('.plan-day.on') : [];
      var days = [];
      for (var i = 0; i < dayBtns.length; i++) days.push(dayBtns[i].getAttribute('data-d'));
      var recurring = ($('plan-recurring') || {}).checked || false;
      addPlan({ routeCode: routeCode, direction: planDirection, streets: streets, departTime: departTime, tripLenMin: tripLenMin, seats: seats, notes: notes, days: days, recurring: recurring });
      // Reset form.
      if ($('plan-route')) $('plan-route').value = '';
      if ($('plan-streets')) $('plan-streets').value = '';
      if ($('plan-depart')) $('plan-depart').value = '';
      if ($('plan-trip-len')) $('plan-trip-len').value = '';
      if ($('plan-seats')) $('plan-seats').value = '';
      if ($('plan-notes')) $('plan-notes').value = '';
      if ($('plan-recurring')) $('plan-recurring').checked = false;
      planDirection = 'outbound';
      setSeg('plan-dir-seg', 'outbound');
      var dayAll = daysContainer ? daysContainer.querySelectorAll('.plan-day') : [];
      for (var j = 0; j < dayAll.length; j++) { dayAll[j].classList.remove('on'); dayAll[j].setAttribute('aria-pressed', 'false'); }
      state.planEditOpen = false;
      form.hidden = true;
      addBtn.textContent = '+ Plan a trip';
      renderPlans();
    });

    // Delegate: plan list clicks (locate, route corridor, delete).
    var planList = $('plan-list');
    if (planList) planList.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.classList) return;
      if (t.classList.contains('plan-delete-btn')) {
        var pid = t.getAttribute('data-pid');
        if (pid) deletePlan(pid);
        return;
      }
      if (t.classList.contains('plan-locate-btn')) {
        var lat = parseFloat(t.getAttribute('data-lat'));
        var lon = parseFloat(t.getAttribute('data-lon'));
        if (!isNaN(lat) && !isNaN(lon)) setViewBalanced(lat, lon, 14, { animate: true });
        return;
      }
      if (t.classList.contains('plan-route-btn')) {
        var code = t.getAttribute('data-route') || '';
        var path = corridorPath(code);
        if (path) {
          fitBoundsBalanced(path, {
            paddingTopLeft: [24, 24],
            paddingBottomRight: [24, 24],
            maxZoom: 13
          });
        }
        return;
      }
    });
  })();

  // Dead helper → real: patch each plan card's corridor distance in place
  // (no list rebuild, so scroll/focus survive). Shows how far the route's
  // nearest corridor point is from you — the "can I ride this?" answer.
  function refreshPlanDistances() {
    var list = $('plan-list');
    if (!list || !state.center) return;
    var els = list.querySelectorAll('.plan-item-dist');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var code = el.getAttribute('data-route') || '';
      var path = corridorPath(code);
      if (!path) { if (el.textContent) el.textContent = ''; continue; }
      var near = nearestPointOnRoute(state.center.lat, state.center.lon, path);
      var txt = near ? 'Route passes ~' + fmtKm(near.distKm) + ' from you' : '';
      if (el.textContent !== txt) el.textContent = txt;
    }
  }

  // Show plans section for drivers.
  function updatePlansVisibility() {
    var section = $('plans-section');
    if (section) {
      if (state.shareRole === 'driver' || state.plans.length > 0) {
        section.removeAttribute('hidden');
      } else {
        section.setAttribute('hidden', 'hidden');
      }
    }
  }

  /* ---------- route selector (opening screen) ---------- */
  var ROUTE_SEL_KEY = 'sakay-selected-route';
  var ROLE_KEY = 'sakay-role'; // opening role pick, persisted like the route
  function renderRouteList(filter) {
    var list = $('rs-list');
    if (!list) return;
    var q = (filter || '').toLowerCase();
    var routes = ROUTES.filter(function (r) {
      if (!q) return true;
      return r.code.toLowerCase().indexOf(q) !== -1 ||
        r.name.toLowerCase().indexOf(q) !== -1 ||
        (r.streets && r.streets.toLowerCase().indexOf(q) !== -1);
    });
    list.innerHTML = '';
    if (!routes.length) {
      list.innerHTML = '<div class="rs-empty">No matching routes</div>';
      return;
    }
    routes.forEach(function (r) {
      var div = document.createElement('div');
      div.className = 'rs-route';
      div.setAttribute('role', 'option');
      div.setAttribute('tabindex', '0');
      div.setAttribute('data-code', r.code);
      div.innerHTML =
        '<div class="rs-route-code">' + esc(r.code) + '</div>' +
        '<div class="rs-route-info">' +
          '<div class="rs-route-name">' + esc(r.name) + '</div>' +
          '<div class="rs-route-streets">' + esc(r.streets || '') + '</div>' +
        '</div>' +
        '<div class="rs-route-arrow">›</div>';
      list.appendChild(div);
    });
  }

  function selectRoute(code) {
    var route = ROUTE_BY_CODE[code];
    if (!route) return;
    try { localStorage.setItem(ROUTE_SEL_KEY, code); } catch (e) {}
    state.routeFilter = code;
    // Fly to the corridor
    var path = corridorPath(code);
    if (path && map) {
      fitBoundsBalanced(path, {
        paddingTopLeft: [24, 24],
        paddingBottomRight: [24, 24],
        maxZoom: 14
      });
    }
    // Update route hint in settings
    var hint = $('current-route-hint');
    if (hint) hint.textContent = code + ' · ' + route.name;
    // Close the selector
    var sel = $('route-selector');
    if (sel) sel.classList.add('hidden');
    // Show the app
    document.querySelector('.panel').style.display = '';
    // Refresh
    tick(true);
    // Fresh install: the picker just closed, so the one-time tour owns
    // the screen now (returning users already have the seen flag).
    maybeShowFirstRunTour();
  }

  function showRouteSelector() {
    var sel = $('route-selector');
    if (!sel) return;
    sel.classList.remove('hidden');
    syncRsRole();
    renderRouteList('');
    $('rs-search').value = '';
    $('rs-search').focus();
    // Hide the panel while selector is open
    document.querySelector('.panel').style.display = 'none';
  }

  (function wireRouteSelector() {
    var sel = $('route-selector');
    var search = $('rs-search');
    var skip = $('rs-skip');
    if (!sel || !search || !skip) return;

    // Opening role pick (first on a fresh install): driver/passenger pills
    // set + persist the share role before any route is chosen.
    try {
      var savedRole = localStorage.getItem(ROLE_KEY) || '';
      if (savedRole === 'driver' || savedRole === 'passenger') state.shareRole = savedRole;
    } catch (e) { /* private mode: default role stands */ }
    var rsRole = $('rs-role');
    if (rsRole) {
      rsRole.addEventListener('click', function (ev) {
        var btn = ev.target;
        if (!btn || !btn.getAttribute) return;
        var val = btn.getAttribute('data-role');
        if (val !== 'driver' && val !== 'passenger') return;
        setRole(val);
      });
    }
    syncRsRole();

    // Check if user has already selected a route
    var savedRoute = '';
    try { savedRoute = localStorage.getItem(ROUTE_SEL_KEY) || ''; } catch (e) {}
    if (savedRoute && ROUTE_BY_CODE[savedRoute]) {
      sel.classList.add('hidden');
      // Update settings hint
      var hint = $('current-route-hint');
      var r = ROUTE_BY_CODE[savedRoute];
      if (hint && r) hint.textContent = savedRoute + ' · ' + r.name;
      state.routeFilter = savedRoute;
    } else {
      // Show selector on first visit (it starts hidden in markup so
      // returning users never see a flash of the opening screen).
      sel.classList.remove('hidden');
      document.querySelector('.panel').style.display = 'none';
      // Populate the list NOW: without this the first-run picker showed
      // empty markup until the user happened to type in the search box.
      renderRouteList('');
    }

    search.addEventListener('input', function () { renderRouteList(this.value); });

    sel.addEventListener('click', function (ev) {
      var route = ev.target.closest ? ev.target.closest('.rs-route') : null;
      if (route) {
        selectRoute(route.getAttribute('data-code'));
      }
    });
    sel.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        var route = ev.target.closest ? ev.target.closest('.rs-route') : null;
        if (route) { ev.preventDefault(); selectRoute(route.getAttribute('data-code')); }
      }
    });

    skip.addEventListener('click', function () {
      sel.classList.add('hidden');
      document.querySelector('.panel').style.display = '';
      tick(true);
      maybeShowFirstRunTour();
    });

    // Change route button in settings
    var changeBtn = $('change-route-btn');
    if (changeBtn) {
      changeBtn.addEventListener('click', function () {
        var sp = $('settings-panel');
        if (sp) sp.setAttribute('hidden', 'hidden');
        showRouteSelector();
      });
    }
  })();

  /* ---------- tutorial tour (first-run guide + Settings > How to use) ----------
   * Five steps, one idea each, dots + Skip on every screen: every added
   * screen is a place to leave, so the tour stays short. Shown once, right
   * after the opening route picker closes on a fresh install; re-openable
   * anytime from Settings or ?tour=1. Seen-flag lives in localStorage only —
   * no server, no analytics. */
  var TOUR_SEEN_KEY = 'sakay-tour-seen-v1';
  // sel: null = centered welcome card; otherwise a live-app selector the
  // spotlight frames (blurred veil everywhere else, Skip always offered).
  var TOUR_STEPS = [
    { t: 'Welcome to Sakay Cebu',
      b: 'Live jeeps, traffic and terminals in about 30 seconds. We will point at each part of the real app, and you can skip anytime.',
      sel: null },
    { t: 'Live jeeps, nearest first',
      b: 'Every row here is a jeep or bus sharing right now. Tap one to focus it on the map and get an arrival estimate. No account, no setup.',
      sel: '#vehicle-list' },
    { t: 'Share to help others',
      b: 'Riding? This button puts you on the map as an anonymous dot so students down the road see their ride coming. One tap stops it, and positions expire in 90 seconds.',
      sel: '#contrib-btn' },
    { t: 'Search and terminal chips',
      b: 'Find any Cebu place here, or jump straight to a terminal with one-tap chips. Plan a trip below the list to save your daily ride.',
      sel: '#search-wrap' },
    { t: 'Settings and your privacy',
      b: 'Viewing shares nothing: your GPS never leaves this phone, and sharing uses a rotating pseudonym. This tutorial lives under Settings, anytime.',
      sel: '#settings-toggle' }
  ];
  var tourIndex = 0;
  var tourLastFocus = null;
  var tourPrevSheet = null;
  function tourSeen() {
    try { return localStorage.getItem(TOUR_SEEN_KEY) === '1'; } catch (e) { return true; }
  }
  function markTourSeen() {
    try { localStorage.setItem(TOUR_SEEN_KEY, '1'); } catch (e) { /* private mode */ }
  }
  function tourOpen() {
    var view = $('tour-view');
    return !!(view && !view.classList.contains('hidden'));
  }
  function renderTourStep(i) {
    var n = TOUR_STEPS.length;
    if (i < 0) i = 0;
    if (i > n - 1) i = n - 1;
    tourIndex = i;
    var s = TOUR_STEPS[i];
    setTourCopy('', s, i, n);
    setTourCopy('-tip', s, i, n);
    var last = i === n - 1 ? 'Start using the app' : 'Next';
    var next = $('tour-next');
    if (next) next.textContent = last;
    var tipNext = $('tour-next-tip');
    if (tipNext) tipNext.textContent = last;
    if (s.sel) {
      var modal = $('tour-modal');
      if (modal) modal.classList.add('hidden');
      tourPieces(true);
      prepSheet();
      scrollTargetIntoView(tourTarget(s.sel));
      layoutSpot();
      setTimeout(layoutSpot, tourReducedMotion() ? 60 : 350);
      focusTitle('tour-title-tip');
    } else {
      showTourModal();
      focusTitle('tour-title');
    }
  }
  function setTourCopy(suffix, s, i, n) {
    var eb = $('tour-eyebrow' + suffix);
    if (eb) eb.textContent = 'Step ' + (i + 1) + ' of ' + n;
    var ti = $('tour-title' + suffix);
    if (ti) ti.textContent = s.t;
    var bo = $('tour-body' + suffix);
    if (bo) bo.textContent = s.b;
    buildDots('tour-dots' + suffix, i, n);
    var back = $('tour-back' + suffix);
    if (back) back.style.visibility = i === 0 ? 'hidden' : '';
  }
  function buildDots(containerId, i, n) {
    var dots = $(containerId);
    if (!dots) return;
    dots.innerHTML = '';
    for (var k = 0; k < n; k++) {
      (function (kk) {
        var d = document.createElement('button');
        d.setAttribute('type', 'button');
        d.setAttribute('aria-label', 'Go to step ' + (kk + 1) + ': ' + TOUR_STEPS[kk].t);
        if (kk === i) { d.className = 'on'; d.setAttribute('aria-current', 'step'); }
        d.addEventListener('click', function () { renderTourStep(kk); });
        dots.appendChild(d);
      })(k);
    }
  }
  function focusTitle(id) {
    var el = $(id);
    if (!el || !el.focus) return;
    try { el.focus({ preventScroll: true }); }
    catch (e) { try { el.focus(); } catch (e2) {} }
  }
  function tourReducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (e) { return false; }
  }
  // Toggle the six spotlight pieces; the welcome modal does the opposite.
  function tourPieces(show) {
    var ids = ['tour-veil-t', 'tour-veil-b', 'tour-veil-l', 'tour-veil-r', 'tour-hole', 'tour-tip'];
    for (var i = 0; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el) el.classList.toggle('hidden', !show);
    }
    var modal = $('tour-modal');
    if (modal) modal.classList.toggle('hidden', show);
  }
  function showTourModal() {
    tourPieces(false);
    var modal = $('tour-modal');
    if (modal) modal.classList.remove('hidden');
  }
  function tourTarget(sel) {
    if (!sel) return null;
    try { return document.querySelector(sel); } catch (e) { return null; }
  }
  // The share button and list sit below the peek-tray fold on phones: lift
  // the sheet while the spotlight is on, then put it back on close.
  function prepSheet() {
    try {
      if (isSheetMode() && tourPrevSheet == null) {
        tourPrevSheet = state.sheet || 'peek';
        if (tourPrevSheet === 'peek') setSheet('half');
      }
    } catch (e) { /* desktop or minimal DOM */ }
  }
  function restoreSheet() {
    try {
      if (isSheetMode() && tourPrevSheet && tourPrevSheet !== state.sheet) setSheet(tourPrevSheet);
    } catch (e) { /* desktop or minimal DOM */ }
    tourPrevSheet = null;
  }
  function scrollTargetIntoView(el) {
    try {
      if (el && el.scrollIntoView) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: tourReducedMotion() ? 'auto' : 'smooth' });
      }
    } catch (e) {
      try { if (el && el.scrollIntoView) el.scrollIntoView(); } catch (e2) {}
    }
  }
  function setVeil(id, x, y, w, h) {
    var el = $(id);
    if (!el) return;
    el.style.left = x + 'px'; el.style.top = y + 'px';
    el.style.width = Math.max(0, w) + 'px'; el.style.height = Math.max(0, h) + 'px';
  }
  // Frame the live component: four blurred veil panels around a clear hole
  // with a brand ring, tooltip in the roomiest spot. A hidden or zero-size
  // target (shouldn't happen) falls back to the centered welcome card.
  function layoutSpot() {
    var s = TOUR_STEPS[tourIndex];
    var el = s ? tourTarget(s.sel) : null;
    var r = null;
    try { r = el ? el.getBoundingClientRect() : null; } catch (e) { r = null; }
    if (!r || (r.width <= 0 && r.height <= 0)) { showTourModal(); return; }
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    var pad = 10;
    var t = Math.max(0, r.top - pad), l = Math.max(0, r.left - pad);
    var b = Math.min(vh, r.bottom + pad), rr = Math.min(vw, r.right + pad);
    setVeil('tour-veil-t', 0, 0, vw, t);
    setVeil('tour-veil-b', 0, b, vw, vh - b);
    setVeil('tour-veil-l', 0, t, l, b - t);
    setVeil('tour-veil-r', rr, t, vw - rr, b - t);
    var hole = $('tour-hole');
    if (hole) {
      hole.style.top = t + 'px'; hole.style.left = l + 'px';
      hole.style.width = Math.max(0, rr - l) + 'px'; hole.style.height = Math.max(0, b - t) + 'px';
    }
    placeTip(t, l, rr, b, vw, vh);
  }
  function placeTip(t, l, r, b, vw, vh) {
    var tip = $('tour-tip');
    if (!tip) return;
    tip.style.top = ''; tip.style.left = ''; tip.style.right = ''; tip.style.bottom = ''; tip.style.width = '';
    if (vw <= 640) {
      // Phones: thumb-reachable full-width card docked to the edge OPPOSITE
      // the framed component, so the tip never sits on its own spotlight.
      tip.style.left = '12px'; tip.style.right = '12px';
      if ((t + b) / 2 > vh / 2) tip.style.top = 'calc(12px + var(--safe-t, 0px))';
      else tip.style.bottom = 'calc(12px + var(--safe-b, 0px))';
      return;
    }
    var tw = Math.min(340, vw - 24);
    tip.style.width = tw + 'px';
    var th = tip.offsetHeight || 280;
    var top;
    if (vh - b >= th + 16) top = b + 12;
    else if (t >= th + 16) top = Math.max(12, t - th - 12);
    else top = Math.max(12, Math.min(vh - th - 12, b + 12));
    tip.style.top = top + 'px';
    tip.style.left = Math.max(12, Math.min(vw - tw - 12, l)) + 'px';
  }
  function openTutorial() {
    var view = $('tour-view');
    if (!view || tourOpen()) return;
    try { tourLastFocus = document.activeElement; } catch (e) { tourLastFocus = null; }
    tourPrevSheet = null;
    view.classList.remove('hidden');
    renderTourStep(0);
  }
  function closeTutorial(mark) {
    var view = $('tour-view');
    if (view) view.classList.add('hidden');
    tourPieces(false);
    var modal = $('tour-modal');
    if (modal) modal.classList.add('hidden');
    restoreSheet();
    if (mark) markTourSeen();
    state.tourRequested = false;
    if (tourLastFocus && tourLastFocus.focus) {
      try { tourLastFocus.focus({ preventScroll: true }); }
      catch (e) { try { tourLastFocus.focus(); } catch (e2) {} }
    }
  }
  function tourAdvance() {
    if (tourIndex >= TOUR_STEPS.length - 1) closeTutorial(true);
    else renderTourStep(tourIndex + 1);
  }
  // First-run entry: called when the opening route picker closes (pick or
  // skip) and once at the end of boot. Never shows twice, never shows over
  // the route picker, never blocks a returning user.
  function maybeShowFirstRunTour() {
    if (tourOpen()) return;
    var rs = $('route-selector');
    if (rs && !rs.classList.contains('hidden')) return;
    if (!tourSeen() || state.tourRequested) openTutorial();
  }
  (function wireTutorial() {
    var openBtn = $('tutorial-open-btn');
    if (openBtn) openBtn.addEventListener('click', function () { openTutorial(); });
    var next = $('tour-next');
    if (next) next.addEventListener('click', function () { tourAdvance(); });
    var back = $('tour-back');
    if (back) back.addEventListener('click', function () { renderTourStep(tourIndex - 1); });
    var skip = $('tour-skip');
    if (skip) skip.addEventListener('click', function () { closeTutorial(true); });
    var tipNext = $('tour-next-tip');
    if (tipNext) tipNext.addEventListener('click', function () { tourAdvance(); });
    var tipBack = $('tour-back-tip');
    if (tipBack) tipBack.addEventListener('click', function () { renderTourStep(tourIndex - 1); });
    var tipSkip = $('tour-skip-tip');
    if (tipSkip) tipSkip.addEventListener('click', function () { closeTutorial(true); });
    // Keep the frame glued to its component on rotate/resize.
    try {
      window.addEventListener('resize', function () {
        if (tourOpen() && TOUR_STEPS[tourIndex] && TOUR_STEPS[tourIndex].sel) layoutSpot();
      });
    } catch (e) { /* minimal DOM */ }
    var view = $('tour-view');
    if (view) view.addEventListener('keydown', function (ev) {
      if (!ev) return;
      if (ev.key === 'Escape') { ev.preventDefault(); closeTutorial(true); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); tourAdvance(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); renderTourStep(tourIndex - 1); }
    });
  })();

  /* ---------- share card extras (role/route/plate live in settings) ---------- */
  (function wireShareCard() {
    var bar = $('contrib-bar');
    if (!bar) return;

    // Driver plate input syncs with registration
    var plateInput = $('driver-plate-input');
    if (plateInput) {
      // Load saved plate
      try {
        var saved = localStorage.getItem('sakay-driver-plate');
        if (saved) plateInput.value = saved;
      } catch (e) {}
      plateInput.addEventListener('change', function () {
        try { localStorage.setItem('sakay-driver-plate', this.value.toUpperCase()); } catch (e) {}
      });
    }
  })();

  /* ---------- driver registration form ---------- */
  (function wireDriverReg() {
    var form = $('driver-reg-form');
    var submitBtn = $('reg-submit');
    var cancelBtn = $('reg-cancel');
    var msg = $('reg-msg');
    if (!form || !submitBtn) return;

    // Driver-only gating lives in the hoisted updateRegVisibility(); the
    // single role-flip handler calls it directly (no setTimeout relay).
    updateRegVisibility();

    cancelBtn.addEventListener('click', function () {
      form.hidden = true;
    });

    submitBtn.addEventListener('click', function () {
      var name = ($('reg-name') || {}).value || '';
      var plate = ($('reg-plate') || {}).value || '';
      var phone = ($('reg-phone') || {}).value || '';
      if (!name.trim() || name.trim().length < 2) {
        msg.textContent = 'Enter your full name';
        msg.className = 'driver-reg-msg err';
        return;
      }
      if (!plate.trim() || plate.trim().length < 4) {
        msg.textContent = 'Enter a valid license plate (min 4 characters)';
        msg.className = 'driver-reg-msg err';
        return;
      }
      submitBtn.disabled = true;
      msg.textContent = 'Submitting...';
      msg.className = 'driver-reg-msg';

      var regHeaders = { 'Content-Type': 'application/json' };
      if (state.session && state.session.token) regHeaders.Authorization = 'Bearer ' + state.session.token;
      fetch('/api/drivers', {
        method: 'POST',
        headers: regHeaders,
        body: JSON.stringify({ name: name.trim(), plate: plate.trim().toUpperCase(), phone: phone.trim() })
      }).then(function (r) { return r.json(); }).then(function (d) {
        submitBtn.disabled = false;
        if (d.error) {
          msg.textContent = d.error;
          msg.className = 'driver-reg-msg err';
        } else {
          msg.textContent = 'Registration submitted! Status: ' + (d.status || 'pending') + '. Admin will verify against LTO records.';
          msg.className = 'driver-reg-msg ok';
          // Update plate in share card
          var plateInput = $('driver-plate-input');
          if (plateInput) plateInput.value = plate.trim().toUpperCase();
          // Update status badge
          var statusEl = $('driver-id-status');
          if (statusEl) {
            statusEl.textContent = d.status || 'pending';
            statusEl.className = 'contrib-id-status ' + (d.status || 'pending');
          }
          setTimeout(function () { form.hidden = true; }, 2000);
        }
      }).catch(function () {
        submitBtn.disabled = false;
        msg.textContent = 'Network error. Try again.';
        msg.className = 'driver-reg-msg err';
      });
    });
  })();

  /* ---------- accounts (optional identity layer) ----------
   * Anonymous viewing + sharing always work with no account. Signing in
   * adds a nickname + picture to your pin and unlocks admin verification.
   * Session = JWT in localStorage, revalidated against /api/accounts on
   * every boot (a deleted or expired session falls back to anonymous). */
  var SESSION_KEY = 'sakay-session-v1';       // remember-this-device (localStorage)
  var TAB_SESSION_KEY = 'sakay-session-tab';   // this-tab-only (sessionStorage)
  var PLACEHOLDER_PFP = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23e4e7ec'/%3E%3Ccircle cx='32' cy='24' r='11' fill='%239aa5b5'/%3E%3Cpath d='M12 56c3-12 11-18 20-18s17 6 20 18' fill='%239aa5b5'/%3E%3C/svg%3E";
  state.session = null;      // {token, user:{uid,nick,role,verified,...}}
  state.linkTok = '';
  state.linkExp = 0;
  state.profiles = {};       // uid -> public profile cache (map popups)
  state.authMode = 'login';
  state.authRole = 'passenger';
  state.authPfpURL = '';
  state.setPfpURL = null;    // null = unchanged in settings

  function apiPost(path, body, needsAuth) {
    var headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (needsAuth && state.session && state.session.token) headers.Authorization = 'Bearer ' + state.session.token;
    return fetchJSON(path, 15000, { method: 'POST', headers: headers, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          return { status: r.status, ok: r.status === 200 && j && j.ok === true, body: j };
        });
      });
  }
  function apiGet(path) {
    var headers = { Accept: 'application/json' };
    if (state.session && state.session.token) headers.Authorization = 'Bearer ' + state.session.token;
    return fetchJSON(path, 15000, { headers: headers })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          return { status: r.status, body: j };
        });
      });
  }

  // localStorage can throw in private mode: probe once so login can say
  // so instead of silently forgetting the user every visit.
  function storageWritable() {
    try {
      localStorage.setItem('sakay-probe', '1');
      localStorage.removeItem('sakay-probe');
      return true;
    } catch (e) { return false; }
  }
  function readStoredSession() {
    var raw = null;
    try { raw = localStorage.getItem(SESSION_KEY); } catch (e) { raw = null; }
    if (!raw) {
      try { raw = sessionStorage.getItem(TAB_SESSION_KEY); } catch (e) { raw = null; }
    }
    if (!raw) return null;
    try { return JSON.parse(raw).token || null; } catch (e) { return null; }
  }
  function saveSession(token, user, remember) {
    state.session = { token: token, user: user };
    state.sessionSeq = (state.sessionSeq || 0) + 1;
    state.linkTok = '';
    state.linkExp = 0;
    // Remember-this-device (default): token survives restarts. Unchecked:
    // tab-only session, gone when the tab closes. Each mode clears the
    // other so a stale copy can never resurrect or linger.
    if (remember === false) {
      try { sessionStorage.setItem(TAB_SESSION_KEY, JSON.stringify({ token: token })); } catch (e) { /* private mode */ }
      try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* private mode */ }
    } else {
      try { localStorage.setItem(SESSION_KEY, JSON.stringify({ token: token })); } catch (e) { /* private mode */ }
      try { sessionStorage.removeItem(TAB_SESSION_KEY); } catch (e) { /* private mode */ }
    }
    updateAccountUI();
  }
  function clearSession() {
    state.session = null;
    state.sessionSeq = (state.sessionSeq || 0) + 1;
    state.linkTok = '';
    state.linkExp = 0;
    try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* private mode */ }
    try { sessionStorage.removeItem(TAB_SESSION_KEY); } catch (e) { /* private mode */ }
    // Never leave the previous user's face in the previews after logout.
    var pp = $('prof-pfp'); if (pp) pp.setAttribute('src', PLACEHOLDER_PFP);
    var sp = $('set-pfp-preview'); if (sp) sp.setAttribute('src', PLACEHOLDER_PFP);
    state.setPfpURL = null;
    updateAccountUI();
  }
  function refreshSession(cb) {
    var tok = readStoredSession();
    if (!tok) { if (cb) cb(); return; }
    state.session = { token: tok, user: null };
    // Generation guard: a slow me=1 resolving AFTER a later login/logout
    // must never overwrite the newer session (stale-response race).
    var seq = (state.sessionSeq = (state.sessionSeq || 0) + 1);
    apiGet('/api/accounts?me=1').then(function (r) {
      if (seq !== state.sessionSeq) { if (cb) cb(); return; }
      if (r.status === 200 && r.body && r.body.user) {
        state.session.user = r.body.user;
      } else {
        clearSession();
      }
      updateAccountUI();
      if (cb) cb();
    }).catch(function () {
      if (seq !== state.sessionSeq) { if (cb) cb(); return; }
      updateAccountUI();
      if (cb) cb();
    });
  }

  // Photo picker: downscale on-device (canvas) so uploads stay small.
  // PFP 128px, documents 1024px — both JPEG unless the file has no pixels.
  function fileToDataURL(file, maxDim, quality, cb) {
    if (!file || !/^image\//.test(file.type || '')) { cb(null); return; }
    var url = null;
    try { url = URL.createObjectURL(file); } catch (e) { cb(null); return; }
    var img = new Image();
    img.onload = function () {
      try {
        var w = img.width, h = img.height;
        if (!w || !h) { cb(null); return; }
        var s = Math.min(1, maxDim / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
        var c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        c.getContext('2d').drawImage(img, 0, 0, cw, ch);
        var out = c.toDataURL('image/jpeg', quality || 0.75);
        try { URL.revokeObjectURL(url); } catch (e) {}
        cb(out);
      } catch (e) { cb(null); }
    };
    img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) {} cb(null); };
    img.src = url;
  }

  var OVERLAYS = ['auth-view', 'verify-view', 'profile-view'];
  // The slide-up share panel hides while an account overlay is open (it
  // would otherwise crowd behind the modal) and comes back on close —
  // unless the opening route picker owns the screen, which manages the
  // panel itself on first run.
  function setPanelHidden(hidden) {
    var p = document.querySelector('.panel');
    if (!p) return;
    if (hidden) { p.style.display = 'none'; return; }
    var rs = $('route-selector');
    if (!rs || rs.classList.contains('hidden')) p.style.display = '';
  }
  function openOverlay(id) {
    OVERLAYS.forEach(function (o) { var el = $(o); if (el) el.classList.toggle('hidden', o !== id); });
    setPanelHidden(true);
  }
  function closeOverlays() {
    OVERLAYS.forEach(function (o) { var el = $(o); if (el) el.classList.add('hidden'); });
    setPanelHidden(false);
  }
  // Open the Account panel only for a confirmed user: a bare token with no
  // profile (expired mid-boot, half-written session) revalidates first so
  // the panel can never show empty fields and a broken picture.
  function openAccountPanel() {
    if (!state.session) { setAuthMode('login'); openOverlay('auth-view'); return; }
    if (!state.session.user) {
      refreshSession(function () {
        if (state.session && state.session.user) openOverlay('profile-view');
        else { setAuthMode('login'); openOverlay('auth-view'); }
      });
      return;
    }
    openOverlay('profile-view');
  }

  function verifyStatusText(u) {
    if (!u) return 'Not signed in.';
    if (u.verified === 'approved') return 'Verified by admin';
    if (u.verified === 'pending') return 'Under admin review · you can still share';
    if (u.verified === 'rejected') return 'Not approved · you may fix and resubmit';
    return 'Not verified yet · optional';
  }
  function updateAccountUI() {
    var u = state.session && state.session.user;
    // A logged-out viewer must never sit in the Account panel looking at
    // placeholder dashes: bounce to sign-in instead (e.g. token expired
    // while the panel was open, or a half-written session).
    var profEl = $('profile-view');
    var profOpen = profEl && !profEl.classList.contains('hidden');
    if (!u && profOpen) {
      closeOverlays();
      setAuthMode('login');
      openOverlay('auth-view');
      return;
    }
    var btn = $('account-btn');
    if (btn) btn.textContent = u ? u.nick : 'Sign in';
    var hint = $('account-hint');
    if (hint) hint.textContent = u ? (u.nick + ' · ' + u.role + ' · ' + verifyStatusText(u)) : 'Optional: nickname + picture on your pin';
    var openBtn = $('account-open-btn');
    if (openBtn) openBtn.textContent = u ? 'Profile' : 'Sign in';
    var manage = $('account-manage');
    if (manage) manage.classList.toggle('hidden', !u);
    if (u) {
      var sn = $('set-nick'); if (sn && document.activeElement !== sn) sn.value = u.nick || '';
      var se = $('set-email'); if (se && document.activeElement !== se) se.value = u.email || '';
      var sp = $('set-pfp-preview'); if (sp && u.pfp) sp.setAttribute('src', u.pfp);
      var vl = $('set-verify-line'); if (vl) vl.textContent = verifyStatusText(u);
    }
    var pn = $('prof-nick'); if (pn) pn.textContent = u ? u.nick : '-';
    var pr = $('prof-role'); if (pr) pr.textContent = u ? (u.role === 'driver' ? 'Driver' : 'Passenger') : '-';
    var pp = $('prof-pfp'); if (pp && u && u.pfp) pp.setAttribute('src', u.pfp);
    var ps = $('prof-status'); if (ps) ps.textContent = verifyStatusText(u);
  }

  // Short-lived probe link: lets the server stamp OUR rows with nick +
  // verified badge. Cached ~8 min; any failure = anonymous (never blocks).
  function linkExpOf(tok) {
    try {
      var parts = String(tok).split('.');
      var p = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return (p.exp || 0) * 1000;
    } catch (e) { return 0; }
  }
  function getLinkToken(cb) {
    if (!state.session) { cb(''); return; }
    if (state.linkTok && Date.now() < state.linkExp - 120000) { cb(state.linkTok); return; }
    apiPost('/api/accounts', { action: 'link' }, true).then(function (r) {
      if (r.ok && r.body && r.body.link) {
        state.linkTok = r.body.link;
        state.linkExp = linkExpOf(r.body.link) || (Date.now() + 480000);
      } else {
        state.linkTok = '';
        state.linkExp = 0;
        // 401 on action:link means the session expired/was revoked. Clear it
        // so the UI honestly shows signed-out instead of retrying forever.
        if (r.status === 401 && state.session && state.session.token) clearSession();
      }
      cb(state.linkTok || '');
    }).catch(function () { cb(''); });
  }

  /* ----- auth view ----- */
  function authError(t) {
    var e = $('auth-err');
    if (!e) return;
    if (t) { e.textContent = t; e.classList.remove('hidden'); }
    else e.classList.add('hidden');
  }
  function setAuthMode(m) {
    state.authMode = m;
    var tl = $('auth-tab-login'), ts = $('auth-tab-signup');
    if (tl) tl.classList.toggle('on', m === 'login');
    if (ts) ts.classList.toggle('on', m === 'signup');
    var title = $('auth-title'); if (title) title.textContent = m === 'login' ? 'Welcome back' : 'Create account';
    var sub = $('auth-submit'); if (sub) sub.textContent = m === 'login' ? 'Log in' : 'Sign up';
    var signupOnly = m === 'signup';
    ['auth-email-wrap', 'auth-nick-wrap', 'auth-pfp-wrap'].forEach(function (id) {
      var el = $(id); if (el) el.hidden = !signupOnly;
    });
    var rw = $('auth-role-wrap'); if (rw) rw.style.display = signupOnly ? '' : 'none';
    authError(null);
  }
  function rememberChecked() {
    var box = $('auth-remember');
    // Unchecked, or checked while the browser blocks site data (private
    // mode): tab-only session. The note under the checkbox already says so.
    return !!(box && box.checked && storageWritable());
  }
  // Which persistence currently holds the session (so a profile save keeps
  // the user's original remember choice instead of silently changing it).
  function sessionRemembered() {
    try { return !!localStorage.getItem(SESSION_KEY); } catch (e) { return false; }
  }
  function wireAuth() {
    var tl = $('auth-tab-login'), ts = $('auth-tab-signup');
    if (tl) tl.addEventListener('click', function () { setAuthMode('login'); });
    if (ts) ts.addEventListener('click', function () { setAuthMode('signup'); });
    var role = $('auth-role');
    if (role) role.addEventListener('click', function (ev) {
      var b = ev.target;
      if (!b || !b.getAttribute) return;
      var v = b.getAttribute('data-role');
      if (v !== 'driver' && v !== 'passenger') return;
      state.authRole = v;
      var pills = role.querySelectorAll('button');
      for (var i = 0; i < pills.length; i++) pills[i].classList.toggle('on', pills[i] === b);
    });
    var pfp = $('auth-pfp');
    if (pfp) pfp.addEventListener('change', function () {
      var f = pfp.files && pfp.files[0];
      if (!f) return;
      fileToDataURL(f, 128, 0.75, function (url) {
        state.authPfpURL = url || '';
        var prev = $('auth-pfp-preview');
        if (prev && url) prev.setAttribute('src', url);
        if (!url) authError('That photo could not be read. Try another image.');
      });
    });
    var cancel = $('auth-cancel');
    if (cancel) cancel.addEventListener('click', closeOverlays);
    var submit = $('auth-submit');
    if (submit) submit.addEventListener('click', function () {
      authError(null);
      var usernameEl = $('auth-username'), pwEl = $('auth-password');
      var username = usernameEl ? usernameEl.value.trim() : '';
      var password = pwEl ? pwEl.value : '';
      if (state.authMode === 'login') {
        if (!username || !password) { authError('Enter your username or email and password.'); return; }
        submit.disabled = true;
        apiPost('/api/accounts', { action: 'login', id: username, password: password }, false)
          .then(function (r) {
            submit.disabled = false;
            if (r.ok) { saveSession(r.body.token, r.body.user, rememberChecked()); closeOverlays(); }
            else authError((r.body && r.body.error) || 'Login failed. Try again.');
          }).catch(function () { submit.disabled = false; authError('Network error. Try again.'); });
        return;
      }
      var emailEl = $('auth-email'), nickEl = $('auth-nick');
      var email = emailEl ? emailEl.value.trim() : '';
      var nick = nickEl ? nickEl.value.trim() : '';
      if (!username || !email || !password || !nick) { authError('Fill in every field to create an account.'); return; }
      if (!state.authPfpURL) { authError('Choose a profile picture to create an account.'); return; }
      submit.disabled = true;
      apiPost('/api/accounts', { action: 'signup', role: state.authRole, username: username,
        email: email, password: password, nick: nick, pfp: state.authPfpURL }, false)
        .then(function (r) {
          submit.disabled = false;
          if (r.ok) {
            saveSession(r.body.token, r.body.user, rememberChecked());
            closeOverlays();
          } else authError((r.body && r.body.error) || 'Sign up failed. Try again.');
        }).catch(function () { submit.disabled = false; authError('Network error. Try again.'); });
    });
  }

  /* ----- verification view ----- */
  function verifyPill(txt, cls) {
    var el = $('verify-status');
    if (el) { el.textContent = txt; el.className = 'acct-status ' + (cls || ''); }
  }
  function refreshVerifyStatus() {
    var u = state.session && state.session.user;
    if (!u) { verifyPill('Sign in first', 'no'); return; }
    if (u.verified === 'approved') verifyPill('Verified', 'ok');
    else if (u.verified === 'pending') verifyPill('Under review', 'wait');
    else if (u.verified === 'rejected') verifyPill('Not approved', 'no');
    else verifyPill('Not submitted', '');
  }
  function openVerify() {
    if (!state.session) { setAuthMode('login'); openOverlay('auth-view'); return; }
    if (!state.session.user) {
      refreshSession(function () {
        if (state.session && state.session.user) openVerify();
        else { setAuthMode('login'); openOverlay('auth-view'); }
      });
      return;
    }
    var role = state.session.user && state.session.user.role;
    var vd = $('verify-driver'), vp = $('verify-passenger');
    if (vd) vd.hidden = role !== 'driver';
    if (vp) vp.hidden = role !== 'passenger';
    var ve = $('verify-err'); if (ve) ve.classList.add('hidden');
    var vo = $('verify-ok'); if (vo) vo.classList.add('hidden');
    refreshVerifyStatus();
    openOverlay('verify-view');
  }
  function verifyFail(t) {
    var e = $('verify-err');
    if (e) { e.textContent = t; e.classList.remove('hidden'); }
  }
  function verifyDone(t) {
    var e = $('verify-ok');
    if (e) { e.textContent = t; e.classList.remove('hidden'); }
    var f = $('verify-err'); if (f) f.classList.add('hidden');
  }
  // Read one file input into a downscaled data URL (required vs optional).
  function readDoc(inputId, maxDim, required, cb) {
    var inp = $(inputId);
    var f = inp && inp.files && inp.files[0];
    if (!f) { cb(required ? 'missing' : null, null); return; }
    fileToDataURL(f, maxDim || 1024, 0.7, function (url) {
      if (!url) cb('unreadable', null);
      else cb(null, url);
    });
  }
  function wireVerify() {
    wireSeg('vd-pay', function () {});
    wireSeg('vp-method', function (v) {
      var s = $('vp-school-wrap'), g = $('vp-gov-wrap'), p = $('vp-portal-wrap');
      if (s) s.hidden = v !== 'school-id';
      if (g) g.hidden = v !== 'gov-id';
      if (p) p.hidden = v !== 'portal';
    });
    var cancel = $('verify-cancel');
    if (cancel) cancel.addEventListener('click', closeOverlays);
    var submit = $('verify-submit');
    if (submit) submit.addEventListener('click', function () {
      var u = state.session && state.session.user;
      if (!u) { setAuthMode('login'); openOverlay('auth-view'); return; }
      var f = $('verify-err'); if (f) f.classList.add('hidden');
      var o = $('verify-ok'); if (o) o.classList.add('hidden');
      submit.disabled = true;
      if (u.role === 'driver') submitDriverForm(submit);
      else submitPassengerForm(submit);
    });
  }
  function segVal(id) {
    var seg = $(id);
    if (!seg) return '';
    var on = seg.querySelector('button.on');
    return on ? on.getAttribute('data-v') : '';
  }
  function val(id) { var el = $(id); return el ? el.value.trim() : ''; }
  function submitDriverForm(submit) {
    var jobs = [
      ['licensePhoto', 'vd-license-photo', true],
      ['ltfrbCert', 'vd-ltfrb', true],
      ['orcr', 'vd-orcr', true],
      ['operatorId', 'vd-operator-id', true],
      ['cpcDecision', 'vd-cpc', false]
    ];
    var docs = {}, failed = null, pending = jobs.length;
    jobs.forEach(function (j) {
      readDoc(j[1], 1024, j[2], function (err, url) {
        if (err && j[2]) failed = 'Attach every required photo (license, LTFRB, OR/CR, operator ID).';
        else if (err && !j[2]) failed = failed; // optional: skip silently
        else if (url) docs[j[0]] = url;
        if (--pending === 0) {
          if (failed) { submit.disabled = false; verifyFail(failed); return; }
          apiPost('/api/verify', { action: 'submit-driver',
            form: { fullName: val('vd-name'), licenseNo: val('vd-license'),
              payment: { provider: segVal('vd-pay'), name: val('vd-pay-name'), account: val('vd-pay-no') },
              ltfrb: { plate: val('vd-plate'), operator: val('vd-operator'), caseNo: val('vd-case'), route: val('vd-route') },
              academyId: val('vd-academy') },
            docs: docs }, true).then(function (r) {
              submit.disabled = false;
              if (r.ok) { verifyDone('Submitted. An admin will review your documents.'); refreshSession(); }
              else verifyFail((r.body && r.body.error) || 'Submit failed. Try again.');
            }).catch(function () { submit.disabled = false; verifyFail('Network error. Try again.'); });
        }
      });
    });
  }
  function submitPassengerForm(submit) {
    var method = segVal('vp-method') || 'school-id';
    if (method === 'portal') {
      apiPost('/api/verify', { action: 'submit-passenger', method: 'portal', docs: {},
        payload: { studentId: val('vp-student-id'), dob: val('vp-dob') } }, true)
        .then(function (r) {
          submit.disabled = false;
          if (r.ok) { verifyDone('Submitted. An admin will review your details.'); refreshSession(); }
          else verifyFail((r.body && r.body.error) || 'Submit failed. Try again.');
        }).catch(function () { submit.disabled = false; verifyFail('Network error. Try again.'); });
      return;
    }
    var inputId = method === 'school-id' ? 'vp-school' : 'vp-gov';
    var key = method === 'school-id' ? 'schoolId' : 'govId';
    readDoc(inputId, 1024, true, function (err, url) {
      if (err) { submit.disabled = false; verifyFail('Attach a clear photo of your ID.'); return; }
      var docs = {};
      docs[key] = url;
      apiPost('/api/verify', { action: 'submit-passenger', method: method, docs: docs, payload: {} }, true)
        .then(function (r) {
          submit.disabled = false;
          if (r.ok) { verifyDone('Submitted. An admin will review your ID.'); refreshSession(); }
          else verifyFail((r.body && r.body.error) || 'Submit failed. Try again.');
        }).catch(function () { submit.disabled = false; verifyFail('Network error. Try again.'); });
    });
  }

  /* ----- settings account management ----- */
  function setMsg(kind, t) {
    var e = $('set-err'), o = $('set-ok');
    if (kind === 'err' && e) { e.textContent = t; e.classList.remove('hidden'); if (o) o.classList.add('hidden'); }
    if (kind === 'ok' && o) { o.textContent = t; o.classList.remove('hidden'); if (e) e.classList.add('hidden'); }
    if (kind === 'clear') { if (e) e.classList.add('hidden'); if (o) o.classList.add('hidden'); }
  }
  function wireAccountSettings() {
    var sp = $('set-pfp');
    if (sp) sp.addEventListener('change', function () {
      var f = sp.files && sp.files[0];
      if (!f) return;
      fileToDataURL(f, 128, 0.75, function (url) {
        state.setPfpURL = url || null;
        var prev = $('set-pfp-preview');
        if (prev && url) prev.setAttribute('src', url);
        if (!url) setMsg('err', 'That photo could not be read. Try another image.');
      });
    });
    var save = $('set-save');
    if (save) save.addEventListener('click', function () {
      setMsg('clear');
      var payload = { action: 'update' };
      var nn = $('set-nick'), se = $('set-email');
      if (nn) payload.nick = nn.value.trim();
      if (se) payload.email = se.value.trim();
      if (state.setPfpURL) payload.pfp = state.setPfpURL;
      save.disabled = true;
      apiPost('/api/accounts', payload, true).then(function (r) {
        save.disabled = false;
        if (r.ok) {
          state.setPfpURL = null;
          saveSession(r.body.token, r.body.user, sessionRemembered());
          setMsg('ok', 'Profile saved.');
        } else setMsg('err', (r.body && r.body.error) || 'Save failed.');
      }).catch(function () { save.disabled = false; setMsg('err', 'Network error. Try again.'); });
    });
    var pw = $('set-pw');
    if (pw) pw.addEventListener('click', function () {
      setMsg('clear');
      var cur = $('set-cur'), next = $('set-next');
      apiPost('/api/accounts', { action: 'password',
        current: cur ? cur.value : '', next: next ? next.value : '' }, true)
        .then(function (r) {
          if (r.ok) {
            if (cur) cur.value = '';
            if (next) next.value = '';
            // Server revokes older JWTs on password change and returns a
            // fresh one; keep this device signed in with the new token.
            if (r.body && r.body.token && r.body.user) {
              saveSession(r.body.token, r.body.user, sessionRemembered());
            } else clearSession();
            setMsg('ok', 'Password changed.');
          } else setMsg('err', (r.body && r.body.error) || 'Change failed.');
        }).catch(function () { setMsg('err', 'Network error. Try again.'); });
    });
    var vb = $('set-verify-btn');
    if (vb) vb.addEventListener('click', openVerify);
    var lo = $('set-logout');
    if (lo) lo.addEventListener('click', function () {
      // Ask the server to revoke this JWT before dropping the local copy;
      // even if offline/expired, still sign out locally.
      apiPost('/api/accounts', { action: 'logout' }, true)
        .catch(function () {})
        .then(function () {
          clearSession();
          setMsg('ok', 'Logged out. Sharing continues anonymously.');
        });
    });
    // Delete account: type password, tap twice (second tap within 10 s).
    var delBtn = $('set-delete');
    var delArmedAt = 0;
    if (delBtn) delBtn.addEventListener('click', function () {
      setMsg('clear');
      if (Date.now() - delArmedAt > 10000) {
        delArmedAt = Date.now();
        setMsg('err', 'Tap Delete account again within 10 seconds to erase everything.');
        return;
      }
      delArmedAt = 0;
      var dp = $('set-del-pw');
      var pw = dp ? dp.value : '';
      if (!pw) { setMsg('err', 'Type your password above first.'); return; }
      delBtn.disabled = true;
      apiPost('/api/accounts', { action: 'delete-account', password: pw }, true)
        .then(function (r) {
          delBtn.disabled = false;
          if (dp) dp.value = '';
          if (r.ok) { clearSession(); setMsg('ok', 'Account erased. Sharing continues anonymously.'); }
          else setMsg('err', (r.body && r.body.error) || 'Delete failed.');
        }).catch(function () { delBtn.disabled = false; setMsg('err', 'Network error. Try again.'); });
    });
    var open = $('account-open-btn');
    if (open) open.addEventListener('click', openAccountPanel);
    var abtn = $('account-btn');
    if (abtn) abtn.addEventListener('click', openAccountPanel);
    var pc = $('profile-close');
    if (pc) pc.addEventListener('click', closeOverlays);
  }

  /* ----- linked identity on outgoing probes + feed display ----- */
  function popupHtml(v) {
    var nick = v.nick || (v.role === 'driver' ? 'Shared (driver)' : 'Shared (passenger)');
    var s = '<div class="map-popup"><div class="mp-head"><div>' +
      '<div class="mp-nick">' + esc(nick) + '</div>' +
      '<div class="mp-role">' + (v.role === 'driver' ? 'Driver' : 'Passenger') + '</div>' +
      '</div></div>';
    if (v.adminVerified) s += '<span class="mp-verified">Verified</span>';
    if (v.uid) s += '<div class="mp-role" data-pfp-for="' + esc(v.uid) + '">Loading picture…</div>';
    return s + '</div>';
  }
  function loadPopupPfp(uid, slot) {
    if (state.profiles[uid] && state.profiles[uid].pfp !== undefined) {
      fillPopupPfp(uid, slot);
      return;
    }
    apiGet('/api/accounts?u=' + encodeURIComponent(uid)).then(function (r) {
      if (r.status === 200 && r.body && r.body.user) {
        state.profiles[uid] = r.body.user;
        fillPopupPfp(uid, slot);
      } else if (slot && slot.parentNode) {
        slot.parentNode.removeChild(slot);
      }
    }).catch(function () {
      // Picture stays unloaded; drop the "Loading picture…" placeholder so
      // it does not sit there forever, while nick + role remain.
      if (slot && slot.parentNode) slot.parentNode.removeChild(slot);
    });
  }
  function fillPopupPfp(uid, slot) {
    var p = state.profiles[uid];
    if (!slot || !slot.parentNode) return;
    if (p && p.pfp) {
      var img = document.createElement('img');
      img.className = 'mp-pfp';
      img.setAttribute('src', p.pfp);
      img.setAttribute('alt', 'Profile picture of ' + (p.nick || 'sharer'));
      slot.parentNode.replaceChild(img, slot);
    } else {
      slot.parentNode.removeChild(slot);
    }
  }
  function wirePopupPfp() {
    if (!map || !map.on) return;
    map.on('popupopen', function (ev) {
      try {
        var el = ev.popup.getElement().querySelector('[data-pfp-for]');
        if (el) loadPopupPfp(el.getAttribute('data-pfp-for'), el);
      } catch (e) { /* popup without profile */ }
    });
  }

  function wireAccount() {
    wireAuth();
    wireVerify();
    wireAccountSettings();
    wirePopupPfp();
    refreshSession();
  }

  /* ----- service-worker update offer + visible version -----
   * A stale tab running old code is the classic "nothing happens" report:
   * when a newer worker takes over, offer a one-tap reload banner instead
   * of silence. The version row in Settings names the running build so any
   * future report is diagnosable ("which version are you on?"). */
  function appVersion() {
    try {
      var scripts = document.querySelectorAll('script[src*="app.min.js?v="], script[src*="app.js?v="]');
      for (var i = 0; i < scripts.length; i++) {
        var m = /app(?:\.min)?\.js\?v=(\d+)/.exec(scripts[i].getAttribute('src') || '');
        if (m) return 'v' + m[1];
      }
    } catch (e) { /* unknown build */ }
    return 'unknown';
  }
  function wireSwUpdates() {
    var hint = $('app-version-hint');
    if (hint) hint.textContent = 'Sakay Cebu ' + appVersion() + ' · reload the page if anything looks stale';
    var rl = $('update-reload');
    if (rl) rl.addEventListener('click', function () { try { window.location.reload(); } catch (e) {} });
    try {
      if (!('serviceWorker' in navigator)) return;
      var show = function () {
        var b = $('update-banner');
        if (b) b.classList.remove('hidden');
      };
      // controllerchange also fires on FIRST load (uncontrolled -> claimed
      // by the fresh install): only a page that already had a controller
      // is looking at a genuinely newer worker.
      var wasControlled = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (wasControlled) show();
      });
      navigator.serviceWorker.ready.then(function (reg) {
        setInterval(function () { try { if (reg && reg.update) reg.update(); } catch (e) {} }, 30 * 60 * 1000);
      }).catch(function () { /* update check is best-effort */ });
    } catch (e) { /* no service worker support */ }
  }

  /* ---------- boot ---------- */

  // Deep-linkable state via URL params (?demo=1&route=&sort=&traffic=) —
  // never sent to any server. (No ?radius=: the geofence is gone.)
  (function applyUrlParams() {
    try {
      var q = new URLSearchParams(window.location.search);
      var rf = q.get('route');
      if (rf) {
        state.routeFilter = rf;
        // No text box in the UI anymore; the param still filters when shared.
      }
      // ?sort=nearest|fastest|recent pre-selects the vehicle sort order.
      var sm = q.get('sort');
      if (sm === 'nearest' || sm === 'fastest' || sm === 'recent') {
        state.sortMode = sm;
        setSeg('sort-seg', sm);
      }
      // ?demo=1 enables demo mode on load (deep-linkable for testing).
      if (q.get('demo') === '1') {
        state.demo = true;
        setSeg('demo-seg', 'on');
      }
      // ?theme=dark|light|auto pre-selects the theme (deep-linkable config).
      var th = q.get('theme');
      if (th === 'dark' || th === 'light' || th === 'auto') {
        themePref = th;
        try { localStorage.setItem('sakay-theme', themePref); } catch (e) { /* private mode */ }
        applyTheme();
        setSeg('theme-seg', themePref);
      }
      // ?roads=0 turns road routing OFF on load (straight line only).
      if (q.get('roads') === '0') {
        state.roadRouteEnabled = false;
        setSeg('roads-seg', 'straight');
      }
      // ?traffic=0 hides the traffic overlay on load (map customization).
      if (q.get('traffic') === '0') {
        state.traffic = false;
        setSeg('traffic-seg', 'off');
      }
      // ?center=map measures distances from the map center (no GPS needed).
      var cm = q.get('center');
      if (cm === 'map' || cm === 'device') {
        state.centerMode = cm;
        try { localStorage.setItem('sakay-center', cm); } catch (e) { /* private mode */ }
      }
      // ?tour=1 opens the tutorial on load (deep-linkable help).
      if (q.get('tour') === '1') state.tourRequested = true;
      // ?settings=1 opens the settings panel on load (deep-linkable config).
      if (q.get('settings') === '1') {
        var sp = $('settings-panel');
        var sb = $('settings-toggle');
        if (sp && sb) {
          sp.removeAttribute('hidden');
          sb.setAttribute('aria-expanded', 'true');
        }
      }
    } catch (e) { /* URL params are best-effort */ }
  })();

  // Dead data → real: the feed/city labels resolve from the catalogs.
  try {
    if (FEED_LABELS[state.feed] && $('feed-label')) $('feed-label').textContent = FEED_LABELS[state.feed];
    if (CITY_NAMES[state.feed] && $('feed-city')) $('feed-city').textContent = CITY_NAMES[state.feed];
  } catch (e) { /* labels keep their static HTML */ }
  setSeg('center-seg', state.centerMode);
  // Scrub a previous tab session's ghost: if the last trip never stopped
  // cleanly (crash, killed tab, failed beacon), kill its probe now.
  try {
    var ghostToken = sessionStorage.getItem('sakay-last-token');
    if (ghostToken) {
      sessionStorage.removeItem('sakay-last-token');
      // Record it as a pending stop as well: a crash-trip scrub that fails
      // (offline boot) is retried by the first Share tap via lastStop.
      state.lastStop = { token: ghostToken, at: Date.now() };
      // Tag the scrub flight too: an instant Share tap after boot must not
      // POST until this delete lands (same overlap rule as stop/start).
      var gflight = state.stopFlight = { done: false };
      fetchJSON('/api/share', 10000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop', token: ghostToken })
      }).catch(function () { /* decays in ≤90 s */ })
        .then(function () { gflight.done = true; });
    }
  } catch (e) { /* private mode: nothing stored */ }
  // A reload ends every trip (watch + token session die with the page), so
  // leftover queued replays are ownerless: flushing them would mint ghost
  // rows nobody can stop. Drop them; the scrub above covers the last row.
  try { saveProbeQueue([]); } catch (e) { /* private mode */ }
  setTimeout(updateOfflineReadiness, 4000); // let the SW finish banking first
  setShareUI();
  renderPlaces();
  wireSearch();
  startAgeTicker();
  loadPlans();
  renderPlans();
  wireAccount();
  wireSwUpdates();
  // Offline-first: hydrate the last cached feed synchronously so the very
  // first paint already shows routes even with no connectivity (the live
  // poll then refreshes on top when online).
  try {
    var bootCached = loadFeedCache();
    if (bootCached) {
      state.probes = hydrateProbes(bootCached);
      state.serverTime = bootCached.serverTime;
      state.serverAt = state.lastFeedAt || Date.now();
      state.vehicles = state.probes.slice();
      lastGoodDataAt = state.lastFeedAt || 0;
      updateFreshness();
      renderCurrentView();
    }
  } catch (e) { /* cache is best-effort */ }
  setOnline(typeof navigator === 'undefined' || navigator.onLine !== false);
  // Mobile: sheet starts at peek; desktop ignores these classes.
  document.querySelector('.panel').classList.add('sheet-peek');
  if (state.demo) startDemoAnimation();
  restartTimer();
  tick();
  // Returning users land straight here (no route picker): first-run tour
  // shows only when the seen flag is missing; fresh installs defer to the
  // picker-close hooks above so the two overlays never stack.
  maybeShowFirstRunTour();
})();

