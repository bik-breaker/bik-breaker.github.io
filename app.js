// bik-breaker — THE RETURN. He calls home from altitude; his call goes out gold,
// the answer comes back blue and stays as a mark on the visor.
// Spec: design/BREAKER-BUILD-SPEC.md. Model text only ever goes through textContent.
'use strict';

// ── Constants and the app-wide harness ────────────────────────
const SILENCE_MS = 1800, TAP_MS = 350, COPY_CAP = 20000, LOCK_IDLE = 30000, PING_MS = 3000, PING_TO = 4000,
      PROBE_TO = 6000, FAST_REJECT = 1500, SCRUB_MS = 1200, BOX_HOLD = 600, AWAY_MS = 120000, COLD_GAP = 30 * 60e3;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;     // read live, every use
const buzz = p => { if (!document.hidden) try { navigator.vibrate?.(p); } catch {} };
const $ = s => document.querySelector(s);
const APP = { ctl: new AbortController(), timers: new Set(), observers: [] };
APP.signal = APP.ctl.signal;
APP.after = (ms, fn) => { const id = setTimeout(() => { APP.timers.delete(id); fn(); }, ms); APP.timers.add(id); return id; };
APP.clear = id => { clearTimeout(id); APP.timers.delete(id); };
const on = (el, ev, fn, opts = {}) => el.addEventListener(ev, fn, { ...opts, signal: APP.signal });
const sleep = (ms, signal) => new Promise(res => { const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const SVG = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

// ── What the phone keeps: the address, the key, the callsign, typed mode. Nothing else. ──
const store = {
  get: k => { try { return localStorage.getItem('breaker.' + k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('breaker.' + k, v); } catch {} },
};
let API = store.get('api') || '', TOKEN = store.get('token') || '';
const callsign = () => (store.get('callsign') || 'HOME').toUpperCase();
const followUp = () => store.get('followup') !== '0';
// Which voice reads the answers: the laptop's default (Onyx) unless he picked another
// in PRE-TRIP (12-05, Heart for a female voice). Only names the laptop listed are kept.
const voiceOf = h => { const v = store.get('voice'); return v && (h?.voices || [v]).includes(v) ? v : (h?.voice || ''); };
// The build THIS page runs. sw.js carries the same string as its VERSION and the two
// are bumped together (as Dispatch does, card #541): a page whose BUILD is behind its
// worker's VERSION is old, and the version pill in the top bar says so.
const BUILD = 'breaker-shell-v6';
const CHECK_EVERY_MS = 5 * 60000;              // the mic opens again after an answer (on unless he turns it off)
const words = s => s.replaceAll('{HOME}', callsign()).replaceAll('{home}', callsign().toLowerCase());
const hdr = (h = {}) => ({ ...h, Authorization: `Bearer ${TOKEN}` });
async function api(path, opts = {}){
  const r = await fetch(API + path, { ...opts, headers: hdr({ 'Content-Type': 'application/json', ...opts.headers }) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok){ const e = new Error(body.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return body;
}
const when = s => Date.parse(s.replace(' ', 'T') + 'Z');          // the laptop writes UTC without a zone

// ── Elements ──────────────────────────────────────────────────
const lens = $('#bb-lens'), box = lens.querySelector('.bb-visor-box'), glass = lens.querySelector('.bb-glass');
const scaleSvg = lens.querySelector('.bb-scale'), marksEl = lens.querySelector('.bb-marks'), pings = lens.querySelector('.bb-pings');
const arm = lens.querySelector('.bb-arm'), drop = lens.querySelector('.bb-drop'), scrim = lens.querySelector('.bb-scrim');
const secs = lens.querySelector('.bb-secs'), action = lens.querySelector('.bb-action'), sheen = lens.querySelector('.bb-sheen');
const fusePath = lens.querySelector('.bb-fuse path'), nums = [...lens.querySelectorAll('.bb-num')];
const capEl = $('#bb-cap'), wordEl = $('#bb-word'), subEl = $('#bb-sub'), moreBtn = $('#bb-more');
const log = $('#bb-log'), latestBtn = $('#bb-latest'), titleText = $('#bb-title-text'), dot = $('#bb-dot');
const voice = $('#bb-voice'), leaveIt = $('#bb-leave'), typedBox = $('#bb-typed'), textBox = $('#bb-text');
const sortiesSheet = $('#bb-sorties'), boxSheet = $('#bb-box'), pretripSheet = $('#bb-pretrip');
if ((navigator.hardwareConcurrency || 8) <= 4) document.body.classList.add('bb-lite');

// ── Session state, derived from the laptop on every open, held in memory only ──
const S = {
  sid: null, sessions: [], bySid: new Map(), health: null, contact: 'unknown', pingOK: true,
  waited: new Map(), cold: new Set(), coldStart: new Set(), away: new Set(), pending: null, booted: false,
};
let F = null;                                                     // the one live flight
const live = f => !!f && f === F && !f.signal.aborted;            // only the live call may touch the glass

// ── The flight harness: one call, one end() that kills everything it started ──
function newFlight(kind){
  const ctl = new AbortController();
  const f = { kind, signal: ctl.signal, timers: new Set(), anims: new Set(), raf: 0, took: false, spoke: false };
  f.after = (ms, fn) => { const id = setTimeout(() => { f.timers.delete(id); if (!f.signal.aborted) fn(); }, ms); f.timers.add(id); return id; };
  f.clear = id => { clearTimeout(id); f.timers.delete(id); };
  f.anim = a => { f.anims.add(a); a.finished.then(() => f.anims.delete(a), () => {}); return a; };
  f.end = why => { if (ctl.signal.aborted) return; ctl.abort(why);
    if (f === F) try { fillerAudio.pause(); } catch {}             // "Copy that" ends with the call that asked for it
    f.timers.forEach(clearTimeout); f.timers.clear();
    f.anims.forEach(a => a.cancel()); f.anims.clear();             // cancel = land on the inline truth
    cancelAnimationFrame(f.raf); f.raf = 0;
    if (f.rec){ f.rec.onstop = null; try { f.rec.state !== 'inactive' && f.rec.stop(); } catch {} } f.rec = null;
    f.stream?.getTracks().forEach(t => t.stop()); f.stream = null; f.src?.disconnect(); f.src = null;
    f.hb?.abort(); f.lock?.release().catch(() => {}); f.lock = null; f.wantsLock = false;
    f.canvas?.remove(); f.canvas = null;
    if (f === F){ led('off');                                       // a leaked hot mic reads as surveillance
      lens.removeAttribute('data-locked'); lens.removeAttribute('aria-pressed');
      pings.replaceChildren(); lens.removeAttribute('data-near'); lens.removeAttribute('data-late'); } };
  return f;
}

// ── Words: one big word, one plain line ───────────────────────
function caption(word, sub = '', ms = 0, level = ''){
  APP.clear(S.capT);
  wordEl.textContent = words(word); subEl.textContent = words(sub);
  capEl.dataset.level = level; capEl.removeAttribute('data-dim'); moreBtn.hidden = true;
  if (ms) S.capT = APP.after(ms, () => stateWords());
}
const sub = text => { subEl.textContent = words(text); };
function restSub(){
  if (S.contact !== 'up') return '';
  if (S.leftFlight) return '{home} will finish the last one first';
  if (S.typed) return 'tap the glass to send · hold to talk';
  const answers = allAnswers();
  if (answers.length < 10) return 'hold to talk · tap to lock';
  const newest = Math.max(...[...S.bySid.values()].flat().map(m => when(m.created_at)));
  const idle = (Date.now() - newest) / 3600e3;
  return idle >= 2 ? `{home} is up · may be cold, idle ${Math.floor(idle)} h` : '{home} is up';
}
function stateWords(){
  const st = lens.dataset.state;
  if (st === 'rest') return caption('READY', restSub());
  if (st === 'hot') return caption('HOT MIC', 'let go to send');
  if (st === 'locked') return caption('HOT MIC · LOCKED', reduced() ? 'sends after a pause · or tap' : 'tap to send · or just stop talking');
  if (st === 'copying') return caption('COPYING', '{home} is listening');
  if (st === 'inbound') return caption('INBOUND', S.health?.voice_ready === false ? 'voice warming up' : 'voice on the way');
  if (st === 'speaking') return caption('{HOME}');
}
const LABELS = { rest: 'Hold to talk to {HOME}. Tap to lock the mic.', locked: 'Mic locked. Tap to send.',
  fault: 'Tap for the action on the glass. Hold to talk.', speaking: 'Tap to pause. Hold to break in.' };
function setState(st){
  lens.dataset.state = st;
  lens.setAttribute('aria-label', words(LABELS[st] || LABELS.rest));
  capEl.setAttribute('aria-live', st === 'speaking' ? 'off' : 'polite');   // never talks over the voice
  if (st !== 'fault'){ lens.removeAttribute('data-fault'); action.hidden = true; }
  if (st === 'rest' && S.typed) glassAction('SEND');
  if (!['opening', 'wait', 'fault'].includes(st)) stateWords();
}
function led(mode){ lens.dataset.led = mode; if (mode === 'flash') APP.after(240, () => lens.dataset.led === 'flash' && led('off')); }
function glassAction(text){ action.textContent = words(text); action.hidden = !text; S.action = text; }

// ── The flood: gold fills his deck, blue falls from home's sky ──
function setFlood(kind){
  const st = lens.style;
  if (kind === 'gold'){ lens.dataset.flood = 'gold'; st.setProperty('--bb-lo', 0); st.setProperty('--bb-hi', .10); }
  else if (kind === 'sent'){ lens.dataset.flood = 'sent'; st.setProperty('--bb-hi', 0); }
  else if (kind === 'sky'){
    lens.dataset.flood = 'prep'; st.setProperty('--bb-lo', 1); st.setProperty('--bb-hi', 1);
    getComputedStyle(lens.querySelector('.bb-visor'), '::after').getPropertyValue('--bb-lo');   // commit the jump
    lens.dataset.flood = 'sky'; st.setProperty('--bb-lo', .38);
  } else if (kind === 'settle'){ lens.dataset.flood = 'settle'; st.setProperty('--bb-lo', 1); }
  else { lens.dataset.flood = 'none'; st.setProperty('--bb-lo', 0); st.setProperty('--bb-hi', 0); }
}

// ── Contact: gloss means home answered; flat means it didn't ──
function contact(res){
  const was = S.contact;
  S.contact = res.ok ? 'up' : 'none';
  lens.dataset.contact = dot.dataset.contact = S.contact;
  dot.setAttribute('aria-label', res.ok ? `Contact: ${callsign()} is up` : 'No contact');
  if (res.ok && was !== 'up') sheenOnce();
  if (res.ok && !S.booted && !S.loadingSky && !F && lens.dataset.state === 'rest') loadSky();
  return res;
}
function sheenOnce(){
  if (reduced()) return;
  sheen.animate([{ opacity: 0, translate: '-110% 0' }, { opacity: 1, offset: .3 }, { opacity: 0, translate: '110% 0' }],
    { duration: 900, easing: 'cubic-bezier(.2,0,0,1)' });
}
async function probe(){
  if (!navigator.onLine) return { ok: false, why: 'offline' };
  if (!API || !TOKEN) return { ok: false, why: 'unpaired' };
  for (let attempt = 0; attempt < 2; attempt++){
    const t0 = Date.now();
    try {
      const r = await fetch(API + '/api/health', { cache: 'no-store', signal: AbortSignal.any([APP.signal, AbortSignal.timeout(PROBE_TO)]) });
      if (!r.ok) return { ok: false, why: 'down', ms: Date.now() - t0 };
      S.health = await r.json();
      return { ok: true, ms: Date.now() - t0, health: S.health };
    } catch (e) {
      const ms = Date.now() - t0;
      if (APP.signal.aborted) return { ok: false, why: 'gone' };
      if (e.name === 'TimeoutError'){ if (attempt === 0) continue; return { ok: false, why: 'timeout', ms }; }
      return { ok: false, why: ms < FAST_REJECT ? 'reject' : 'timeout', ms };   // calibrate FAST_REJECT on the Fold
    }
  }
}

// ── Failure: the instrument drops out, the glass becomes his next action ──
const FAULTS = {
  'NO SIGNAL': { level: 'caution', line: 'This phone has no internet right now.', action: 'TRY AGAIN' },
  'NO SIGNAL:held': { level: 'caution', line: 'This phone has no internet. Your words are held here and go out when it is back.', action: 'SEND WHEN BACK' },
  'NO CONTACT:reject': { level: 'caution', line: 'Is Tailscale on? Open it and tap Connect. “Close all apps” turns it off.', action: 'TRY AGAIN',
    more: 'If Tailscale is on, the breaker program on the laptop may have stopped.' },
  'NO CONTACT:timeout': { level: 'caution', line: "The laptop isn't answering. Is it plugged in? On battery it may be asleep.", action: 'TRY AGAIN' },
  'NO CONTACT:down': { level: 'caution', line: 'The tunnel is fine, but the breaker program on the laptop has stopped.', action: 'TRY AGAIN' },
  'NO CONTACT:not-stored': { level: 'caution', line: "Your words didn't reach the laptop.", action: 'SEND' },
  'NOT PAIRED': { level: 'warn', line: "This phone's key doesn't match. Scan the setup code again.", action: 'OPEN PRE-TRIP' },
  'NOT PAIRED:new': { level: 'warn', line: 'Scan the setup code from the Mac to pair this phone.', action: 'OPEN PRE-TRIP' },
  'UNABLE:updating': { level: 'caution', line: 'The model is updating itself after a restart. Try again in a minute or two.', action: 'SAY AGAIN', tone: true },
  'UNABLE:other': { level: 'caution', line: "{HOME} didn't answer. Your question is saved.", action: 'SAY AGAIN', tone: true },
  'MIC OFF': { level: 'warn', line: "Chrome can't hear you. Lock icon → Permissions → Microphone. Or type it.", action: 'TYPE IT', mute: true },
  'NO VOICE': { level: 'none', line: 'Read it, or tap to try again.', action: 'TAP TO HEAR' },
  'TAP TO HEAR': { level: 'none', line: '', action: '▶ TAP TO HEAR' },
  '{HOME}:away': { level: 'none', line: 'answered while you were away', action: 'TAP TO HEAR' },
  'NOT PAIRED:badkey': { level: 'warn', line: "That setup code's key didn't match the laptop. Make a new code on the Mac.", action: 'OPEN PRE-TRIP' },
  'NO CONTACT:pairing': { level: 'caution', line: "Couldn't reach the laptop to check the setup code. Scan it again once the laptop is up.", action: 'TRY AGAIN' },
  "DIDN'T CATCH THAT:slow": { level: 'caution', line: 'The laptop took too long to hear it. Your words are kept.', action: 'SEND IT AGAIN' },
};
function fault(f, word, why){
  if (f && (f.left || f !== F)) return leftOutcome(f, null);        // a call he left, or an old one, never takes the glass
  if (f) trip(f, (word + (why ? ':' + why : '')).toLowerCase());
  if (f){ f.landed = true; f.hb?.abort(); f.arm?.pause(); releaseWake(f); }
  const spec = FAULTS[word + (why ? ':' + why : '')] ?? FAULTS[word];
  S.fault = { word, why, spec, f };
  lens.dataset.fault = spec.level === 'none' ? 'none' : spec.level;
  setState('fault'); caption(word, spec.line, 0, spec.level === 'none' ? '' : spec.level);
  if (spec.more) moreBtn.hidden = false;
  glassAction(spec.action); leaveIt.hidden = true;
  if (f?.take && !f.sent && word !== 'NOT PAIRED'){ S.fault.resend = true; glassAction('SEND IT AGAIN'); }   // the take is held, not lost
  led(spec.mute ? 'mute' : 'off');
  if (f?.visibleAtSend && !document.hidden){ buzz([30, 60, 30]); if (spec.tone) unable(); }
  if (!f && ['NO CONTACT', 'NO SIGNAL'].includes(word) && why !== 'pairing') retryLater(word);
}
function retryLater(word){                                         // no contact at rest: look again at 5/10/20/60 s while he can see it
  APP.clear(S.retryT);
  const n = S.retryN = (S.retryN || 0) + 1;
  if (n > 4) return;
  S.retryT = APP.after([5, 10, 20, 60][n - 1] * 1000, () => { if (!document.hidden && S.fault?.word === word && !S.fault.f) checkIn(); });
}
function leftOutcome(f, reply){                                    // after LEAVE IT (or from an old call) it all lands quietly in the log
  if (S.leftFlight === f) S.leftFlight = null;
  if (reply) landQuiet(f, reply);
  else { trip(f, 'left, unanswered'); unanswered(f); f.end('left'); }
  if (lens.dataset.state === 'rest') stateWords();
}
function clearFault(){ S.fault = null; lens.removeAttribute('data-fault'); led('off'); setState('rest'); }
async function runFaultAction(){
  const fl = S.fault; if (!fl) return;
  const act = fl.spec.action;
  if (fl.resend && !fl.f.signal.aborted){ const f = fl.f; clearFault(); F = f; f.landed = false; f.resending = true; setState('copying'); return fireMicEnded(f); }
  if (act === 'TRY AGAIN'){
    if (fl.f?.sent && fl.f.sid && !fl.f.signal.aborted){             // a question is out there: go and find its answer
      const f = fl.f; clearFault(); F = f; f.landed = false; setState('wait'); return afterNetFail(f, 0, true); }
    clearFault(); S.retryN = 0; caption('READY', 'checking on {home}…'); return checkIn(); }
  if (act === 'OPEN PRE-TRIP') return openPretrip();
  if (act === 'TYPE IT'){ clearFault(); return setTyped(true); }
  if (act === 'SEND WHEN BACK') return;                            // it goes by itself on `online`
  if (act === 'SEND' || act === 'SAY AGAIN') return sayAgain(fl.f?.sent ?? S.lastSent);
  if (act.includes('TAP TO HEAR')) return hear(fl.reply ?? S.lastReply, fl.from || 0);
}

// ── Pointer grammar: holds talk, taps act, a hold while home speaks breaks in ──
function down(){
  const st = lens.dataset.state;
  lens.toggleAttribute('data-down', true);
  if (st === 'locked' || (['opening', 'hot'].includes(st) && F?.locked)){ F.tapSend = true; return; }   // second tap = send (on up)
  if (st === 'speaking'){ S.downAt = Date.now(); S.breakT = APP.after(TAP_MS, breakIn); return; }
  if (st === 'fault' || (st === 'rest' && S.typed)){ S.downAt = Date.now(); S.faultT = APP.after(TAP_MS, () => { const d = S.downAt; S.faultT = null; S.downAt = null; clearFault(); startCall(d); }); return; }
  if (st !== 'rest') return;                                       // copying / wait / inbound: one call at a time
  S.downAt = null; startCall();
}
function up(){
  lens.removeAttribute('data-down');
  const st = lens.dataset.state, quick = Date.now() - (S.downAt ?? F?.downAt ?? 0) < TAP_MS;
  if (st === 'speaking'){ APP.clear(S.breakT); if (quick) togglePause(); S.downAt = null; return; }
  if (S.faultT && S.downAt){ APP.clear(S.faultT); S.faultT = null; S.downAt = null;
    if (!quick) return;
    if (st === 'rest' && S.typed) return sendTyped();
    return runFaultAction(); }
  if (!F || F.kind !== 'call') return;
  if (F.tapSend){ F.tapSend = false; return endTake(F); }
  if (!['opening', 'hot'].includes(st) || F.locked) return;
  if (F.scratch) return scratch(F, 'SCRATCHED', 'Nothing was sent.');
  if (Date.now() - F.downAt < TAP_MS) return lockMic(F);
  endTake(F);
}
on(lens, 'pointerdown', e => { if (e.button > 0) return; lens.setPointerCapture(e.pointerId); down(); });
on(lens, 'pointermove', e => { if (!F || F.kind !== 'call' || !['opening', 'hot'].includes(lens.dataset.state) || F.locked) return;
  F.scratch = e.clientY < lens.getBoundingClientRect().top - 48;   // slide up off the glass = scratch
  lens.toggleAttribute('data-scratch', F.scratch); });
on(lens, 'pointerup', up);
on(lens, 'pointercancel', () => { lens.removeAttribute('data-down');
  APP.clear(S.breakT); APP.clear(S.faultT); S.faultT = null; S.downAt = null;   // a back gesture or the fold mid-hold starts nothing
  if (F?.kind === 'call' && !F.locked && ['opening', 'hot'].includes(lens.dataset.state)) scratch(F, 'SCRATCHED', 'Interrupted. Nothing was sent.'); });
on(lens, 'contextmenu', e => e.preventDefault());
on(lens, 'click', e => e.preventDefault());
on(lens, 'keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat){ e.preventDefault(); down(); } });
on(lens, 'keyup', e => { if (e.key === ' ' || e.key === 'Enter'){ e.preventDefault(); up(); } });

function startCall(heldSince = Date.now()){
  if (!API || !TOKEN) return fault(null, 'NOT PAIRED', 'new');
  try { fillerAudio.pause(); } catch {}                            // never into an open mic
  F?.end('new call'); F = newFlight('call'); F.downAt = heldSince;
  S.fault = null; lens.removeAttribute('data-fault'); action.hidden = true;
  setState('opening'); led('opening'); ac();                        // unlock audio inside the gesture
  openMic(F); probe().then(contact);                               // the glass learns the link while he talks
}
function lockMic(f){ f.locked = true; buzz([12, 40, 12]); lens.toggleAttribute('data-locked', true); lens.setAttribute('aria-pressed', 'true');
  if (lens.dataset.state === 'hot') setState('locked');            // LOCKED shows only once the mic is really open
  f.idle = f.after(LOCK_IDLE, () => { if (!f.spoke) f.auto ? scratch(f, 'READY', 'mic closed · tap to talk') : scratch(f, "DIDN'T CATCH THAT", 'Nothing was sent.'); }); }
function scratch(f, word, line){
  if (f && f !== F){ f.end('old'); return; }                         // an old call never takes the glass
  if (f?.took) trip(f, word.toLowerCase());                         // a take that went nowhere is part of the drive too
  f?.end('scratch'); if (f === F) F = null;
  setFlood('none'); led('off'); buzz([6]);
  setState('rest'); caption(word, line, 2000);
}
function breakIn(){ S.downAt = null; stopVoice(); F?.end('break-in'); buzz([12]); startCall(Date.now() - TAP_MS); }

// ── The mic: the phone records, the laptop hears (never Google) ──
async function openMic(f){
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return micOff(f, true);
  try {
    f.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (f.signal.aborted) return;
    if (f.auto){ f.end('your turn refused'); if (F === f) F = null; setFlood('none'); return setState('rest'); }   // no fault for a mic he didn't ask for
    return e.name === 'NotAllowedError' || e.name === 'SecurityError' ? micOff(f) : scratch(f, "DIDN'T CATCH THAT", 'The mic would not open. Nothing was sent.');
  }
  if (f.signal.aborted){ f.stream.getTracks().forEach(t => t.stop()); f.stream = null; return; }
  f.mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  f.blobs = []; f.pieces = [];
  startRec(f); f.startedAt = Date.now();
  holdWake(f);                                                       // a hot mic waits up to 30 s: the screen must not sleep under it
  f.after(110000, () => endTake(f));                                // the laptop hears up to 2 minutes
  setFlood('gold');
  setState(f.locked ? 'locked' : 'hot'); led('hot'); buzz([12]);
  if (f.auto) sub('your turn · just talk');
  if (f.tapSend){ f.tapSend = false; return endTake(f); }          // he tapped again before the mic opened
  if (f.released) return endTake(f);
  level(f);
}
// Hear while he talks (12-05): each piece of a take is its own recording. At a pause
// mid-take the piece so far goes to the laptop's ears while he keeps talking, so when
// he stops, only the last piece is left to hear.
function startRec(f){
  const rec = new MediaRecorder(f.stream, f.mime ? { mimeType: f.mime } : {});
  rec.chunks = []; rec.startedAt = Date.now();
  rec.ondataavailable = e => e.data.size && rec.chunks.push(e.data);
  rec.onstop = () => fireMicEnded(f);
  rec.start(250); f.rec = rec;
}
function rotate(f){
  const old = f.rec;
  if (!old || old.state !== 'recording' || f.took || Date.now() - old.startedAt < 2500) return;
  old.onstop = () => { const blob = new Blob(old.chunks, { type: old.mimeType || 'audio/webm' });
    if (blob.size >= 1000){ f.blobs.push(blob); f.pieces.push(hearBlob(f, blob)); } };
  try { old.stop(); } catch { return; }
  f.spokeSincePiece = false;
  startRec(f);
}
function hearBlob(f, blob){                                         // one piece to the laptop's ears; never rejects
  const cap = Math.max(COPY_CAP, 15000 + 1.2 * blob.size / 4);     // ~4 bytes per ms of opus: longer pieces take longer
  return fetch(`${API}/api/hear`, { method: 'POST', headers: hdr({ 'Content-Type': blob.type || 'audio/webm' }), body: blob,
    signal: AbortSignal.any([f.signal, AbortSignal.timeout(cap)]) })
    .then(async res => ({ res, got: await res.json().catch(() => ({})) }), err => ({ err }));
}
function micOff(f, missing){
  f.end('mic off'); if (f === F) F = null;
  setFlood('none');
  if (missing){ setState('rest'); return setTyped(true); }
  fault(null, 'MIC OFF');
}
// His level drives the gold, and his silence burns the fuse. The noise floor is
// measured from the first 300 ms of each take, so cab noise doesn't count as talking.
function level(f){
  let an;
  try { const c = ac(), mute = c.createGain(); mute.gain.value = 0;
    f.src = c.createMediaStreamSource(f.stream); an = c.createAnalyser(); an.fftSize = 1024; f.src.connect(an).connect(mute).connect(c.destination); }
  catch { f.spoke = true; return; }                                // no analyser: hold and tap still work, no fuse
  const buf = new Float32Array(an.fftSize);
  let floor = 0, n = 0, loud = false, quietSince = 0, shown = .10, last = 0;
  const frame = now => {
    if (f.signal.aborted || !f.rec) return;
    f.raf = requestAnimationFrame(frame);
    if (now - last < 33) return; last = now;
    an.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    const rms = Math.sqrt(s / buf.length);
    if (Date.now() - f.startedAt < 300){ floor = n++ ? Math.min(floor, rms) : rms; return; }
    const thr = Math.min(.2, Math.max(.02, floor * 3 + .008));
    if (rms > thr){
      if (!loud){ loud = true; f.spoke = true; onSpeech(f); }
      quietSince = 0;
    } else if (loud && rms < thr * .7){
      quietSince ||= Date.now();
      if (Date.now() - quietSince > 120){ loud = false; armFuse(f); }
    }
    if (!loud && f.spoke && quietSince && Date.now() - quietSince > 700 && f.rotatedFor !== quietSince){
      f.rotatedFor = quietSince; rotate(f);                         // a breath mid-take: send the piece so far
    }
    const target = Math.min(.38, .10 + Math.max(0, rms - floor) * 2.4);
    shown += (target - shown) * .35;
    if (Math.abs(shown - parseFloat(lens.style.getPropertyValue('--bb-hi') || 0)) > .008) lens.style.setProperty('--bb-hi', shown.toFixed(3));
  };
  f.raf = requestAnimationFrame(frame);
}
function onSpeech(f){ f.spokeSincePiece = true; if (f.fuse){ f.fuse.cancel(); f.fuse = null; } f.clear(f.fuseT); f.clear(f.idle); }
function armFuse(f){                                               // he went quiet: only while locked, once he has spoken
  if (!f.locked || !f.spoke || f.took) return;
  onSpeech(f);
  if (!reduced()) f.fuse = f.anim(fusePath.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
    { duration: SILENCE_MS, easing: 'linear', fill: 'forwards' }));
  f.fuseT = f.after(SILENCE_MS, () => endTake(f));
}
function endTake(f){
  if (f.took) return;
  if (!f.rec){ f.released = true; return; }                        // still opening: end it as soon as it is open
  f.took = true; f.endAt = Date.now(); f.clear(f.fuseT); f.clear(f.idle); f.fuse?.cancel();
  cancelAnimationFrame(f.raf); f.raf = 0;
  lens.removeAttribute('data-locked'); lens.removeAttribute('aria-pressed');
  setState('copying'); buzz([8]);
  try { f.rec.state !== 'inactive' ? f.rec.stop() : fireMicEnded(f); } catch { fireMicEnded(f); }
}
async function fireMicEnded(f){
  f.stream?.getTracks().forEach(t => t.stop()); f.stream = null; f.src?.disconnect(); f.src = null; led('off');
  if (f.signal.aborted) return;
  if (!f.took){ f.took = true; f.endAt = Date.now(); setState('copying'); }   // the recorder ended on its own
  if (f.resending) f.pieces = f.blobs.map(b => hearBlob(f, b));   // SEND IT AGAIN: every piece, from the top
  else {
    const last = new Blob(f.rec?.chunks || [], { type: f.rec?.mimeType || 'audio/webm' });
    const quietTail = f.pieces.length && !f.spokeSincePiece;        // only room noise since the last piece went
    if (last.size >= 1000 && !quietTail){ f.blobs.push(last); f.pieces.push(hearBlob(f, last)); }
  }
  f.resending = false;
  if (!f.blobs.length) return scratch(f, "DIDN'T CATCH THAT", 'Nothing was sent.');
  f.take = true;                                                   // the pieces are kept for SEND IT AGAIN until heard
  if (!navigator.onLine) return fault(f, 'NO SIGNAL');
  const heardAll = await Promise.all(f.pieces);
  f.heardAt = Date.now();
  if (f.signal.aborted) return;
  const broke = heardAll.find(h => h.err);
  if (broke){
    const p = await probe(); contact(p);
    if (p.ok && broke.err.name === 'TimeoutError') return fault(f, "DIDN'T CATCH THAT", 'slow');
    return noContact(f, p);
  }
  if (heardAll.some(h => h.res.status === 401)) return fault(f, 'NOT PAIRED');
  if (heardAll.some(h => h.res.status === 413)) return scratch(f, 'TOO LONG', 'Say it in pieces.');
  if (heardAll.some(h => h.res.status >= 500)){ S.voiceDown = true; return scratch(f, "DIDN'T CATCH THAT", 'Voice to text is down on the laptop. Type it, or try again.'); }
  const text = heardAll.filter(h => h.res.ok).map(h => (h.got.text || '').trim()).filter(Boolean).join(' ');
  if (!text) return scratch(f, "DIDN'T CATCH THAT", 'Nothing was sent.');
  const each = heardAll.map(h => h.got.heard || {});
  const heard = { model: each[0].model, seconds: +each.reduce((a, h) => a + (h.seconds || 0), 0).toFixed(1),
                  ms: Math.max(...each.map(h => h.ms || 0)), pieces: each.length };
  f.take = null; f.blobs = []; f.heard = heard;
  if (rateByVoice(f, text)) return;                                // "good copy" / "bad copy" rates the last answer
  send(f, text, heard);
}
function noContact(f, p){
  if (p.why === 'offline') return fault(f, 'NO SIGNAL');
  if (p.why === 'unpaired') return fault(f, 'NOT PAIRED', 'new');
  fault(f, 'NO CONTACT', p.ok ? 'timeout' : p.why);
}

// ── Send and wait: the /say POST never gets an abort signal ──
async function send(f, text, heard){
  f.sent = S.lastSent = text.trim(); f.sentAt = Date.now(); f.endAt ||= f.sentAt; f.visibleAtSend = !document.hidden; f.kind = 'call';
  setState('wait'); buzz([8, 40, 8]); lens.removeAttribute('data-locked');
  setFlood('sent'); led('flash');                                   // his gold drains into the mask
  addRow({ role: 'user', content: f.sent }, { fresh: true });
  f.scale = scaleMs(); paintScale(f); subAtSend(f);
  startArm(f); tick(f); heartbeat(f); holdWake(f);
  f.after(2500, () => filler(f));                                  // a slow answer gets "Copy that. Give me a second."
  leaveIt.hidden = true;
  let res, body = {};
  try {
    if (!S.sid){ const s = await api('/api/sessions', { method: 'POST', body: '{}' }); S.sid = s.id; S.bySid.set(s.id, []); S.sessions.unshift({ ...s, count: 0 }); titleText.textContent = s.title; }
    f.sid = S.sid;
    res = await fetch(`${API}/api/sessions/${f.sid}/say`, { method: 'POST',
      headers: hdr({ 'Content-Type': 'application/json' }), body: JSON.stringify({ text: f.sent, ...(heard ? { heard } : {}),
        ...(store.get('think') === '1' ? { think: true } : {}), ...(store.get('voice') ? { voice: store.get('voice') } : {}) }) });
    body = await res.json().catch(() => ({}));
    f.repliedAt = Date.now();
  } catch (e) {
    if (e.status === 401) return fault(f, 'NOT PAIRED');
    return afterNetFail(f);                                        // reconcile before SAY AGAIN, always
  }
  if (f.signal.aborted && !f.left) return;                          // pagehide etc: the next open reconciles
  if (res.status === 401) return fault(f, 'NOT PAIRED');
  if (body.user) settleUser(body.user);
  const sess = S.sessions.find(x => x.id === f.sid);
  if (sess?.title === 'New session' && body.user){ sess.title = body.user.content.slice(0, 48); if (S.sid === f.sid) titleText.textContent = sess.title; }
  if (res.status === 502){ unanswered(f); return fault(f, 'UNABLE', /refused|10061/i.test(body.error || '') ? 'updating' : 'other'); }
  if (!res.ok || !body.reply){ unanswered(f); return fault(f, 'UNABLE', 'other'); }
  land(f, body.reply);
}
function unanswered(f){ if (f.sent && f.sid === S.sid) markUnanswered(f.sent); }
function subAtSend(f){
  if (f && f !== F) return;
  if (BAND.n >= 5) sub(`{home} is thinking · usually ${band(BAND.p25)}–${band(BAND.p75)} s`);
  else if (BAND.n > 0) sub(`learning your laptop · ${BAND.n} of 5`);
  else sub('{home} is thinking');
  caption('STAND BY', subEl.textContent);
}
const band = ms => Math.round(ms / 1000);
function startArm(f){
  const span = geom().span;
  f.arm?.cancel(); f.scrimA?.cancel();
  f.arm = f.anim(arm.animate([{ transform: `rotate(${-span}deg)` }, { transform: `rotate(${span}deg)` }],
    { duration: f.scale, easing: 'linear', fill: 'forwards' }));
  f.scrimA = f.anim(scrim.animate([{ opacity: 0 }, { opacity: .5 }], { duration: reduced() ? 1 : 12000, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' }));
  resync(f);
  if (reduced()) f.arm.pause();                                    // stepped by tick() instead
}
const resync = f => { if (!f?.sentAt || f.landed || document.hidden) return; const t = Date.now() - f.sentAt;
  for (const a of [f.arm, f.scrimA]) if (a && a.playState !== 'finished') a.currentTime = Math.min(t, a.effect.getTiming().duration); };
function tick(f){                                                  // one aligned 1 Hz timer, no rAF
  if (f.signal.aborted || f.landed || f.left) return;
  const t = Date.now() - f.sentAt;
  secs.textContent = Math.floor(t / 1000);
  if (reduced()) f.arm.currentTime = Math.min(t, f.scale);
  if (BAND.n >= 5){
    lens.toggleAttribute('data-near', t >= BAND.p25 && t <= BAND.p90);
    lens.toggleAttribute('data-late', t > 2 * BAND.p50);
    if (!f.lost){
      if (t > BAND.p90 && S.pingOK) sub('taking longer · still connected');
      else if (t >= BAND.p25 && t <= BAND.p90) sub('due about now');
    }
  }
  if (t >= 60000) leaveIt.hidden = false;
  f.after(1000 - (t % 1000) + 5, () => tick(f));
}
async function heartbeat(f){                                       // real round trips, not a spinner
  f.hb = new AbortController(); let miss = 0;
  const signal = AbortSignal.any([f.signal, f.hb.signal]);
  while (!signal.aborted){
    await sleep(PING_MS, signal);
    if (signal.aborted) return;
    if (document.hidden) continue;
    const t = Date.now();
    try {
      const r = await fetch(API + '/api/health', { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(PING_TO)]) });
      if (!r.ok) throw 0;
      miss = 0; S.pingOK = true; ping(f, t, true);
      if (f.lost){ f.lost = false; subAtSend(f); }
    } catch {
      if (signal.aborted) return;
      S.pingOK = false; ping(f, t, false);
      if (++miss >= 2 && !f.lost){ f.lost = true; caption('LOST CONTACT', 'The laptop stopped answering. If it was mid-answer, the answer will be waiting.', 0, 'caution'); }
    }
  }
}
function ping(f, t, ok){
  const p = el('i', 'bb-ping' + (ok ? '' : ' miss'));
  p.style.setProperty('--t', Math.min(1, (t - f.sentAt) / f.scale));
  pings.append(p);
  while (pings.children.length > 20) pings.firstChild.remove();
}
async function holdWake(f){
  f.wantsLock = true;
  if (f.lock || f.lockAsk) return;                                  // one lock per call, from the open mic to the answer
  f.lockAsk = true;
  try {
    const lock = await navigator.wakeLock?.request('screen'); if (!lock) return;
    if (!f.wantsLock){ lock.release().catch(() => {}); return; }
    f.lock = lock; lock.addEventListener('release', () => { if (f.lock === lock) f.lock = null; });   // hidden: Chrome drops it
  } catch {} finally { f.lockAsk = false; }
}
function releaseWake(f){ f.wantsLock = false; f.lock?.release().catch(() => {}); f.lock = null; }
async function afterNetFail(f, firstWait = 5, resumed = false){
  if (live(f)){
    f.lost = !resumed;
    if (resumed) caption('STAND BY', 'checking with {home}…');
    else caption('LOST CONTACT', 'The laptop stopped answering. If it was mid-answer, the answer will be waiting.', 0, 'caution');
  }
  for (const wait of [firstWait, 10, 20, 60, 60, 60, 60, 60]){
    await sleep(wait * 1000, f.signal);
    if (f.signal.aborted) return;
    while (document.hidden){ await sleep(1000, f.signal); if (f.signal.aborted) return; }
    const p = await probe(); contact(p);
    if (!p.ok) continue;
    if (!f.sid) return fault(f, 'NO CONTACT', 'not-stored');
    let r; try { r = await reconcile(f.sid, f.sent); } catch { continue; }
    if (r.state === 'answered') return land(f, r.reply);
    if (r.state === 'failed'){ unanswered(f); return fault(f, 'UNABLE', 'other'); }
    if (r.state === 'not-stored') return fault(f, 'NO CONTACT', 'not-stored');
    if (live(f)){ f.lost = false; subAtSend(f); }                    // still thinking: keep waiting
  }
  fault(f, 'NO CONTACT', 'timeout');
}
// Never lose an answer, never send a duplicate. Each answer names its question (reply_to),
// so two questions in flight can't swap answers; rows from before reply_to pair by order.
async function reconcile(sid, sent){
  const m = await api(`/api/sessions/${sid}/messages`), u = m.findLast(x => x.role === 'user' && x.content === (sent || '').trim());
  S.bySid.set(sid, m);
  if (!u) return { state: 'not-stored' };
  const r = answerTo(m, u);
  return r ? { state: 'answered', reply: r } : { state: u.error ? 'failed' : 'still-thinking', u };
}
const answerTo = (m, u) => m.find(x => x.role === 'assistant' && x.reply_to === u.id)
  ?? (m.some(x => x.reply_to != null) ? null : m.find(x => x.role === 'assistant' && x.id > u.id));
async function watchPending(f, text, since, sid = S.sid){          // the laptop is still on it: show the wait, poll for the answer
  f.sent = text; f.sid = sid; f.sentAt = since; f.scale = scaleMs(); f.visibleAtSend = !document.hidden;
  setState('wait'); paintScale(f); subAtSend(f); startArm(f); tick(f); heartbeat(f); holdWake(f);
  while (!f.signal.aborted){
    await sleep(5000, f.signal); if (f.signal.aborted) return;
    let r; try { r = await reconcile(sid, text); } catch { continue; }
    if (r.state === 'answered') return land(f, r.reply);
    if (r.state === 'failed' || Date.now() - since > 330000){        // the laptop gives up at 300 s; so does the glass
      if (live(f)) renderLog(); unanswered(f); return fault(f, 'UNABLE', 'other'); }
    if (r.state === 'not-stored'){ f.end('gone'); if (F === f){ F = null; setState('rest'); } return; }
  }
}
async function sayAgain(text){
  if (!text || !['rest', 'fault'].includes(lens.dataset.state)) return;   // one call at a time
  F?.end('say again'); const f = F = newFlight('call'); f.visibleAtSend = !document.hidden;
  clearFault(); setState('wait'); caption('STAND BY', 'checking with {home}…');
  if (S.sid){
    try {
      const r = await reconcile(S.sid, text);
      if (!live(f)) return;
      if (r.state === 'answered'){ f.sent = text; f.sid = S.sid; f.scale = scaleMs(); renderLog(); return land(f, r.reply, true); }
      if (r.state === 'still-thinking') return watchPending(f, text, when(r.u.created_at));
    } catch (e) {
      if (!live(f)) return;
      if (e.status === 401) return fault(f, 'NOT PAIRED');
      const p = await probe(); contact(p);
      if (!live(f)) return;
      if (!p.ok) return noContact(f, p);
    }
  }
  send(f, text, null);
}

// ── The return: the hand stops dead, blue falls, the voice comes home ──
function land(f, reply, away = false){
  if (f.left || f !== F) return leftOutcome(f, reply);
  f.landed = true; f.hb?.abort(); f.arm?.pause(); led('off'); leaveIt.hidden = true;
  const sc = f.scale, waited = away ? reply.ms : Date.now() - f.sentAt;
  secs.textContent = Math.round(waited / 1000);                    // what he lived, frozen
  if (!away) S.waited.set(reply.id, waited);
  const t = Math.min(reply.ms, sc) / sc, tw = Math.min(waited, sc) / sc;
  const before = BAND.n, firstEver = allAnswers().length === 0;
  storeReply(reply); learn();
  const mark = SKY.landed(reply, t);
  paintSliver(t, tw);
  if (!reduced()){
    f.anim(drop.animate([{ scale: 1 }, { scale: 1.6, offset: .4 }, { scale: 0 }], { duration: 420, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' }));
    f.anim(mark.animate([{ '--t': tw, scale: 0 }, { '--t': tw, scale: 1.6, offset: .4 }, { '--t': t, scale: 1 }],
      { duration: 700, easing: 'cubic-bezier(.16,1,.3,1)' }));
  }
  f.anim(scrim.animate([{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }], { duration: reduced() ? 1 : 400, fill: 'forwards', easing: 'cubic-bezier(.2,0,0,1)' }));
  setState('inbound'); setFlood('sky'); buzz([10, 60, 10]);
  lens.removeAttribute('data-near'); lens.removeAttribute('data-late');
  if (away) S.away.add(reply.id);
  addRow(reply, { fresh: true });
  if (firstEver) caption('FIRST ANSWER', 'from your house', 2400);
  else if (before < 5 && BAND.n >= 5) caption('LEARNED', `{home} usually answers in ${band(BAND.p25)}–${band(BAND.p75)} s`, 2400);
  if (BAND.n >= 5 && reply.ms > BAND.p90) checkCold(reply);
  S.lastReply = reply;
  inbound(f, reply);
}
function landQuiet(f, reply){                                       // after LEAVE IT: it lands in the log, no show
  trip(f, 'left, landed', reply);
  storeReply(reply); SKY.landed(reply, Math.min(reply.ms, scaleMs()) / scaleMs()); learn();
  S.away.add(reply.id); if (reply.session_id === S.sid) addRow(reply, { fresh: true }); S.lastReply = reply;
  f.end('left, landed');
  if (lens.dataset.state === 'rest') stateWords();
}
async function inbound(f, reply){
  let sp = null;
  try { sp = await fetchPart(reply.id, 0, f.signal); } catch {}
  if (!live(f)) return;
  if (!sp){ trip(f, 'no voice', reply); releaseWake(f); fault(null, 'NO VOICE'); S.fault.reply = reply; return; }
  queueParts(f, reply, sp);
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: callsign(), artist: 'bik-breaker',
    artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] }); } catch {}   // never the reply text
  if (document.hidden){ trip(f, 'away', reply); f.deferred = { reply, at: Date.now() }; notifyAway(reply); return; }
  doubleClick();
  try { fillerAudio.pause(); } catch {}                            // the real answer wins, the moment its voice starts
  f.after(110, () => voice.play().then(() => { f.soundAt = Date.now(); trip(f, 'ok', reply); if (!live(f)) return; setState('speaking'); drawDeckline(f); })
    .catch(() => { trip(f, 'tap to hear', reply); if (!live(f)) return; releaseWake(f); fault(null, 'TAP TO HEAR'); S.fault.reply = reply; }));
}
const fillerAudio = new Audio();
async function filler(f){                                          // the laptop is slow today: say so, the radio way
  if (!live(f) || f.landed || document.hidden || lens.dataset.state !== 'wait') return;
  const who = store.get('voice') || '';
  try {
    if (!S.fillers?.[who]){
      const r = await fetch(`${API}/api/filler${who ? '?voice=' + encodeURIComponent(who) : ''}`, { headers: hdr(), signal: AbortSignal.timeout(8000) });
      if (!r.ok) return;
      (S.fillers ||= {})[who] = URL.createObjectURL(await r.blob());
    }
    if (!live(f) || f.landed || document.hidden || lens.dataset.state !== 'wait') return;
    fillerAudio.src = S.fillers[who]; fillerAudio.play().then(() => { f.fillerPlayed = true; }, () => {});
  } catch {}
}
function notifyAway(reply){
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const w = S.waited.get(reply.id);
  navigator.serviceWorker?.ready.then(r => r.showNotification(`${callsign()} answered`, {
    body: `${w ? Math.round(w / 1000) + ' s · ' : ''}tap to hear`, badge: 'badge-96.png', icon: 'icon-192.png', tag: 'bb-reply' })).catch(() => {});
}
function queueParts(f, reply, first, at = 0){                      // one part is in hand; ask for the next while it plays
  f.reply = reply; f.part = at; f.total = first.total || 1; f.env = first.env; f.paused = false;
  f.next = at + 1 < f.total ? fetchPart(reply.id, at + 1, f.signal).catch(() => null) : null;
  voice.src = first.url; S.voiceFlight = f;
}
on(voice, 'ended', async () => {
  const f = S.voiceFlight;
  if (live(f) && f.next && f.part + 1 < f.total){                   // more of the answer: the next part, then ask for the one after
    const sp = await f.next;
    if (!live(f) || S.voiceFlight !== f) return;
    if (sp){
      f.part++; f.env = sp.env; voice.src = sp.url;
      f.next = f.part + 1 < f.total ? fetchPart(f.reply.id, f.part + 1, f.signal).catch(() => null) : null;
      if (f.paused) return;                                         // he paused: the next part waits for his tap
      return voice.play().catch(() => cutShort(f, f.part));
    }
    return cutShort(f, f.part + 1);                                 // the next part never came
  }
  finishVoice(f);
});
function cutShort(f, from){                                         // the answer stopped partway: offer the rest, don't pretend it ended
  S.voiceFlight = null; cancelAnimationFrame(f.raf); f.raf = 0; f.canvas?.remove(); f.canvas = null;
  releaseWake(f); fault(null, 'TAP TO HEAR'); S.fault.reply = f.reply; S.fault.from = from;
}
function finishVoice(f){
  S.voiceFlight = null;
  if (!live(f)) return;                                             // only the call that started this voice settles the glass
  cancelAnimationFrame(f.raf); f.raf = 0; f.canvas?.remove(); f.canvas = null;
  setFlood('settle'); setState('rest');
  f.after(700, () => { if (lens.dataset.flood === 'settle') setFlood('none'); });   // blue has drained up: clear the glass
  f.after(10000, () => { f.end('done'); if (F === f) F = null; });   // the wake lock goes with it
  if (!S.booted) APP.after(800, () => { if (!S.booted && lens.dataset.state === 'rest') loadSky(); });   // first contact came mid-call
  if (f.kind === 'call') APP.after(750, () => yourTurn(f));         // once the blue has drained up
}
// After home answers, the mic opens again by itself so he can talk back without
// touching the phone (his ask, 12-05). Only after a call's answer, never a replay,
// never while he types, and never behind another app (Android gives no mic there).
// Silence closes it after LOCK_IDLE; the fuse sends what he says, as a tap-lock does.
function yourTurn(prev){
  if (!followUp() || S.typed || document.hidden || F !== prev || lens.dataset.state !== 'rest') return;
  prev.end('your turn'); const f = F = newFlight('call'); f.auto = true; f.downAt = 0;
  setState('opening'); led('opening'); ac();
  lockMic(f);
  openMic(f);
}
function hushVoice(){                                              // stop home mid-sentence and go back to rest
  stopVoice();
  if (['speaking', 'inbound'].includes(lens.dataset.state)){ F?.end('hush'); F = null; setFlood('none'); setState('rest'); }
}
function togglePause(){
  const f = S.voiceFlight;
  if (voice.paused){ if (f) f.paused = false; voice.play().catch(() => {}); caption('{HOME}'); }
  else { if (f) f.paused = true; voice.pause(); caption('{HOME}', 'paused · tap to go on'); }
}
function stopVoice(){ try { voice.pause(); } catch {} voice.removeAttribute('src'); voice.load(); }
async function hear(reply, from = 0){                              // tap a reply: hear it again (or the rest, from a part)
  if (!reply || !['rest', 'fault'].includes(lens.dataset.state)) return;
  clearFault(); stopVoice(); F?.end('hear'); F = newFlight('hear');
  const f = F; ac();
  const row = log.querySelector(`[data-id="${reply.id}"]`); row?.toggleAttribute('data-hearing', true);
  f.after(60000, () => row?.removeAttribute('data-hearing'));
  let sp; try { sp = await fetchPart(reply.id, from, f.signal); } catch {}
  if (!live(f)) return;
  if (!sp){ row?.removeAttribute('data-hearing'); fault(null, 'NO VOICE'); S.fault.reply = reply; S.fault.from = from; return; }
  queueParts(f, reply, sp, from); setFlood('sky');
  voice.play().then(() => { if (!live(f)) return; setState('speaking'); drawDeckline(f); })
    .catch(() => { fault(null, 'TAP TO HEAR'); S.fault.reply = reply; });
  voice.addEventListener('ended', () => row?.removeAttribute('data-hearing'), { once: true });
}

// Speech: fetched with the key, played from a blob URL, its loudness read from the WAV itself.
const SPEECH = new Map();
async function fetchPart(id, n, signal){                          // one sentence group of one answer, in his chosen voice
  const who = store.get('voice') || '', key = `${id}|${who}|p${n}`;
  if (SPEECH.has(key)){ const v = SPEECH.get(key); SPEECH.delete(key); SPEECH.set(key, v); return v; }
  const r = await fetch(`${API}/api/messages/${id}/speech?part=${n}${who ? '&voice=' + encodeURIComponent(who) : ''}`,
    { headers: hdr(), signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
  if (!r.ok) throw new Error(`speech ${r.status}`);
  const buf = await r.arrayBuffer();
  const v = { url: URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })), env: wavEnvelope(buf), total: Number(r.headers.get('X-Parts')) || 1 };
  SPEECH.set(key, v);
  while (SPEECH.size > 24){ const [k, old] = SPEECH.entries().next().value; if (voice.src !== old.url) URL.revokeObjectURL(old.url); SPEECH.delete(k); }
  return v;
}
function wavEnvelope(buf, frameMs = 20){
  const dv = new DataView(buf); let p = 12, rate = 24000, ch = 1, bits = 16, off = 0, len = 0;
  while (p + 8 <= dv.byteLength){
    const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3)), sz = dv.getUint32(p + 4, true);
    if (id === 'fmt '){ ch = dv.getUint16(p + 10, true); rate = dv.getUint32(p + 12, true); bits = dv.getUint16(p + 22, true); }
    if (id === 'data'){ off = p + 8; len = Math.min(sz, dv.byteLength - off); break; }
    p += 8 + sz + (sz & 1);
  }
  if (bits !== 16 || !off) return null;                            // the voice still plays; no line
  const n = Math.floor(len / 2 / ch), hop = Math.max(1, Math.round(rate * frameMs / 1000)), env = new Float32Array(Math.ceil(n / hop)); let pk = 1e-4;
  for (let f = 0; f < env.length; f++){ let s = 0, c = 0;
    for (let i = f * hop; i < Math.min(n, (f + 1) * hop); i++, c++){ const v = dv.getInt16(off + i * 2 * ch, true) / 32768; s += v * v; }
    env[f] = Math.sqrt(s / Math.max(1, c)); if (env[f] > pk) pk = env[f]; }
  for (let f = 0; f < env.length; f++) env[f] /= pk;
  return { env, frameMs };
}
function drawDeckline(f){                                          // the voice rides the deck line at its real loudness
  if (!f.env || reduced()) return;
  const c = el('canvas', 'bb-deckline'), dpr = Math.min(2, devicePixelRatio || 1), r = glass.getBoundingClientRect();
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); glass.append(c); f.canvas = c;
  const ctx = c.getContext('2d'), w = c.width, h = c.height, y0 = h * .62, N = 40;
  let last = 0;
  const draw = now => {
    if (f.signal.aborted || !f.canvas) return;
    f.raf = requestAnimationFrame(draw);
    if (now - last < 33) return; last = now;
    if (!f.env) return;
    const { env, frameMs } = f.env, i0 = Math.floor(voice.currentTime * 1000 / frameMs);
    ctx.clearRect(0, 0, w, h); ctx.beginPath(); ctx.moveTo(0, y0);
    for (let k = 0; k <= N; k++){ const d = Math.abs(k - N / 2) / (N / 2), j = Math.min(env.length - 1, i0 + Math.round(d * 12));
      ctx.lineTo(k / N * w, y0 - (env[j] || 0) * (1 - d * d) * h * .2); }
    ctx.lineTo(w, y0); ctx.strokeStyle = 'rgb(170 215 236/.9)'; ctx.lineWidth = 2 * dpr; ctx.shadowColor = '#98CADB'; ctx.shadowBlur = 10 * dpr; ctx.stroke();
  };
  f.raf = requestAnimationFrame(draw);
}

// ── Two sounds for the life of the app ────────────────────────
let AC = null, NOISE = null;
function ac(){
  try { if (!AC || AC.state === 'closed') AC = new AudioContext({ latencyHint: 'interactive' }); if (AC.state === 'suspended') AC.resume(); }
  catch { return null; }
  APP.clear(S.acT); return AC;
}
function quietAC(){ APP.clear(S.acT); S.acT = APP.after(1500, () => { if (AC && !F?.stream) AC.suspend().catch(() => {}); }); }
function doubleClick(){                                            // home keys up twice, only once the voice is in hand
  const c = ac(); if (!c) return; const t = c.currentTime + .01;
  if (!NOISE){ NOISE = c.createBuffer(1, c.sampleRate * .05, c.sampleRate); const d = NOISE.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  for (const at of [0, .09]){ const s = c.createBufferSource(), hp = c.createBiquadFilter(), g = c.createGain();
    s.buffer = NOISE; hp.type = 'highpass'; hp.frequency.value = 2500;
    g.gain.setValueAtTime(.18, t + at); g.gain.exponentialRampToValueAtTime(.0001, t + at + .012);
    s.connect(hp).connect(g).connect(c.destination); s.start(t + at); s.stop(t + at + .02); }
  quietAC();
}
function unable(){
  const c = ac(); if (!c) return; const t = c.currentTime, o = c.createOscillator(), g = c.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(330, t); o.frequency.exponentialRampToValueAtTime(196, t + .22);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.08, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .26);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + .28);
  quietAC();
}

// ── The visor learns his laptop ───────────────────────────────
const BAND = { n: 0 };
const allMessages = () => [...S.bySid.values()].flat().sort((a, b) => a.id - b.id);
const allAnswers = () => allMessages().filter(m => m.role === 'assistant' && m.ms != null);
const pct = (xs, p) => { if (!xs.length) return null; const i = (xs.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return xs[lo] + (xs[hi] - xs[lo]) * (i - lo); };
function learn(){
  const all = allMessages(), warm = [], cold = [];
  S.cold.clear();
  for (let i = 0; i < all.length; i++){
    const m = all[i]; if (m.role !== 'assistant' || m.ms == null) continue;
    const q = all[i - 1], prev = all[i - 2];                        // cold = the model sat idle past keep_alive before the question
    const gap = q && prev ? when(q.created_at) - when(prev.created_at) : Infinity;
    if (gap > COLD_GAP){ cold.push(m.ms); S.cold.add(m.id); } else warm.push(m.ms);
  }
  warm.sort((a, b) => a - b); cold.sort((a, b) => a - b);
  Object.assign(BAND, { n: warm.length, p10: pct(warm, .1), p25: pct(warm, .25), p50: pct(warm, .5), p75: pct(warm, .75), p90: pct(warm, .9),
    coldN: cold.length, coldMed: pct(cold, .5), total: all.filter(m => m.role === 'assistant').length });
  SKY.rescale(); paintScale(); paintLaptop();
}
const scaleMs = () => (BAND.n >= 5 && BAND.p90 > 24000 ? 60000 : 30000);
async function checkCold(reply){
  try { const rec = await api(`/api/messages/${reply.id}`); if ((rec.stats?.load_duration || 0) > 2e9){ S.coldStart.add(reply.id); renderMeta(reply.id); } } catch {}
}

// ── The sky: every answer stays as a mark, newest on the outer ring ──
const SKY = {
  marks: new Map(),                                                // reply id → element
  cap: () => (isInner() ? 48 : 24),
  render(fadeIn){
    const answers = allAnswers().slice(-SKY.cap()).reverse();       // newest first
    const keep = new Set(answers.map(a => a.id));
    for (const [id, m] of SKY.marks) if (!keep.has(id)){ m.remove(); SKY.marks.delete(id); }
    const sc = scaleMs();
    answers.forEach((a, age) => {
      let m = SKY.marks.get(a.id);
      if (!m){ m = el('i', 'bb-mark'); m.dataset.sid = a.session_id; SKY.marks.set(a.id, m);
        if (fadeIn && !reduced()) m.animate([{ opacity: 0, offset: 0 }], { duration: 300, delay: Math.min(600, (answers.length - age) * 12), fill: 'backwards' }); }
      m.style.setProperty('--t', Math.min(a.ms, sc) / sc); m.style.setProperty('--age', age); m.dataset.age = age;
      marksEl.prepend(m);
    });
  },
  landed(reply, t){ SKY.render(); const m = SKY.marks.get(reply.id); m.style.setProperty('--t', t); return m; },
  rescale(){ const sc = scaleMs(); for (const a of allAnswers()){ const m = SKY.marks.get(a.id); m?.style.setProperty('--t', Math.min(a.ms, sc) / sc); } },
  async remove(sid){                                               // only after the laptop says {deleted}: oldest first, one by one
    const gone = [...SKY.marks.entries()].filter(([, m]) => m.dataset.sid == sid).sort((a, b) => a[0] - b[0]);
    for (const [id, m] of gone){ m.classList.add('gone'); SKY.marks.delete(id); if (!reduced()) await sleep(40); APP.after(400, () => m.remove()); }
  },
};
const isInner = () => getComputedStyle(box).getPropertyValue('--bb-aspect').trim() === '2.4';
function geom(){
  const cs = getComputedStyle(box), aspect = parseFloat(cs.getPropertyValue('--bb-aspect')) || 1.55;
  const H = 1000 / aspect, Rk = parseFloat(cs.getPropertyValue('--bb-Rk')) || .72;
  return { aspect, H, px: 500, py: .94 * H, R: Rk * H, span: parseFloat(cs.getPropertyValue('--bb-span')) || 63.6 };
}
const arcD = (t0, t1, k, G) => { const a = th => (G.span * (2 * th - 1)) * Math.PI / 180, r = G.R * k,
  p = th => [G.px + r * Math.sin(a(th)), G.py - r * Math.cos(a(th))], [x1, y1] = p(t0), [x2, y2] = p(t1);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`; };
function paintScale(f = F){
  const G = geom(), sc = f?.scale || scaleMs();
  scaleSvg.setAttribute('viewBox', `0 0 1000 ${G.H.toFixed(1)}`);
  const defs = svgEl('defs');
  const rimGrad = svgEl('linearGradient', { id: 'bb-rim-grad', gradientUnits: 'userSpaceOnUse', x1: 60, y1: 0, x2: 940, y2: 0 });
  [['0', '#F2C86B'], ['.5', '#F4DEA9'], ['1', '#98CADB']].forEach(([o, c]) => rimGrad.append(svgEl('stop', { offset: o, 'stop-color': c })));
  const slGrad = svgEl('linearGradient', { id: 'bb-sliver-grad', gradientUnits: 'userSpaceOnUse', x1: 60, y1: 0, x2: 940, y2: 0 });
  [['0', '#F2C86B'], ['1', '#98CADB']].forEach(([o, c]) => slGrad.append(svgEl('stop', { offset: o, 'stop-color': c })));
  defs.append(rimGrad, slGrad);
  const parts = [defs, svgEl('path', { class: 'bb-rimarc', d: arcD(0, 1, 1, G), stroke: 'url(#bb-rim-grad)' })];
  let ticks = '';
  for (let s = 0; s <= sc / 1000; s += sc > 30000 ? 2 : 1){
    const th = (G.span * (2 * (s * 1000 / sc) - 1)) * Math.PI / 180, long = s % (sc > 30000 ? 10 : 5) === 0;
    const r1 = G.R * (long ? .93 : .965), r2 = G.R * .995;
    ticks += `M${(G.px + r1 * Math.sin(th)).toFixed(1)} ${(G.py - r1 * Math.cos(th)).toFixed(1)}L${(G.px + r2 * Math.sin(th)).toFixed(1)} ${(G.py - r2 * Math.cos(th)).toFixed(1)}`;
  }
  parts.push(svgEl('path', { class: 'bb-ticks', d: ticks }));
  if (BAND.n >= 5){
    const t = ms => Math.min(ms, sc) / sc;
    parts.push(svgEl('path', { class: 'bb-band-wide', d: arcD(t(BAND.p10), t(BAND.p90), 1.03, G) }));
    parts.push(svgEl('path', { class: 'bb-band', d: arcD(t(BAND.p25), t(BAND.p75), 1.03, G) }));
  }
  parts.push(svgEl('path', { class: 'bb-sliver', id: 'bb-sliver', d: '' }));
  scaleSvg.replaceChildren(...parts);
  const top = sc / 1000;
  nums.forEach((n, i) => { n.textContent = Math.round(top * i / 3); });
}
function paintSliver(t, tw){
  const s = scaleSvg.querySelector('#bb-sliver'); if (!s) return;
  const [a, b] = t <= tw ? [t, tw] : [tw, t];
  s.setAttribute('d', b - a < .004 ? '' : arcD(a, b, 1.075, geom()));
}
function paintLaptop(){
  const card = $('#bb-laptop');
  if (BAND.n < 5){ card.replaceChildren(); return; }
  const fig = (b, s) => { const d = el('div'); d.append(el('b', '', b), el('br'), el('span', '', s)); return d; };
  const parts = [el('h4', '', 'YOUR LAPTOP'), fig(`${band(BAND.p25)}–${band(BAND.p75)} S`, 'USUAL'), fig(String(BAND.total), 'ANSWERS')];
  if (BAND.coldN >= 3) parts.push(fig(`+${band(BAND.coldMed - BAND.p50)} S`, 'COLD'));
  card.replaceChildren(...parts);
}

// ── The log: newest at the thumb, everything through textContent ──
function storeReply(reply){
  const list = S.bySid.get(reply.session_id) || []; if (!list.some(m => m.id === reply.id)) list.push(reply);
  S.bySid.set(reply.session_id, list);
}
function settleUser(u){
  const list = S.bySid.get(u.session_id) || []; if (!list.some(m => m.id === u.id)) list.push(u);
  S.bySid.set(u.session_id, list);
  const pend = log.querySelector('.bb-q[data-pending]'); if (pend){ pend.dataset.id = u.id; pend.removeAttribute('data-pending'); }
}
function metaText(m){
  const parts = [`${callsign()} · ${m.model === 'guide' ? 'INTERVIEW' : m.ms != null ? Math.round(m.ms / 1000) + ' S' : '—'}`];
  if (S.coldStart.has(m.id)) parts.push('COLD START');
  if (S.away.has(m.id)) parts.push('ANSWERED WHILE YOU WERE AWAY');
  return parts.join(' · ');
}
function rowFor(m){
  if (m.role === 'user'){
    const li = el('li', 'bb-row bb-q', m.content);
    if (m.id) li.dataset.id = m.id; else li.dataset.pending = '';
    return li;
  }
  const li = el('li', 'bb-row bb-a'); li.dataset.id = m.id;
  const meta = el('div', 'bb-meta'); meta.append(el('span', '', metaText(m)));
  li.append(el('p', '', m.content), meta);
  return li;
}
function renderMeta(id){ const li = log.querySelector(`.bb-a[data-id="${id}"] .bb-meta span`); const m = allMessages().find(x => x.id === id); if (li && m) li.textContent = metaText(m); }
function addRow(m, { fresh } = {}){
  if (m.id && log.querySelector(`.bb-row[data-id="${m.id}"]`)) return;
  log.querySelector('.bb-empty')?.remove();
  log.prepend(rowFor(m));
  latestChip();
  if (fresh) log.scrollTop = 0;
}
function latestChip(){
  log.querySelectorAll('.bb-boxchip').forEach(b => b.remove());
  const newest = log.querySelector('.bb-a'); if (!newest) return;
  const chip = el('button', 'bb-chip bb-boxchip', 'BLACK BOX ▸'); chip.type = 'button'; chip.dataset.box = newest.dataset.id;
  newest.querySelector('.bb-meta').append(chip);
  const m = allMessages().find(x => x.id === +newest.dataset.id);
  for (const [v, word] of [[1, 'GOOD COPY'], [-1, 'BAD COPY']]){    // his ratings: training data for his own model, later
    const b = el('button', 'bb-chip bb-boxchip' + (m?.rating === v ? ' bb-rated' : ''), m?.rating === v ? word + ' ✓' : word);
    b.type = 'button'; b.dataset.rate = v; b.dataset.id = newest.dataset.id;
    newest.querySelector('.bb-meta').append(b);
  }
}
async function rate(id, value, toggle = true){                     // returns what the laptop now holds: 1, -1, 0, or null if it failed
  const m = allMessages().find(x => x.id === id); if (!m) return null;
  const next = toggle && m.rating === value ? 0 : value;           // a second tap on a chip takes it back
  try { await api(`/api/messages/${id}/rating`, { method: 'PUT', body: JSON.stringify({ rating: next }) }); } catch { return null; }
  m.rating = next || null; latestChip();
  return next;
}
// Saying "good copy" or "bad copy" right after an answer rates it instead of asking.
function rateByVoice(f, text){
  const said = text.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const value = /^(that s a |thats a )?good copy$/.test(said) ? 1 : /^(that s a |thats a )?bad copy$/.test(said) ? -1 : 0;
  const last = value && (S.bySid.get(S.sid) || []).filter(m => m.role === 'assistant').at(-1);
  if (!last) return false;
  f.end('rated'); if (F === f) F = null; setFlood('none'); setState('rest');
  rate(last.id, value, false).then(saved => caption(saved === 1 ? 'GOOD COPY' : saved === -1 ? 'BAD COPY' : 'NOT SAVED',
    saved ? 'noted · it helps train your own model' : "the laptop didn't take it", 2400));
  return true;
}
function markUnanswered(target){                                   // a row, or the newest question with this text
  const q = target instanceof Element ? target : [...log.querySelectorAll('.bb-q')].find(r => r.firstChild?.textContent === target);
  if (!q || q.classList.contains('unanswered')) return;
  q.classList.add('unanswered');
  const meta = el('div', 'bb-meta'); meta.append(el('span', '', 'UNANSWERED'));
  const again = el('button', 'bb-chip bb-again', 'SAY AGAIN'); again.type = 'button'; again.dataset.again = '';
  q.append(meta, again);
}
function renderLog(){
  const msgs = S.sid ? (S.bySid.get(S.sid) || []) : [];
  const replied = new Set(msgs.filter(m => m.role === 'assistant' && m.reply_to).map(m => m.reply_to));
  const isAnswered = (m, i) => replied.has(m.id) || (msgs[i + 1]?.role === 'assistant' && msgs[i + 1].reply_to == null);
  const lost = new Set(); let later = false;                          // unanswered = it failed, or the laptop answered a later one
  for (let i = msgs.length - 1; i >= 0; i--){ const m = msgs[i]; if (m.role !== 'user') continue;
    if (isAnswered(m, i)) later = true; else if (m.error || later) lost.add(m.id); }
  const rows = msgs.map(rowFor);
  log.replaceChildren(...rows.slice().reverse());
  rows.forEach((r, i) => { if (lost.has(msgs[i].id)) markUnanswered(r); });
  if (!msgs.length) log.append(el('p', 'bb-empty', S.sid ? '' : words('A new sortie. Hold the visor and talk to {home}.')));
  latestChip();
  const s = S.sessions.find(x => x.id === S.sid);
  titleText.textContent = s ? s.title : 'New sortie';
}
on(log, 'click', e => {
  const again = e.target.closest('[data-again]'); if (again){ e.stopPropagation(); return sayAgain(again.closest('.bb-q').firstChild.textContent); }   // sayAgain keeps one call at a time
  const chip = e.target.closest('[data-box]'); if (chip) return openBox(+chip.dataset.box);
  const r = e.target.closest('[data-rate]'); if (r) return rate(+r.dataset.id, +r.dataset.rate);
  const row = e.target.closest('.bb-a'); if (!row || S.heldRow) return;
  if (getSelection()?.toString()) return;
  const m = allMessages().find(x => x.id === +row.dataset.id); if (m) hear(m);
});
on(log, 'pointerdown', e => { const row = e.target.closest('.bb-a'); if (!row || e.target.closest('button')) return;
  S.heldRow = null; APP.clear(S.rowT);
  S.rowT = APP.after(BOX_HOLD, () => { S.heldRow = row; buzz([8]); openBox(+row.dataset.id); }); });
for (const ev of ['pointerup', 'pointercancel', 'pointermove']) on(log, ev, e => { if (ev === 'pointermove' && Math.abs(e.movementY) < 4) return; APP.clear(S.rowT); if (ev !== 'pointermove') APP.after(50, () => { S.heldRow = null; }); });
on(log, 'scroll', () => { latestBtn.hidden = log.scrollTop > -40; });
on(latestBtn, 'click', () => { log.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); });

// ── LEAVE IT: stop watching; the answer lands quietly in the log ──
on(leaveIt, 'click', () => {
  if (!F || lens.dataset.state !== 'wait') return;
  const f = F; f.left = true; f.hb?.abort(); f.arm?.cancel(); f.scrimA?.cancel(); f.lock?.release().catch(() => {}); f.lock = null; f.wantsLock = false;
  leaveIt.hidden = true; S.leftFlight = f; F = null;
  lens.removeAttribute('data-near'); lens.removeAttribute('data-late'); pings.replaceChildren();
  setFlood('none'); setState('rest');
});

// ── Typed path: the same send, the same return ────────────────
function setTyped(onOff){
  S.typed = onOff; typedBox.hidden = !onOff; store.set('typed', onOff ? '1' : '');
  if (onOff){ glassAction('SEND'); textBox.focus(); } else if (S.action === 'SEND'){ glassAction(''); }
  if (lens.dataset.state === 'rest') stateWords();
}
function sendTyped(){
  if (!['rest', 'fault', 'speaking'].includes(lens.dataset.state)) return;   // one call at a time
  const text = textBox.value.trim(); if (!text){ textBox.focus(); return; }
  if (!API || !TOKEN) return fault(null, 'NOT PAIRED', 'new');
  hushVoice(); textBox.value = ''; S.fault = null; F?.end('typed'); F = newFlight('call'); ac();
  if (!navigator.onLine){ S.held = text; return fault(F, 'NO SIGNAL', 'held'); }
  send(F, text, null);
}
on(textBox, 'keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); sendTyped(); } });
on(window, 'online', () => {
  if (S.held && S.fault?.why === 'held'){ const t = S.held; S.held = null; clearFault(); F?.end('online'); F = newFlight('call'); return send(F, t, null); }
  if (!F && ['NO CONTACT', 'NO SIGNAL'].includes(S.fault?.word)){ S.retryN = 0; checkIn(); }
});
on(moreBtn, 'click', () => { if (S.fault?.spec.more){ sub(S.fault.spec.more); moreBtn.hidden = true; } });

// ── DRIVE LOG: where each call's seconds went, kept on the laptop for the road test ──
// Timings only: never his words, never where he is. A trip made with no signal waits
// on the phone (the newest 50) and goes up with the next one; dev/drive_report.py reads them.
const TRIPQ = 'trips';
function trip(f, outcome, reply){
  if (!f?.endAt || f.tripped?.has(outcome)) return;
  if (outcome === 'ok' && f.tripped?.has('away')) return;            // heard after he came back: the 'away' trip already says it
  (f.tripped ||= new Set()).add(outcome);
  const d = (a, b) => (a && b ? Math.round(b - a) : null), c = navigator.connection || {};
  const rec = { at: Date.now(), flight: f.endAt, outcome, build: BUILD, message_id: reply?.id ?? null, auto: !!f.auto, typed: !f.startedAt,
    screen: isInner() ? 'inner' : 'cover', open_ms: f.auto || !f.downAt ? null : d(f.downAt, f.startedAt),
    talk_ms: d(f.startedAt, f.endAt), hear_ms: d(f.endAt, f.heardAt), pieces: f.heard?.pieces ?? null, hear_server_ms: f.heard?.ms ?? null,
    say_ms: d(f.sentAt, f.repliedAt), model_ms: reply?.ms ?? null, voice_ms: d(f.repliedAt, f.soundAt),
    dead_air_ms: d(f.endAt, f.soundAt), filler: !!f.fillerPlayed,
    net: c.effectiveType || null, rtt: c.rtt ?? null, downlink: c.downlink ?? null, online: navigator.onLine };
  let q = []; try { q = JSON.parse(store.get(TRIPQ) || '[]'); } catch {}
  store.set(TRIPQ, JSON.stringify([...q, rec].slice(-50)));
  flushTrips();
}
async function flushTrips(){
  if (S.flushing || !API || !TOKEN) return;
  let q = []; try { q = JSON.parse(store.get(TRIPQ) || '[]'); } catch {}
  if (!q.length) return;
  S.flushing = true;
  try {
    const r = await fetch(`${API}/api/trips`, { method: 'POST', headers: hdr({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ trips: q }), keepalive: true, signal: AbortSignal.timeout(10000) });
    if (r.ok){ let now = []; try { now = JSON.parse(store.get(TRIPQ) || '[]'); } catch {}
      store.set(TRIPQ, JSON.stringify(now.filter(t => !q.some(x => x.at === t.at && x.outcome === t.outcome)))); }
  } catch {} finally { S.flushing = false; }
}
on(window, 'online', flushTrips);

// ── SORTIES ───────────────────────────────────────────────────
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
function ago(ts){
  const s = (when(ts) - Date.now()) / 1000, a = Math.abs(s);
  if (a < 60) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}
const io = new IntersectionObserver(entries => entries.forEach(en => { if (en.isIntersecting){ io.unobserve(en.target); fillCard(en.target); } }));
APP.observers.push(io);
function renderSorties(){
  for (const list of document.querySelectorAll('[data-cards]')){
    list.replaceChildren(...S.sessions.map(s => {
      const li = el('li', 'bb-card'); li.dataset.sid = s.id; if (s.id === S.sid) li.dataset.current = '';
      const main = el('button', 'bb-cardmain'); main.type = 'button';
      main.append(el('b', '', s.title), el('span', '', ago(s.updated_at)));
      li.append(main);
      if (s.id === S.sid){ const pen = el('button', 'bb-chip bb-pencil', '✎'); pen.type = 'button'; pen.dataset.rename = ''; pen.setAttribute('aria-label', 'Rename'); li.append(pen); }
      li.append(el('i', 'bb-scrubbar'));
      io.observe(li);
      return li;
    }));
  }
}
const filling = new Set();
async function fillCard(li){
  const sid = +li.dataset.sid;
  if (!S.bySid.has(sid) && !filling.has(sid) && filling.size < 8){
    filling.add(sid);
    try { S.bySid.set(sid, await api(`/api/sessions/${sid}/messages`)); } catch {} finally { filling.delete(sid); }
  }
  const msgs = S.bySid.get(sid); if (!msgs) return;
  const answers = msgs.filter(m => m.role === 'assistant' && m.ms != null), s = S.sessions.find(x => x.id === sid);
  for (const card of document.querySelectorAll(`.bb-card[data-sid="${sid}"]`)){
    const span = card.querySelector('.bb-cardmain span');
    if (span && s) span.textContent = `${answers.length} answer${answers.length === 1 ? '' : 's'} · ${ago(s.updated_at)}`;
    card.querySelector('svg')?.remove();
    const G = { px: 32, py: 30, R: 26, span: 63.6 }, sc = scaleMs(), mini = svgEl('svg', { viewBox: '0 0 64 32', 'aria-hidden': 'true' });
    mini.append(svgEl('path', { d: arcD(0, 1, 1, G) }));
    for (const a of answers.slice(-12)){ const th = (G.span * (2 * Math.min(a.ms, sc) / sc - 1)) * Math.PI / 180;
      mini.append(svgEl('circle', { cx: (G.px + G.R * Math.sin(th)).toFixed(1), cy: (G.py - G.R * Math.cos(th)).toFixed(1), r: 1.8 })); }
    card.querySelector('.bb-cardmain').append(mini);
  }
}
function openSorties(){ if (isInner()) return; renderSorties(); loadGuides(); sortiesSheet.showModal(); }
async function pickSortie(sid){
  if (['wait', 'copying', 'inbound', 'hot', 'locked', 'opening'].includes(lens.dataset.state)) return;
  S.sid = sid; hushVoice();
  if (sid && !S.bySid.has(sid)){ try { S.bySid.set(sid, await api(`/api/sessions/${sid}/messages`)); } catch {} }
  renderLog(); renderSorties(); learn(); SKY.render();
  if (sortiesSheet.open) sortiesSheet.close();
  if (lens.dataset.state === 'rest') stateWords();
}
function newSortie(){ pickSortie(null); }

// ── INTERVIEWS: {HOME} leads, one question at a time, and he talks ──
// The laptop keeps the list and what's been asked; a second sortie on a guide picks
// up where the last one stopped. What he says is learned like any talk: nothing is
// kept without his KEEP.
async function loadGuides(){
  try { S.guides = await api('/api/guides'); } catch {}             // an older laptop has none: the drawer stays hidden
  renderGuides();
}
function renderGuides(){
  for (const box of document.querySelectorAll('[data-guides]')){
    box.hidden = !S.guides?.length;
    box.querySelector('summary span').textContent = words('{HOME} asks · you talk');
    box.querySelector('ol').replaceChildren(...(S.guides || []).map(g => {
      const b = el('button', 'bb-guide'); b.type = 'button'; b.dataset.guide = g.id;
      b.append(el('b', '', g.title), el('span', '', g.left ? `${g.left} of ${g.questions} questions to go` : 'every question asked · keep talking'));
      const li = el('li'); li.append(b); return li;
    }));
  }
}
async function startInterview(id){
  if (S.starting || lens.dataset.state !== 'rest') return;
  S.starting = true; buzz([8]);
  try {
    const s = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ guide: id }) });
    S.bySid.set(s.id, []); S.sessions.unshift({ ...s, count: 0 });
    await pickSortie(s.id);
    const who = store.get('voice') || '';
    const r = await api(`/api/sessions/${s.id}/open`, { method: 'POST', body: JSON.stringify(who ? { voice: who } : {}) });
    storeReply(r.reply);
    if (S.sid !== s.id) return;                                     // he went to another sortie meanwhile
    renderLog(); homeAsks(r.reply);
  } catch { caption('NO INTERVIEW', "The laptop didn't start it. Is it up?", 2400, 'caution'); }
  finally { S.starting = false; loadGuides(); }
}
async function homeAsks(reply){                                    // its first question, spoken; then the mic opens, as after any answer
  if (lens.dataset.state !== 'rest') return;
  stopVoice(); F?.end('home asks'); const f = F = newFlight('call'); ac();
  let sp; try { sp = await fetchPart(reply.id, 0, f.signal); } catch {}
  if (!live(f)) return;
  if (!sp){ fault(null, 'NO VOICE'); S.fault.reply = reply; return; }
  queueParts(f, reply, sp); setFlood('sky'); doubleClick();
  f.after(110, () => voice.play().then(() => { if (!live(f)) return; setState('speaking'); drawDeckline(f); })
    .catch(() => { if (!live(f)) return; fault(null, 'TAP TO HEAR'); S.fault.reply = reply; }));
}
document.querySelectorAll('[data-guides]').forEach(box => on(box, 'click', e => {
  const b = e.target.closest('[data-guide]'); if (b) startInterview(b.dataset.guide);
}));
for (const list of document.querySelectorAll('[data-cards]')) cardEvents(list);
function cardEvents(list){
  let hold = null;
  on(list, 'pointerdown', e => {
    const card = e.target.closest('.bb-card'), main = e.target.closest('.bb-cardmain'); if (!card || !main || e.target.closest('input')) return;
    const bar = card.querySelector('.bb-scrubbar'), started = Date.now(), x = e.clientX, y = e.clientY;
    const anim = reduced() ? null : bar.animate([{ scale: '0 1' }, { scale: '1 1' }], { duration: SCRUB_MS, easing: 'linear', fill: 'forwards' });
    hold = { card, x, y, anim, started, t: APP.after(SCRUB_MS, () => { if (hold?.card === card){ hold.done = true; scrub(card); } }) };
  });
  const cancel = () => { if (!hold) return; APP.clear(hold.t); hold.anim?.cancel(); const h = hold; hold = null; return h; };
  on(list, 'pointermove', e => { if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) cancel(); });
  on(list, 'pointercancel', cancel);
  on(list, 'pointerup', e => { const h = cancel(); if (!h || h.done) return;
    if (Date.now() - h.started < TAP_MS && !e.target.closest('[data-rename]')) pickSortie(+h.card.dataset.sid); });
  on(list, 'click', e => { const pen = e.target.closest('[data-rename]'); if (pen) renameSortie(pen.closest('.bb-card')); });
  on(list, 'contextmenu', e => e.preventDefault());
}
async function scrub(card){
  const sid = +card.dataset.sid; buzz([12]);
  let ok = false;
  try { const r = await api(`/api/sessions/${sid}`, { method: 'DELETE' }); ok = r.deleted === sid; } catch (e) { if (e.status === 404) ok = true; }
  if (!ok){ card.querySelector('.bb-scrubbar').animate([{ scale: '1 1' }, { scale: '0 1' }], { duration: 200, fill: 'forwards' }); caption('NOT ERASED', "The laptop didn't confirm. Nothing changed.", 2400, 'caution'); return; }
  await SKY.remove(sid);                                            // the visor forgets only once the laptop has
  for (const c of document.querySelectorAll(`.bb-card[data-sid="${sid}"]`)){ c.style.height = c.offsetHeight + 'px'; c.offsetHeight; c.classList.add('gone'); APP.after(340, () => c.remove()); }
  S.bySid.delete(sid); S.sessions = S.sessions.filter(s => s.id !== sid);
  if (S.sid === sid){ S.sid = null; renderLog(); }
  learn();
  caption('ERASED FROM THE LAPTOP', '', 2000);
}
function renameSortie(card){
  const sid = +card.dataset.sid, s = S.sessions.find(x => x.id === sid); if (!s) return;
  const b = card.querySelector('.bb-cardmain b'), input = el('input', 'bb-rename'); input.value = s.title; input.maxLength = 80;
  b.replaceWith(input); input.focus(); input.select();
  let finished = false;
  const done = async save => {
    if (finished) return; finished = true;
    const title = input.value.trim(); input.replaceWith(b);
    if (!save || !title || title === s.title) return;
    try { const r = await api(`/api/sessions/${sid}`, { method: 'PUT', body: JSON.stringify({ title }) }); s.title = r.title; renderSorties(); renderLog(); } catch {}
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  input.addEventListener('blur', () => done(true), { once: true });
}
document.querySelectorAll('[data-new]').forEach(b => on(b, 'click', newSortie));
document.querySelectorAll('[data-sorties]').forEach(b => on(b, 'click', openSorties));
on($('#bb-title'), 'click', openSorties);
document.querySelectorAll('[data-close]').forEach(b => on(b, 'click', () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(d => on(d, 'click', e => { if (e.target === d && !('closedBy' in d)) d.close(); }));

// ── BLACK BOX: where the seconds went, fetched only when opened ──
async function openBox(id){
  const body = $('#bb-box-body'); body.replaceChildren(el('p', 'bb-detail', 'Reading the record from the laptop…'));
  boxSheet.showModal();
  S.boxCtl?.abort(); S.boxCtl = new AbortController();
  let rec; try { rec = await api(`/api/messages/${id}`, { signal: S.boxCtl.signal }); } catch { body.replaceChildren(el('p', 'bb-detail', "Couldn't read the record. Is the laptop up?")); return; }
  const s = rec.stats || {}, sec = ns => ns / 1e9, dash = v => (v == null || Number.isNaN(v) ? '—' : v);
  const thinking = rec.thinking || '', content = rec.content || '', tot = thinking.length + content.length;
  const total = s.total_duration ? sec(s.total_duration) : (rec.ms ? rec.ms / 1000 : null);
  const out = [el('h3', '', `WHERE THE ${total ? Math.round(total) : '—'} SECONDS WENT`)];
  if (thinking && content){
    out.push(el('div', 'bb-figure', `≈ ${Math.max(1, Math.round(thinking.length / content.length))} : 1`),
      el('p', 'bb-detail', 'it thought about that many words for every 1 it said'));
  }
  const rt = rec.reply_tokens, thinkTok = rt && tot ? Math.round(rt * thinking.length / tot) : null, saidTok = rt != null && thinkTok != null ? rt - thinkTok : null;
  const deck = el('div', 'bb-deck'), w = v => `${Math.max(2, Math.round(100 * v / Math.max(1, rt || 1)))}%`;
  const said = el('div', 'bb-said'), thought = el('div', 'bb-thought'), saidBar = el('i'), thoughtBar = el('i');
  saidBar.style.width = w(saidTok || 0); thoughtBar.style.width = w(thinkTok || 0);
  said.append(saidBar, el('span', '', `SAID ≈ ${dash(saidTok)}`)); thought.append(thoughtBar, el('span', '', `THOUGHT ≈ ${dash(thinkTok)}`));
  deck.append(said, el('hr'), thought); out.push(deck);
  const figs = el('div', 'bb-figs');
  const tps = rt && s.eval_duration ? (rt / sec(s.eval_duration)).toFixed(1) : null;
  for (const [v, label] of [[dash(rt), 'WRITTEN'], [dash(tps), 'PER SEC'], [dash(rec.prompt_tokens), 'READ']]){
    const d = el('div'); d.append(el('b', '', v), el('span', '', label)); figs.append(d); }
  out.push(figs);
  if (s.total_duration){
    const strip = el('div', 'bb-strip'), parts = [];
    if ((s.load_duration || 0) > 1e9) parts.push(['cold', 'COLD START', s.load_duration]);
    parts.push(['read', 'READ', s.prompt_eval_duration], ['think', 'THINK + SAY', s.eval_duration],
      ['other', 'OTHER', s.total_duration - (s.load_duration || 0) - (s.prompt_eval_duration || 0) - (s.eval_duration || 0)]);
    for (const [cls, label, ns] of parts) if (ns > 0){ const i = el('i', cls, `${label} ${sec(ns).toFixed(1)}s`); i.style.flexGrow = sec(ns); strip.append(i); }
    out.push(strip);
  }
  const waited = S.waited.get(rec.id), home = rec.ms;
  const wl = el('div', 'bb-waited');
  wl.append(`${waited ? (waited / 1000).toFixed(1) + ' s' : '—'} · ${home != null ? (home / 1000).toFixed(1) + ' s' : '—'} · ${waited && home != null ? ((waited - home) / 1000).toFixed(1) + ' s' : '—'}`,
    el('br'), el('span', '', `YOU WAITED · AT ${callsign()} · ROAD`));
  out.push(wl);
  const tags = el('div', 'bb-tags');
  if (s.done_reason === 'length') tags.append(el('span', 'bb-tag caution', 'CUT OFF'));
  if ((s.load_duration || 0) > 2e9) tags.append(el('span', 'bb-tag caution', `COLD START · ${sec(s.load_duration).toFixed(1)} S LOADING`));
  if (s.history != null) tags.append(el('span', 'bb-tag', `HISTORY ${s.history}`));
  if (rec.model) tags.append(el('span', 'bb-tag', rec.model.toUpperCase()));
  out.push(tags);
  if (thinking){
    const d = el('details'), sm = el('summary', '', 'READ ITS THINKING'), pre = el('div', 'bb-mono', thinking);
    const replay = el('button', 'bb-chip', 'REPLAY'); replay.type = 'button';
    d.append(sm, replay, pre); out.push(d);
    on(replay, 'click', () => replayThinking(pre, thinking, content, s, S.boxCtl.signal));
  }
  if (rec.prompt){ const d = el('details'); d.append(el('summary', '', 'INSTRUCTIONS'), el('div', 'bb-mono', rec.prompt)); out.push(d); }
  body.replaceChildren(...out);
}
function replayThinking(pre, thinking, content, s, signal){
  if (reduced()){ pre.textContent = thinking + '\n\n' + content; return; }
  const per = s.eval_duration ? s.eval_duration / 1e6 / (thinking.length + content.length) : 20;
  const answer = el('div', 'bb-mono'), rule = el('div', 'bb-replayrule');
  pre.replaceChildren(); pre.before(answer); pre.before(rule);
  const t0 = performance.now(); let raf = 0;
  const step = now => {
    if (signal.aborted || !boxSheet.open){ cancelAnimationFrame(raf); return; }
    const n = Math.min(thinking.length, Math.floor((now - t0) / per));
    pre.textContent = thinking.slice(0, n);
    if (n < thinking.length) raf = requestAnimationFrame(step); else answer.textContent = content;
  };
  raf = requestAnimationFrame(step);
}
on(boxSheet, 'close', () => S.boxCtl?.abort());

// ── PRE-TRIP: a live checklist, every line a real check ───────
function check(name, value = '…', detail = ''){
  const li = el('li', 'bb-check'); li.append(el('b', '', name), el('output', '', value)); if (detail) li.append(el('p', '', detail)); return li;
}
const setCheck = (li, value, ok, detail) => { li.querySelector('output').textContent = value; li.toggleAttribute('data-ok', ok === true); li.toggleAttribute('data-bad', ok === false);
  if (detail != null){ li.querySelector('p')?.remove(); if (detail) li.append(el('p', '', detail)); } };
async function openPretrip(){
  const list = $('#bb-checks');
  if (!pretripSheet.open) pretripSheet.showModal();
  if (!API || !TOKEN){
    list.replaceChildren(check('PAIRING', 'NOT PAIRED', 'On the Mac, open the setup code for bik-breaker and scan it with this phone\'s camera. The key stays on this phone and the laptop.'));
    list.firstChild.toggleAttribute('data-bad', true); return;
  }
  const lines = { contact: check('CONTACT'), key: check('KEY'), model: check('MODEL'),
    voice: check('VOICE', '', 'Tap to switch between Onyx (male) and Heart (female). Your last answer plays in the new voice.'),
    mic: check('TEST MIC', '', 'Asks for the mic here, so the permission sheet never cuts off a call.'),
    hear: check('VOICE-TO-TEXT'), typed: check('USE KEYBOARD MIC', '', 'Type, or talk through your keyboard\'s own mic.'),
    followup: check('MIC BACK ON', '', words('When {HOME} finishes, the mic opens again so you can just talk back. Say nothing and it closes after 30 seconds.')),
    record: check('THE RECORD'), call: check('CALLSIGN', callsign()), notify: check(words('TELL ME WHEN {HOME} ANSWERS'), ''),
    think: check('THINK FIRST', '', words('Off: {HOME} answers straight away. On: it thinks it over first, which is slower.')),
    learned: check(words('WHAT {HOME} LEARNED'), '', 'New things it picked up about you. It remembers only what you keep.'),
    logs: check("WHERE IT'S KEPT", 'ON THE LAPTOP'),
    version: check('VERSION', '', 'Tap to fetch the newest version. It never reloads in the middle of a call.') };
  list.replaceChildren(...Object.values(lines));
  const btn = (li, text, fn) => { const b = el('button', 'bb-chip', text); b.type = 'button'; on(b, 'click', fn); li.querySelector('output').replaceChildren(b); };
  btn(lines.mic, 'TEST MIC', async () => {
    try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop()); setCheck(lines.mic, 'MIC OK', true); }
    catch { setCheck(lines.mic, 'MIC OFF', false, "Lock icon → Permissions → Microphone."); }
  });
  btn(lines.typed, S.typed ? 'ON' : 'OFF', () => { setTyped(!S.typed); lines.typed.querySelector('button').textContent = S.typed ? 'ON' : 'OFF'; });
  btn(lines.followup, followUp() ? 'ON' : 'OFF', () => { store.set('followup', followUp() ? '0' : '1'); lines.followup.querySelector('button').textContent = followUp() ? 'ON' : 'OFF'; });
  btn(lines.call, callsign(), () => {
    const input = el('input', 'bb-rename'); input.value = callsign(); input.maxLength = 12;
    lines.call.querySelector('output').replaceChildren(input); input.focus(); input.select();
    let finished = false;
    const done = () => { if (finished) return; finished = true;
      const v = input.value.trim().toUpperCase().replace(/[^A-Z0-9 '-]/g, ''); if (v) store.set('callsign', v); openPretrip(); renderLog(); if (lens.dataset.state === 'rest') stateWords(); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') done(); }); input.addEventListener('blur', done, { once: true });
  });
  if ('Notification' in window){
    if (Notification.permission === 'granted') setCheck(lines.notify, 'ON', true);
    else btn(lines.notify, 'ASK', async () => { const p = await Notification.requestPermission(); setCheck(lines.notify, p === 'granted' ? 'ON' : 'OFF', p === 'granted'); });
  } else setCheck(lines.notify, 'NOT ON THIS PHONE', null);
  btn(lines.version, verPill.textContent, pullNewest);             // the same pill: tap fetches the newest
  btn(lines.think, store.get('think') === '1' ? 'ON' : 'OFF', () => {
    store.set('think', store.get('think') === '1' ? '' : '1'); lines.think.querySelector('button').textContent = store.get('think') === '1' ? 'ON' : 'OFF'; });
  btn(lines.learned, 'OPEN ▸', openLearned);
  api('/api/facts?status=proposed').then(list => { const b = lines.learned.querySelector('button'); if (b && list.length) b.textContent = `${list.length} NEW ▸`; }).catch(() => {});
  const p = contact(await probe());
  if (p.ok){
    setCheck(lines.contact, words(`{HOME} IS UP · ${p.ms} MS`), true);
    setCheck(lines.model, (p.health.model || '—').toUpperCase(), true);
    const voices = p.health.voices?.length ? p.health.voices : [p.health.voice];
    const named = v => (v || '').replace(/^a[mf]_/, '').toUpperCase() + (/^af_/.test(v) ? ' ♀' : /^am_/.test(v) ? ' ♂' : '');
    const showVoice = () => `${named(voiceOf(p.health))} · ${p.health.voice_ready ? 'READY' : 'WARMING UP'}`;
    if (voices.length > 1) btn(lines.voice, showVoice(), () => {        // tap: the next voice, and his last answer in it
      const next = voices[(voices.indexOf(voiceOf(p.health)) + 1) % voices.length];
      store.set('voice', next === p.health.voice ? '' : next);
      lines.voice.querySelector('button').textContent = showVoice();
      const last = S.lastReply || allAnswers().at(-1);
      if (last) hear(last);
    });
    else setCheck(lines.voice, showVoice(), p.health.voice_ready);
    api('/api/context').then(c => setCheck(lines.logs, 'ON THE LAPTOP', true, c.data_dir
      ? `${c.data_dir}: every talk, the voice files and the log, on the laptop's own disk. Not OneDrive, not Google.`
      : "Every talk and the voice files stay on the laptop's own disk.")).catch(() => {});
    if (p.health.hearing) setCheck(lines.hear, 'ON THE LAPTOP', p.health.hearing_ready !== false,
      p.health.hearing_ready === false ? 'Voice to text is still warming up on the laptop.' : `Your laptop turns your voice into words (${p.health.hearing}). The recording is dropped once it's heard. Google never gets it.`);
    else setCheck(lines.hear, 'DOWN ON THE LAPTOP', false, 'This laptop server has no voice to text. Type it for now.');
  } else {
    setCheck(lines.contact, p.why === 'offline' ? 'NO SIGNAL' : 'NO CONTACT', false);
    for (const k of ['model', 'voice', 'hear']) setCheck(lines[k], '—', null);
  }
  try {
    const sessions = await api('/api/sessions'); S.sessions = sessions;
    setCheck(lines.key, 'PAIRED', true);
    const first = sessions.reduce((a, s) => (!a || s.created_at < a ? s.created_at : a), null);
    setCheck(lines.record, `${sessions.length} SORTIES`, true, first
      ? words(`Answering since ${new Date(when(first)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · all of it on the laptop in your house`)
      : 'Nothing yet. Every answer will live on the laptop in your house.');
  } catch (e) {
    setCheck(lines.key, e.status === 401 ? 'KEY DOESN\'T MATCH' : '—', e.status === 401 ? false : null);
    setCheck(lines.record, '—', null);
  }
}
document.querySelectorAll('[data-pretrip]').forEach(b => on(b, 'click', openPretrip));

