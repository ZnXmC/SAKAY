// tools/test-tour.js — first-run tutorial tour tests (public/app.js).
// A minimal DOM stub executes the REAL tour block sliced out of app.js, so
// these tests cover the shipped logic: welcome modal, spotlight framing of
// live components, step flow, seen-flag, first-run gating behind the route
// picker, keyboard, resize re-layout, and Settings re-entry.
'use strict';
var assert = require('assert');
var fs = require('fs');

var app = fs.readFileSync('public/app.js', 'utf8');
var START = "var TOUR_SEEN_KEY = 'sakay-tour-seen-v1';";
var END = '/* ---------- share card extras';
var si = app.indexOf(START);
var ei = app.indexOf(END);
assert.ok(si !== -1 && ei !== -1 && ei > si, 'tour block markers present in app.js');
var code = app.slice(si, ei);
assert.ok(code.indexOf('(function wireTutorial()') !== -1, 'wireTutorial IIFE sliced');

// ---- minimal DOM stub ----
var focused = [];
function makeClassList(hidden) {
  var s = new Set(hidden ? ['hidden'] : []);
  return {
    add: function (c) { s.add(c); },
    remove: function (c) { s.delete(c); },
    contains: function (c) { return s.has(c); },
    toggle: function (c, f) { if (f === undefined) f = !s.has(c); if (f) s.add(c); else s.delete(c); }
  };
}
function makeEl(id, hidden, rect) {
  var handlers = {};
  var _html = '';
  var el = {
    id: id, textContent: '', className: '', value: '',
    style: {}, children: [], offsetHeight: 0, _rect: rect || null,
    classList: makeClassList(hidden),
    setAttribute: function (k, v) { this['attr:' + k] = v; },
    getAttribute: function (k) { return this['attr:' + k]; },
    appendChild: function (c) { this.children.push(c); return c; },
    addEventListener: function (t, f) { (handlers[t] = handlers[t] || []).push(f); },
    _fire: function (t, ev) { (handlers[t] || []).forEach(function (f) { f(ev || {}); }); },
    _handlers: handlers,
    focus: function () { focused.push(id || '?'); },
    scrollIntoView: function () { this._scrolled = true; },
    getBoundingClientRect: function () { return this._rect; }
  };
  // Like the real DOM, assigning innerHTML wipes existing children.
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get: function () { return _html; },
    set: function (v) { _html = v; el.children = []; }
  });
  return el;
}
function makeStore(throwing) {
  var m = {};
  return {
    getItem: function (k) { if (throwing) throw new Error('denied'); return k in m ? m[k] : null; },
    setItem: function (k, v) { if (throwing) throw new Error('denied'); m[k] = String(v); },
    removeItem: function (k) { m[k] = undefined; },
    _m: m
  };
}
// $() registry: tour ids + modal/spot pieces + live targets (+ hidden veil).
// Live targets carry a fake rect so the spotlight has something to frame;
// route-selector starts hidden (returning user) unless pickerOpen.
function bootHarness(opts) {
  opts = opts || {};
  var store = makeStore(opts.throwing);
  var reg = {};
  var rect = { top: 100, left: 50, bottom: 200, right: 350, width: 300, height: 100 };
  ['tour-view', 'tour-modal', 'tour-eyebrow', 'tour-title', 'tour-body', 'tour-dots',
   'tour-back', 'tour-skip', 'tour-next', 'tutorial-open-btn',
   'tour-veil-t', 'tour-veil-b', 'tour-veil-l', 'tour-veil-r', 'tour-hole', 'tour-tip',
   'tour-eyebrow-tip', 'tour-title-tip', 'tour-body-tip', 'tour-dots-tip',
   'tour-back-tip', 'tour-skip-tip', 'tour-next-tip',
   'vehicle-list', 'contrib-btn', 'search-wrap', 'settings-toggle',
   'route-selector'].forEach(function (id) {
    var liveTarget = id === 'vehicle-list' || id === 'contrib-btn' ||
      id === 'search-wrap' || id === 'settings-toggle';
    reg[id] = makeEl(id,
      id === 'tour-view' ||
      id === 'tour-veil-t' || id === 'tour-veil-b' || id === 'tour-veil-l' ||
      id === 'tour-veil-r' || id === 'tour-hole' || id === 'tour-tip' ||
      (id === 'route-selector' ? !opts.pickerOpen : false),
      liveTarget && !opts.zeroRect ? rect : null);
  });
  function $(id) { return reg[id] || null; }
  var document = {
    activeElement: null,
    createElement: function () { return makeEl('dyn'); },
    querySelector: function (sel) {
      if (!sel || sel.charAt(0) !== '#') return null;
      return reg[sel.slice(1)] || null;
    }
  };
  var listeners = {};
  var window = {
    innerWidth: 1280, innerHeight: 800,
    matchMedia: function () { return { matches: false }; },
    addEventListener: function (t, f) { (listeners[t] = listeners[t] || []).push(f); },
    _listeners: listeners
  };
  var state = {};
  var factory = new Function('$', 'document', 'localStorage', 'state', 'window',
    code + '\n;return { openTutorial: openTutorial, closeTutorial: closeTutorial, ' +
    'renderTourStep: renderTourStep, maybeShowFirstRunTour: maybeShowFirstRunTour, ' +
    'tourAdvance: tourAdvance, tourSeen: tourSeen, layoutSpot: layoutSpot, ' +
    'TOUR_STEPS: TOUR_STEPS };');
  var tour = factory($, document, store, state, window);
  return { tour: tour, reg: reg, store: store, state: state, window: window };
}

