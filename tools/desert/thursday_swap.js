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
 */
const path = require('path'), fs = require('fs'), os = require('os');
const { chromium } = require('/Users/jerryasencio/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const PROFILE = path.join(os.homedir(), '.snake-pit-browser');
const UID = fs.readFileSync(path.join(PROFILE, 'rts-uid.txt'), 'utf8').trim();
const URL = `https://www.rtsports.com/football/add-drop.php?LID=88775&UID=${UID}&X=0093121`;
const DRY = process.argv.includes('--dry');
const BELL = Date.parse(process.env.BELL || '2026-12-10T11:00:00-06:00');
const WAIT_MIN = Number(process.env.WAIT_MIN || 360);
const OUT = process.env.OUT || __dirname;

const SWAPS = [
  [null, 'Dak Prescott', 18591, 'Joe Milton III'],
];

const LOG = path.join(OUT, 'thursday_swap.log');
const log = m => { const l = new Date().toLocaleString() + '  ' + m; console.log(l); fs.appendFileSync(LOG, l + '\n'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  log(`--- ${DRY ? 'DRY RUN' : 'ARMED for ' + new Date(BELL).toLocaleString()} · ${SWAPS.map(s => s[1] + ' for ' + s[3]).join(' | ')}`);
  if (!DRY) { const open = BELL - 120000; while (Date.now() < open) await sleep(Math.min(30000, open - Date.now())); }
  const ctx = await chromium.launchPersistentContext(PROFILE, { channel: 'chrome', headless: true });
  const page = ctx.pages()[0] || await ctx.newPage();
  const load = async () => { await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 }); await page.waitForFunction(() => typeof selectAddPlayer === 'function' && typeof SaveTransactions === 'function' && document.getElementById('fa-list'), null, { timeout: 20000 }); };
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
      await ctx.close(); return;
    }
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