// ── What HOME learned: it proposes, he keeps or strikes ───────
const learnedSheet = $('#bb-learned'), factsList = $('#bb-facts');
async function openLearned(){
  if (!learnedSheet.open){ if (pretripSheet.open) pretripSheet.close(); learnedSheet.showModal(); }
  factsList.replaceChildren(el('p', 'bb-detail', 'Reading from the laptop…'));
  let facts; try { facts = await api('/api/facts?status=all'); } catch { factsList.replaceChildren(el('p', 'bb-detail', "Couldn't reach the laptop.")); return; }
  const fresh = facts.filter(x => x.status === 'proposed'), kept = facts.filter(x => x.status === 'kept');
  const rowsOut = [];
  if (!fresh.length) rowsOut.push(el('p', 'bb-detail', words('Nothing new. {HOME} looks over what you said once a night, or tap below.')));
  for (const fact of fresh){
    const li = el('li', 'bb-fact'), text = el('p', '', fact.text), two = el('div', 'bb-row2');
    const keep = el('button', 'bb-chip bb-keep', 'KEEP'), strike = el('button', 'bb-chip', 'STRIKE');
    keep.type = strike.type = 'button';
    on(text, 'click', () => {                                      // fix the words before keeping it
      const input = el('input', 'bb-rename'); input.value = text.textContent; input.maxLength = 240;
      text.replaceWith(input); input.focus();
      input.addEventListener('blur', () => { text.textContent = input.value.trim() || text.textContent; input.replaceWith(text); }, { once: true });
    });
    on(keep, 'click', () => decide(fact.id, 'kept', li.querySelector('input')?.value || text.textContent));
    on(strike, 'click', () => decide(fact.id, 'struck'));
    const quote = fact.quote ? el('small', 'bb-quote', `you said: “${fact.quote}”`) : null;   // the words it came from
    two.append(keep, strike); li.append(...[text, quote, two].filter(Boolean)); rowsOut.push(li);
  }
  if (kept.length){
    rowsOut.push(el('h4', '', `KEPT · ${kept.length}`));
    for (const fact of kept){
      const li = el('li', 'bb-fact kept'), strike = el('button', 'bb-chip', 'FORGET'); strike.type = 'button';
      on(strike, 'click', () => decide(fact.id, 'struck'));
      li.append(el('p', '', fact.text), strike); rowsOut.push(li);
    }
  }
  factsList.replaceChildren(...rowsOut);
}
async function decide(id, status, text){
  try { await api(`/api/facts/${id}`, { method: 'PUT', body: JSON.stringify({ status, ...(text ? { text } : {}) }) }); } catch {}
  openLearned();
}
on($('#bb-learnnow'), 'click', async () => {
  const b = $('#bb-learnnow'); b.textContent = 'LISTENING BACK…';
  try { const r = await api('/api/facts/learn', { method: 'POST', body: '{}' }); b.textContent = r.proposed ? `${r.proposed} NEW` : 'NOTHING NEW'; }
  catch { b.textContent = "COULDN'T REACH THE LAPTOP"; }
  APP.after(2500, () => { b.textContent = "LEARN FROM WHAT I'VE SAID"; });
  openLearned();
});

