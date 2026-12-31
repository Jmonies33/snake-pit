#!/usr/bin/env node
/**
 * Thursday free-for-all swap, run headless from the refresh profile
 * (~/.snake-pit-browser, already signed in to rtsports). No Chrome, no popups.
 * Proven live 2026-12-03 (Szmyt for Smyth, done 4 s after the bell).
 *
 *   node thursday_swap.js --dry      # now: show whether each line resolves on the live page, save nothing
 *   node thursday_swap.js            # waits for BELL (Thursday 11:00:00 CT), then swaps in list order
 *
 * SWAPS: [addId or null, addName, dropId, dropName]. A null id is looked up by name in the
 * free-agent list, so a player another team only just dropped (commissioner hasn't entered it
 * yet) can still be targeted: the script keeps reloading until he appears, for WAIT_MIN minutes.
 * A later line for the same drop is a backup: it only runs if the earlier add failed.
 * Opens the browser 2 min before the bell (after the 10:30 refresh run has released the profile).
 *
 * FAST PATH (2026-12-16): Save is one plain POST (add-drop-save.php: ADDS = final roster, DROPS).
 * The page is loaded ~25 s BEFORE the bell, the POST for the first swap is built from it, the
 * server clock is measured, and the POST is fired at the server's bell (+LEAD_MS), re-fired
 * back to back while the server still says "not yet". No reload after the bell. Never fired
 * before the bell. If it does not land in 4 s, the old page-driven flow below takes over.
 */