function hidden(reg, id) { return reg[id].classList.contains('hidden'); }

var n = 0;
function ok(name, cond) {
  n++;
  assert.ok(cond, name);
  console.log('ok #' + n + ': ' + name);
}

// 1-8: unseen returning user auto-sees the welcome modal (no spotlight yet).
var h = bootHarness();
h.tour.maybeShowFirstRunTour();
ok('first-run auto-opens for unseen user', !hidden(h.reg, 'tour-view'));
ok('welcome modal shows on step 1', !hidden(h.reg, 'tour-modal'));
ok('spotlight pieces stay off on welcome', hidden(h.reg, 'tour-veil-t') && hidden(h.reg, 'tour-tip'));
ok('eyebrow reads Step 1 of 5', h.reg['tour-eyebrow'].textContent === 'Step 1 of 5');
ok('title is step-1 copy', h.reg['tour-title'].textContent === h.tour.TOUR_STEPS[0].t);
ok('five steps shipped', h.tour.TOUR_STEPS.length === 5);
ok('steps 2-5 target live components',
  h.tour.TOUR_STEPS[1].sel === '#vehicle-list' &&
  h.tour.TOUR_STEPS[2].sel === '#contrib-btn' &&
  h.tour.TOUR_STEPS[3].sel === '#search-wrap' &&
  h.tour.TOUR_STEPS[4].sel === '#settings-toggle');
ok('five dots rendered, first current', h.reg['tour-dots'].children.length === 5 &&
  h.reg['tour-dots'].children[0].className === 'on' &&
  h.reg['tour-dots'].children[0]['attr:aria-current'] === 'step');
ok('back hidden on step 1', h.reg['tour-back'].style.visibility === 'hidden');
ok('next says Next on step 1', h.reg['tour-next'].textContent === 'Next');
ok('step title receives focus', focused[focused.length - 1] === 'tour-title');

// 12-17: step 2 spotlights the vehicle list (veil + hole + tooltip).
h.reg['tour-next']._fire('click');
ok('next advances to step 2', h.reg['tour-eyebrow-tip'].textContent === 'Step 2 of 5');
ok('spotlight replaces modal on step 2', hidden(h.reg, 'tour-modal') && !hidden(h.reg, 'tour-tip'));
ok('veil frames the target', !hidden(h.reg, 'tour-veil-t') && !hidden(h.reg, 'tour-hole') &&
  h.reg['tour-veil-t'].style.height === '90px' &&
  h.reg['tour-hole'].style.top === '90px' && h.reg['tour-hole'].style.height === '120px');
ok('tooltip parks below the target on desktop', h.reg['tour-tip'].style.top === '222px');
ok('tip dots mirror progress', h.reg['tour-dots-tip'].children.length === 5 &&
  h.reg['tour-dots-tip'].children[1].className === 'on');
ok('tip title receives focus', focused[focused.length - 1] === 'tour-title-tip');
ok('back visible from step 2', h.reg['tour-back-tip'].style.visibility !== 'hidden');