// ── Pairing and reset ─────────────────────────────────────────
function safeApi(u){
  try {
    const x = new URL(u);
    if (x.protocol === 'https:' && x.hostname.endsWith('.ts.net') && x.port === '8700') return x.origin;
    if (x.origin === location.origin && ['127.0.0.1', 'localhost'].includes(x.hostname)) return x.origin;   // the Mac's practice laptop
  } catch {}
  return null;
}
function readCfg(){
  const h = location.hash;
  if (h === '#reset') return resetShell();
  if (!h.startsWith('#cfg=')) return false;
  history.replaceState(null, '', location.pathname + location.search);   // the key never stays in the address bar
  let cfg = null; const raw = h.slice(5);
  try { cfg = JSON.parse(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))); } catch { try { cfg = JSON.parse(decodeURIComponent(raw)); } catch {} }
  const api_ = cfg && typeof cfg.token === 'string' && cfg.token.length >= 16 && safeApi(cfg.api);
  if (!api_){ S.badCfg = true; return false; }
  S.cfg = { api: api_, token: cfg.token };                          // kept only once the laptop takes the key (pairWith)
  return true;
}
async function pairWith(cfg){
  try {
    const r = await fetch(cfg.api + '/api/sessions', { headers: { Authorization: `Bearer ${cfg.token}` }, cache: 'no-store', signal: AbortSignal.timeout(PROBE_TO) });
    if (r.status === 401){ fault(null, 'NOT PAIRED', 'badkey'); return false; }
    if (!r.ok) throw new Error(r.status);
  } catch { fault(null, 'NO CONTACT', 'pairing'); return false; }
  store.set('api', cfg.api); store.set('token', cfg.token); API = cfg.api; TOKEN = cfg.token;
  navigator.storage?.persist?.().catch(() => {});
  return true;
}
async function resetShell(){
  history.replaceState(null, '', location.pathname + location.search);
  try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); } catch {}
  try { for (const k of await caches.keys()) if (k.startsWith('breaker-shell-')) await caches.delete(k); } catch {}
  location.reload();
  return false;
}
on(window, 'hashchange', () => { if (location.hash.startsWith('#cfg=') || location.hash === '#reset') location.reload(); });

