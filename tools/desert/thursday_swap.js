#!/usr/bin/env node
/**
 * Thursday free-for-all swap, run headless from the refresh profile
 * (~/.snake-pit-browser, already signed in to rtsports). No Chrome, no popups.
 *
 *   node thursday_swap.js --dry                 # now: prove every line resolves on the live page, save nothing
 *   node thursday_swap.js                       # waits for Thursday 11:00:00 CT, then swaps in list order
 *
 * Swap lines live in SWAPS below: [addId, addName, dropId, dropName]. A later line for the
 * same drop is a backup: it only runs if the earlier add failed and the drop is still rostered.
 * Opens the browser at 10:58 (after the 10:30 refresh run has released the profile).
 */
const path = require('path'), fs = require('fs'), os = require('os');
const { chromium } = require('/Users/jerryasencio/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const PROFILE = path.join(os.homedir(), '.snake-pit-browser');
const UID = fs.readFileSync(path.join(PROFILE, 'rts-uid.txt'), 'utf8').trim();
const URL = `https://www.rtsports.com/football/add-drop.php?LID=88775&UID=${UID}&X=0093121`;
const DRY = process.argv.includes('--dry');
const BELL = Date.parse(process.env.BELL || '2026-12-03T11:00:00-06:00');
const OUT = process.env.OUT || __dirname;

const SWAPS = [
  [19415, 'Andre Szmyt', 19468, 'Charlie Smyth'],
  [19791, 'Trey Smack', 19468, 'Charlie Smyth'],   // backup only
];

const LOG = path.join(OUT, 'thursday_swap.log');
const log = m => { const l = new Date().toLocaleTimeString() + '  ' + m; console.log(l); fs.appendFileSync(LOG, l + '\n'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  log(`--- ${DRY ? 'DRY RUN' : 'ARMED for ' + new Date(BELL).toLocaleString()} · ${SWAPS.map(s => s[1] + ' for ' + s[3]).join(' | ')}`);
  if (!DRY) { const open = BELL - 120000; while (Date.now() < open) await sleep(Math.min(30000, open - Date.now())); }
  const ctx = await chromium.launchPersistentContext(PROFILE, { channel: 'chrome', headless: true });
  const page = ctx.pages()[0] || await ctx.newPage();
  const load = async () => { await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 }); await page.waitForFunction(() => typeof selectAddPlayer === 'function' && typeof SaveTransactions === 'function' && document.getElementById('fa-list'), null, { timeout: 20000 }); };
  const onRoster = id => page.evaluate(id => !!document.getElementById('roster-player-' + id + '-name'), id);
  const elig = id => page.evaluate(id => { try { const e = addEligibility(+id); return { enabled: !!(e && e.enabled), reason: e && e.reason }; } catch (err) { return { enabled: false, reason: 'err ' + err.message }; } }, id);
  try {
    await load();
    if (!/Add\/Drop/.test(await page.title())) { log('FAILED: not signed in (title "' + await page.title() + '"). Do it by hand.'); await ctx.close(); return; }
    if (DRY) {
      for (const [a, an, d, dn] of SWAPS) {
        const fa = await page.evaluate(id => !!document.getElementById('fa-player-' + id + '-name'), a);
        const dr = await page.evaluate(id => !!document.querySelector('button[data-drop-id="' + id + '"]'), d);
        const e = await elig(a);
        log(`${fa && dr ? 'OK  ' : 'BAD '} ${an} ${fa ? '(free agent)' : '[NOT in free-agent list]'} for ${dn} ${dr ? '(drop button found)' : '[NO drop button]'} · adds open now: ${e.enabled} (${e.reason || ''})`);
      }
      await ctx.close(); return;
    }
    while (Date.now() < BELL + 300) await sleep(50);
    let open = false;
    for (let i = 0; i < 60 && !open; i++) { await load(); open = (await elig(SWAPS[0][0])).enabled || (await onRoster(SWAPS[0][0])); if (!open) { log('not open yet: ' + (await elig(SWAPS[0][0])).reason); await sleep(1000); } }
    if (!open) { log('FAILED: adds never opened. Do it by hand.'); }
    const used = new Set();
    for (const [a, an, d, dn] of SWAPS) {
      if (used.has(d)) continue;
      await load();
      if (await onRoster(a)) { log('already have ' + an); used.add(d); continue; }
      if (!(await onRoster(d))) { log(`skip ${an}: ${dn} is not on the roster`); continue; }
      const e = await elig(a); if (!e.enabled) { log(`skip ${an}: ${e.reason}`); continue; }
      await page.evaluate(id => selectAddPlayer(+id), a); await sleep(300);
      await page.evaluate(id => document.querySelector('button[data-drop-id="' + id + '"]').click(), d); await sleep(300);
      await page.evaluate(async () => { const r = SaveTransactions(new Event('click')); if (r && r.then) await r; }).catch(err => log('save threw: ' + err.message));
      let ok = false; for (let i = 0; i < 40 && !ok; i++) { await sleep(150); ok = await onRoster(a).catch(() => false); }
      if (!ok) { await load(); ok = await onRoster(a); }
      log(ok ? `DONE: added ${an}, dropped ${dn}` : `FAILED: ${an} — do it by hand`);
      if (ok) used.add(d);
    }
    await page.screenshot({ path: path.join(OUT, 'thursday_swap.png'), fullPage: false });
  } catch (err) { log('CRASHED: ' + err.message + ' — do it by hand'); }
  await ctx.close();
})();