// 19-22: walk to the end; final CTA closes + remembers.
h.reg['tour-next-tip']._fire('click');
h.reg['tour-next-tip']._fire('click');
h.reg['tour-next-tip']._fire('click');
ok('reaches step 5', h.reg['tour-eyebrow-tip'].textContent === 'Step 5 of 5');
ok('final CTA starts the app', h.reg['tour-next-tip'].textContent === 'Start using the app');
h.reg['tour-next-tip']._fire('click');
ok('finishing closes + marks seen', hidden(h.reg, 'tour-view') && hidden(h.reg, 'tour-tip') &&
  hidden(h.reg, 'tour-veil-t') && h.store._m['sakay-tour-seen-v1'] === '1');

// 23: seen users are never interrupted again.
h.tour.maybeShowFirstRunTour();
ok('seen user is not interrupted', hidden(h.reg, 'tour-view'));

// 24-25: Settings re-entry + Skip both work after completion.
h.reg['tutorial-open-btn']._fire('click');
ok('settings button reopens from step 1', !hidden(h.reg, 'tour-view') &&
  h.reg['tour-eyebrow'].textContent === 'Step 1 of 5');
h.reg['tour-skip']._fire('click');
ok('skip closes the tour', hidden(h.reg, 'tour-view'));

// 26-28: back clamp + dot jump (tip dots included).
h.reg['tutorial-open-btn']._fire('click');
h.reg['tour-back']._fire('click');
ok('back clamps at step 1', h.reg['tour-eyebrow'].textContent === 'Step 1 of 5');
h.tour.renderTourStep(1);
h.reg['tour-dots-tip'].children[3]._fire('click');
ok('tip dot jumps to step 4', h.reg['tour-eyebrow-tip'].textContent === 'Step 4 of 5');
h.reg['tour-back-tip']._fire('click');
ok('tip back steps to 3', h.reg['tour-eyebrow-tip'].textContent === 'Step 3 of 5');
h.reg['tour-skip-tip']._fire('click');
ok('tip skip closes everything', hidden(h.reg, 'tour-view') && hidden(h.reg, 'tour-tip'));

// 30-32: keyboard: arrows move, Escape closes + remembers.
h.reg['tutorial-open-btn']._fire('click');
h.tour.renderTourStep(1);
h.reg['tour-view']._fire('keydown', { key: 'ArrowRight', preventDefault: function () {} });
ok('ArrowRight advances', h.reg['tour-eyebrow-tip'].textContent === 'Step 3 of 5');
h.reg['tour-view']._fire('keydown', { key: 'ArrowLeft', preventDefault: function () {} });
ok('ArrowLeft retreats', h.reg['tour-eyebrow-tip'].textContent === 'Step 2 of 5');
h.reg['tour-view']._fire('keydown', { key: 'Escape', preventDefault: function () {} });
ok('Escape closes + marks seen', hidden(h.reg, 'tour-view') &&
  h.store._m['sakay-tour-seen-v1'] === '1');

// 33: open route picker suppresses the tour (fresh install ordering).
var h2 = bootHarness({ pickerOpen: true });
h2.tour.maybeShowFirstRunTour();
ok('tour waits while route picker owns the screen', hidden(h2.reg, 'tour-view'));

// 34: ?tour=1 forces the tour even for seen users.
var h3 = bootHarness();
h3.store._m['sakay-tour-seen-v1'] = '1';
h3.state.tourRequested = true;
h3.tour.maybeShowFirstRunTour();
ok('?tour=1 reopens for seen users', !hidden(h3.reg, 'tour-view'));

// 35: private mode (storage throws) never nags on boot.
var h4 = bootHarness({ throwing: true });
h4.tour.maybeShowFirstRunTour();
ok('private mode treats tour as seen', hidden(h4.reg, 'tour-view'));

// 36: zero-size target falls back to the centered modal (never a dead veil).
var h5 = bootHarness({ zeroRect: true });
h5.tour.renderTourStep(1);
ok('missing target falls back to modal', !hidden(h5.reg, 'tour-modal') && hidden(h5.reg, 'tour-tip'));

// 37: resize re-lays the frame while a spot step is open.
ok('resize listener registered', (h.window._listeners.resize || []).length === 1);
h.reg['tutorial-open-btn']._fire('click');
h.tour.renderTourStep(1);
h.window._listeners.resize.forEach(function (f) { f(); });
ok('resize keeps the veil on target', h.reg['tour-veil-t'].style.height === '90px');

console.log('\nALL TOUR TESTS PASSED (' + n + ' checks)');