// ── Visibility: resync on return, play what arrived while away ──
on(document, 'visibilitychange', () => {
  if (document.hidden) return;
  if (Date.now() - (S.lastCheck || 0) > CHECK_EVERY_MS) checkVersion();
  if (!F && API && TOKEN && (lens.dataset.state === 'rest' || ['NO CONTACT', 'NO SIGNAL'].includes(S.fault?.word))){ S.retryN = 0; checkIn(); }
  const f = F; if (!f) return;
  resync(f);
  if (f.wantsLock && !f.lock) holdWake(f);
  if (f.deferred){
    const { reply, at } = f.deferred; f.deferred = null;
    if (Date.now() - at < AWAY_MS) inbound(f, reply);
    else { S.away.add(reply.id); renderMeta(reply.id); fault(null, '{HOME}', 'away'); S.fault.reply = reply; }
  }
});
on(window, 'pagehide', () => {
  F?.end('pagehide'); APP.ctl.abort(); APP.timers.forEach(clearTimeout);
  APP.observers.forEach(o => o.disconnect()); SPEECH.forEach(v => URL.revokeObjectURL(v.url)); SPEECH.clear();
  for (const a of ['play', 'pause', 'stop']) try { navigator.mediaSession.setActionHandler(a, null); } catch {}
  AC?.close().catch(() => {}); AC = null;
});
try {
  navigator.mediaSession.setActionHandler('play', () => { if (lens.dataset.state === 'speaking' && voice.paused) togglePause(); });
  navigator.mediaSession.setActionHandler('pause', () => { if (lens.dataset.state === 'speaking' && !voice.paused) togglePause(); });
  navigator.mediaSession.setActionHandler('stop', hushVoice);
} catch {}
new ResizeObserver(() => {                                         // the unfold: re-read the geometry, keep the clock true
  paintScale(); SKY.render();
  if (F?.sentAt && !F.landed && !F.left){ startArm(F); }
}).observe(box);