const path = require('path'), fs = require('fs'), os = require('os');
const { chromium } = require('/Users/jerryasencio/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const PROFILE = path.join(os.homedir(), '.snake-pit-browser');
const UID = fs.readFileSync(path.join(PROFILE, 'rts-uid.txt'), 'utf8').trim();
const URL = `https://www.rtsports.com/football/add-drop.php?LID=88775&UID=${UID}&X=0093121`;
const DRY = process.argv.includes('--dry');
const BELL = Date.parse(process.env.BELL || '2026-12-17T11:00:00-06:00');
const WAIT_MIN = Number(process.env.WAIT_MIN || 360);
const OUT = process.env.OUT || __dirname;
const LEAD_MS = Number(process.env.LEAD_MS || 40);   // first shot leaves this long after the server's bell

const SWAPS = [
  [17858, 'Zach Charbonnet', 18530, 'Emanuel Wilson'],
  [null, 'Jonah Coleman', 18530, 'Emanuel Wilson'],   // backup: only runs if Charbonnet is gone
];

const LOG = path.join(OUT, 'thursday_swap.log');
const log = m => { const l = new Date().toLocaleString() + '  ' + m; console.log(l); fs.appendFileSync(LOG, l + '\n'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  log(`--- ${DRY ? 'DRY RUN' : 'ARMED for ' + new Date(BELL).toLocaleString()} · ${SWAPS.map(s => s[1] + ' for ' + s[3]).join(' | ')}`);
  if (!DRY) { const open = BELL - 120000; while (Date.now() < open) await sleep(Math.min(30000, open - Date.now())); }
  let ctx = null;
  for (let i = 0; !ctx; i++) {   // the refresh task shares this profile; if it is mid-run, wait for it
    try { ctx = await chromium.launchPersistentContext(PROFILE, { channel: 'chrome', headless: true }); }
    catch (err) { if (i >= 25) { log('CRASHED: could not open the browser profile — do it by hand'); return; } log('browser profile busy, retrying in 3 s'); await sleep(3000); }
  }
  const page = ctx.pages()[0] || await ctx.newPage();
  const load = async () => { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 }); await page.waitForFunction(() => typeof selectAddPlayer === 'function' && typeof SaveTransactions === 'function' && document.getElementById('fa-list') && document.querySelector('button[data-drop-id]'), null, { timeout: 20000 }); };
  // The exact POST SaveTransactions() would send for one add + one drop, built without touching the page.
  const buildShot = (addId, dropId) => page.evaluate(([addId, dropId]) => {
    const pid = x => String(playerId(x));
    const dp = myRoster.find(p => pid(p.id) === pid(dropId));
    if (!dp) return { err: 'drop is not on the roster' };
    if (myRoster.some(p => pid(p.id) === pid(addId))) return { err: 'add is already on the roster' };
    const fin = myRoster.filter(p => pid(p.id) !== pid(dropId)).map(p => p.id).concat([+addId]);
    const form = document.getElementById('SaveForm'), fd = new FormData(form);
    fd.set('ADDS', fin.join(';') + ';'); fd.set('DROPS', dp.id + ';');
    const off = document.getElementById('official-toggle'); if (off && fd.has('OFFICIAL')) fd.set('OFFICIAL', off.checked ? 'YES' : 'NO');
    return { action: form.action + (form.action.indexOf('?') === -1 ? '?' : '&') + 'AJAX=YES', body: new URLSearchParams(fd).toString(), adds: fd.get('ADDS'), drops: fd.get('DROPS'), keys: [...fd.keys()].join(','), n: fin.length };
  }, [addId, dropId]);
  // local clock minus server clock (ms), from the moment the server's Date header ticks over
  const clockOffset = () => page.evaluate(async () => {
    const rt = [], offs = []; let prev = null, prevMid = null;
    for (let i = 0; i < 90 && offs.length < 2; i++) {
      const a = Date.now(), r = await fetch('/robots.txt?c=' + a, { method: 'HEAD', cache: 'no-store' }), b = Date.now(), d = Date.parse(r.headers.get('date')), mid = (a + b) / 2;
      rt.push(b - a);
      if (prev !== null && d > prev) offs.push(mid - d - (mid - prevMid) / 2);
      prev = d; prevMid = mid; await new Promise(r => setTimeout(r, 20));
    }
    rt.sort((x, y) => x - y);
    return { rtt: rt[Math.floor(rt.length / 2)], offset: offs.length ? Math.round(offs.reduce((x, y) => x + y, 0) / offs.length) : null, n: rt.length };
  });
  const shoot = (shot, bellLocal, maxMs) => page.evaluate(async ({ shot, bellLocal, maxMs }) => {
    const tries = [];
    while (Date.now() < bellLocal - 1500) await new Promise(r => setTimeout(r, 50));
    await fetch('/robots.txt?w=' + Date.now(), { method: 'HEAD', cache: 'no-store' }).catch(() => {});   // warm the connection
    while (Date.now() < bellLocal) await new Promise(r => setTimeout(r, Math.max(0, Math.min(20, bellLocal - Date.now() - 2))));
    while (Date.now() - bellLocal < maxMs) {
      const s = Date.now(); let txt = '', st = 0, d = null;
      try { const r = await fetch(shot.action, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: shot.body }); st = r.status; txt = await r.text(); } catch (e) { txt = 'ERR ' + e.message; }
      try { d = JSON.parse(txt); } catch (e) {}
      tries.push({ at: s - bellLocal, ms: Date.now() - s, st, msg: (d ? d.status + ': ' + String(d.msg || '') : txt).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 140) });
      if (d && d.status === 'success') return { ok: true, tries };
      if (!d && st === 200) return { ok: false, unclear: true, tries };   // may have saved: stop and verify by reload
    }
    return { ok: false, tries };
  }, { shot, bellLocal, maxMs });
  const onRoster = id => page.evaluate(id => !!document.getElementById('roster-player-' + id + '-name'), id);
  const elig = id => page.evaluate(id => { try { const e = addEligibility(+id); return { enabled: !!(e && e.enabled), reason: e && e.reason }; } catch (err) { return { enabled: false, reason: 'err ' + err.message }; } }, id);
  // id of a free agent, by id or by name (aria-label "... for Dak Prescott, Quarterback, NFL team DAL")
  const findFA = (id, name) => page.evaluate(([id, name]) => {
    if (id && document.getElementById('fa-player-' + id + '-name')) return id;
    for (const a of document.querySelectorAll('a.p-name-link[id^="fa-player-"]')) {
      const al = a.getAttribute('aria-label') || '';
      if (al.includes('for ' + name + ',') || a.textContent.trim() === name) return +a.id.match(/\d+/)[0];
    }
    return null;
  }, [id, name]);
  const anyFA = () => page.evaluate(() => { const a = document.querySelector('a.p-name-link[id^="fa-player-"]'); return a ? +a.id.match(/\d+/)[0] : null; });
  try {
    await load();
    if (!/Add\/Drop/.test(await page.title())) { log('FAILED: not signed in (title "' + await page.title() + '"). Do it by hand.'); await ctx.close(); return; }
    if (DRY) {
      for (const [a, an, d, dn] of SWAPS) {
        const id = await findFA(a, an);
        const dr = await page.evaluate(id => !!document.querySelector('button[data-drop-id="' + id + '"]'), d);
        const e = await elig(id || await anyFA());
        log(`${id ? 'OK  ' : 'WAIT'} ${an} ${id ? '(free agent, id ' + id + ')' : '[not in the free-agent list yet — will keep checking after the bell]'} for ${dn} ${dr ? '(drop button found)' : '[NO drop button]'} · adds open now: ${e.enabled} (${e.reason || ''})`);
      }
      const [a0, an0, d0] = SWAPS[0], id0 = await findFA(a0, an0);
      if (id0) { const s = await buildShot(id0, d0); log(s.err ? 'fast path NOT ready: ' + s.err : `fast path ready: roster of ${s.n} · ADDS ${s.adds} · DROPS ${s.drops} · fields ${s.keys}`); }
      const co = await clockOffset(); log(`server clock: this Mac is ${co.offset === null ? '?' : co.offset} ms ahead of rtsports · round trip ${co.rtt} ms (${co.n} samples)`);
      await ctx.close(); return;
    }
    // ---- fast path: first swap only, fired straight at the bell ----
    try {
      const [a0, an0, d0, dn0] = SWAPS[0];
      while (Date.now() < BELL - 25000) await sleep(200);
      if (Date.now() < BELL - 6000) {
        await load();
        const id0 = await findFA(a0, an0), shot = id0 ? await buildShot(id0, d0) : { err: 'not a free agent yet' };
        if (shot.err) log(`fast path skipped (${an0}: ${shot.err}) — using the page flow`);
        else {
          const co = await clockOffset().catch(() => ({ offset: null, rtt: null }));
          const off = co.offset !== null && Math.abs(co.offset) < 2000 ? co.offset : 0;
          log(`fast path loaded: ${an0} for ${dn0} · Mac is ${co.offset} ms ahead of rtsports (using ${off}) · round trip ${co.rtt} ms`);
          if (process.env.REHEARSE) { shot.action = '/robots.txt?rehearse=1'; shot.body = 'x=1'; }   // timing test: sends nothing to the save address
          const res = await shoot(shot, BELL + off + LEAD_MS, 4000);
          if (process.env.REHEARSE) { log('REHEARSAL: ' + JSON.stringify(res.tries)); await ctx.close(); return; }
          const t = res.tries, last = t[t.length - 1] || {};
          log(`fast path: ${t.length} shot(s) · first left ${t[0] ? t[0].at : '?'} ms after the bell → "${t[0] ? t[0].msg : ''}"` + (t.length > 1 ? ` · last left ${last.at} ms → "${last.msg}"` : ''));
          if (res.ok) log(`DONE (fast): added ${an0}, dropped ${dn0} — saved ${last.at + last.ms} ms after the bell`);
          else log(res.unclear ? 'fast path: unclear answer from the server — checking the roster' : 'fast path did not land — using the page flow');
        }
      } else log('started too close to the bell for the fast path — using the page flow');
    } catch (err) { log('fast path error: ' + err.message.split('\n')[0] + ' — using the page flow'); }
    while (Date.now() < BELL + 300) await sleep(50);
    let open = false;
    for (let i = 0; i < 60 && !open; i++) { await load(); const e = await elig(await anyFA()); open = e.enabled; if (!open) { log('not open yet: ' + e.reason); await sleep(1000); } }
    if (!open) { log('FAILED: adds never opened. Do it by hand.'); }
    const used = new Set();
    for (const [a, an, d, dn] of SWAPS) {
      if (used.has(d)) continue;
      const until = Date.now() + WAIT_MIN * 60000; let id = null, waited = false;
      for (;;) {
        await load();
        if (a && await onRoster(a)) { log('already have ' + an); used.add(d); break; }
        if (!(await onRoster(d))) { log(`skip ${an}: ${dn} is not on the roster`); break; }
        id = await findFA(a, an);
        if (id) break;
        if (Date.now() > until) { log(`GAVE UP on ${an}: never showed up as a free agent in ${WAIT_MIN} min`); break; }
        if (!waited) { log(`${an} is not a free agent yet (commissioner hasn't entered the drop?) — checking every 15 s`); waited = true; }
        await sleep(15000);
      }
      if (!id || used.has(d)) continue;
      if (waited) log(`${an} just appeared as a free agent (id ${id})`);
      const e = await elig(id); if (!e.enabled) { log(`skip ${an}: ${e.reason}`); continue; }
      await page.evaluate(id => selectAddPlayer(+id), id); await sleep(300);
      await page.evaluate(id => document.querySelector('button[data-drop-id="' + id + '"]').click(), d); await sleep(300);
      await page.evaluate(async () => { const r = SaveTransactions(new Event('click')); if (r && r.then) await r; }).catch(err => log('save threw: ' + err.message));
      let ok = false; for (let i = 0; i < 40 && !ok; i++) { await sleep(150); ok = await onRoster(id).catch(() => false); }
      if (!ok) { await load(); ok = await onRoster(id); }
      log(ok ? `DONE: added ${an}, dropped ${dn}` : `FAILED: ${an} — someone may have beaten us, or do it by hand`);
      if (ok) used.add(d);
    }
    await page.screenshot({ path: path.join(OUT, 'thursday_swap.png'), fullPage: false });
  } catch (err) { log('CRASHED: ' + err.message + ' — do it by hand'); }
  await ctx.close();
})();