// ── The offline shell ─────────────────────────────────────────
// ── Versions, as Almanac and Dispatch do them (card #541) ──────
// The pill shows the build this page runs. The worker is the one that knows which build
// is installed: asked to (reg.update) the browser re-reads sw.js, a newer worker installs
// the new files and takes over at once, and answers VERSION. The page only compares that
// number with BUILD, so the pill can never offer an update that isn't on the phone yet.
// Nothing reloads by itself: he taps the pill, and never in the middle of a call.
const verPill = $('#bb-ver');
const buildNo = v => { const m = /-v(\d+)$/.exec(String(v || '')); return m ? Number(m[1]) : 0; };
const outOfDate = () => buildNo(S.version) > buildNo(BUILD);
function askVersion(){ try { S.reg?.active?.postMessage({ type: 'VERSION' }); } catch {} }
async function checkVersion(){
  if (!S.reg) return;
  S.lastCheck = Date.now();
  try { await S.reg.update(); } catch {}
  askVersion();
}
function versionSeen(v){                                           // at start, after a check, and when a newer worker takes over
  S.version = String(v || '');
  if (!outOfDate() && S.pulled){                                   // he pulled and this IS the newest: say so on the pill, briefly
    S.pulled = false; S.checked = true; APP.clear(S.checkedT);
    S.checkedT = APP.after(6000, () => { S.checked = false; renderVer(); });
  }
  renderVer();
}
function renderVer(){
  const out = outOfDate(), mine = 'v' + buildNo(BUILD), next = 'v' + buildNo(S.version);
  verPill.textContent = S.updating ? 'updating…' : out ? `${mine} → ${next}` : mine + (S.checked ? ' ✓' : '');
  verPill.classList.toggle('out', out);
  verPill.setAttribute('aria-label', S.updating ? 'Fetching the newest version'
    : out ? `Version ${mine}: ${next} is out, tap to update` : S.checked ? `Version ${mine} is the newest` : `Version ${mine}: tap to fetch the newest`);
  const line = document.querySelector('#bb-checks .bb-check:last-child button');   // PRE-TRIP's VERSION line, if open
  if (line && pretripSheet.open) line.textContent = verPill.textContent;
}
async function pullNewest(){                                       // tap the pill: fetch the newest and reload, as Dispatch does
  if (S.updating || !['rest', 'fault'].includes(lens.dataset.state)) return;   // never in the middle of a call
  S.updating = true; renderVer();
  try { sessionStorage.setItem('breaker.pulled', '1'); } catch {}
  if (outOfDate()) return location.reload();                       // the newer worker already holds the new files
  try {
    const r = S.reg || await navigator.serviceWorker?.getRegistration();
    if (r){
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      setTimeout(() => location.reload(), 3000);                   // already the newest, or a browser that never fires the event
      await r.update();
      if (r.waiting) r.waiting.postMessage({ type: 'SKIP_WAITING' });
      return;
    }
  } catch {}
  location.reload();
}
on(verPill, 'click', pullNewest);
function registerSW(){
  try { S.pulled = sessionStorage.getItem('breaker.pulled') === '1'; sessionStorage.removeItem('breaker.pulled'); } catch {}
  renderVer();
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type === 'VERSION') versionSeen(e.data.version); });
  navigator.serviceWorker.addEventListener('controllerchange', () => APP.after(300, askVersion));   // a newer build took over: the pill offers it
  try { navigator.serviceWorker.startMessages(); } catch {}
  navigator.serviceWorker.register('sw.js').then(reg => {
    S.reg = reg; S.lastCheck = Date.now();                         // the browser re-reads sw.js itself when the page loads
    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    askVersion();
  }).catch(() => {});
}

// ── Cold open: flat glass, then the sheen if home answers, then his marks fade in ──
async function checkIn(){
  const p = contact(await probe());
  if (!p.ok){
    if (lens.dataset.state === 'rest' || (S.fault && !S.fault.f && ['NO CONTACT', 'NO SIGNAL'].includes(S.fault.word))) noContact(null, p);
    return false; }
  S.retryN = 0; APP.clear(S.retryT);
  if (S.fault && ['NO CONTACT', 'NO SIGNAL'].includes(S.fault.word) && !S.fault.f) clearFault();
  if (!S.booted && !S.loadingSky) await loadSky();
  if (lens.dataset.state === 'rest') stateWords();
  return true;
}
async function loadSky(){
  S.loadingSky = true;
  try { await loadSkyOnce(); } finally { S.loadingSky = false; }
}
async function loadSkyOnce(){
  let sessions;
  try { sessions = await api('/api/sessions'); }
  catch (e) { if (e.status === 401) fault(null, 'NOT PAIRED'); return; }
  S.sessions = sessions; S.booted = true;
  let answers = 0, fetches = 0;
  for (const s of sessions){
    if (answers >= 48 || fetches >= 6) break;
    try { const m = await api(`/api/sessions/${s.id}/messages`); S.bySid.set(s.id, m); answers += m.filter(x => x.role === 'assistant').length; fetches++; } catch { break; }
  }
  S.sid = sessions[0]?.id ?? null;
  learn(); SKY.render(true); renderLog(); renderSorties(); loadGuides();
  const msgs = S.sid ? S.bySid.get(S.sid) || [] : [], last = msgs.at(-1);
  if (last?.role === 'user' && !last.error){                       // the last question never got its answer here
    const r = await reconcile(S.sid, last.content).catch(() => null);
    if (r?.state === 'answered'){
      renderLog();
      if (Date.now() - when(r.reply.created_at) < AWAY_MS){ F = newFlight('call'); F.sent = last.content; F.sid = S.sid; F.scale = scaleMs(); land(F, r.reply, true); }
      else { S.away.add(r.reply.id); renderMeta(r.reply.id); fault(null, '{HOME}', 'away'); S.fault.reply = r.reply; }   // older: no autoplay
    }
    else if (r?.state === 'still-thinking'){ F = newFlight('call'); watchPending(F, last.content, when(last.created_at)); }
  }
}
async function boot(){
  const fresh = readCfg();
  setFlood('none'); setState('rest'); paintScale();
  if (store.get('typed') === '1'){ S.typed = true; typedBox.hidden = false; glassAction('SEND'); }
  capEl.toggleAttribute('data-dim', true);
  registerSW();
  if (S.badCfg) return fault(null, 'NOT PAIRED', 'new'), sub("That setup code didn't work. Scan it again.");
  if (S.cfg){ const ok = await pairWith(S.cfg); S.cfg = null; if (!ok) return; }
  if (!API || !TOKEN) return fault(null, 'NOT PAIRED', 'new');
  if (await checkIn() && fresh){
    caption('PAIRED · {HOME} IS UP', '', 2400);
    openPretrip();
  }
}
boot();
