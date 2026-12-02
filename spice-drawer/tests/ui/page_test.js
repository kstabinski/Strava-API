// The window in Chromium with the browser stand-in: it loads with no errors, a drawer plays
// sound through the AudioWorklet, knobs change the sound, Undo restores it, and an empty
// drawer takes a generator.
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ui = path.join(__dirname, '..', '..', 'ui');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };

let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log('FAIL ' + msg); } };

const server = http.createServer((req, res) => {
  const f = path.join(ui, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!f.startsWith(ui) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/index.html`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1320, height: 1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url);
    await page.waitForSelector('.drawer');
    check(await page.locator('.drawer').count() === 16, 'sixteen drawers');

    // play drawer 1: the audio thread starts and the meters move
    await page.click('.drawer[data-d="0"]', { position: { x: 30, y: 12 } });
    await page.waitForFunction(() => window.spiceDrawer.host.running, null, { timeout: 10000 });
    const peak = await page.evaluate(async () => {
      let pk = 0;
      window.spiceDrawer.host.onMeter(m => { pk = Math.max(pk, m.peaks[0]); });
      await window.spiceDrawer.play(0, 1);
      await new Promise(r => setTimeout(r, 400));
      return pk;
    });
    check(peak > 0.05, `drawer 1 plays (peak ${peak})`);

    // a knob changes the drawer, and Undo puts it back
    const before = await page.evaluate(() => window.spiceDrawer.S.drawers[0].values.clk_freq);
    const dial = page.locator('.exc-lane .knob .dial').nth(6);
    await dial.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
    const after = await page.evaluate(() => window.spiceDrawer.S.drawers[0].values.clk_freq);
    check(after > before, `the Width knob moves (${before} -> ${after})`);
    await page.click('#editor');   // focus away from the knob
    for (let i = 0; i < 5; i++) await page.keyboard.press('Control+z');
    const undone = await page.evaluate(() => window.spiceDrawer.S.drawers[0].values.clk_freq);
    check(Math.abs(undone - before) < 1e-6, `Undo restores it (${undone})`);

    // an empty drawer takes a Kick
    await page.click('.drawer[data-d="12"]');
    await page.click('#editor button:has-text("Kick")');
    check(await page.evaluate(() => window.spiceDrawer.S.drawers[12].gen) === 'Kick', 'an empty drawer becomes a Kick');

    // every resonator model and effect kind draws without errors
    await page.click('.res-lane button:has-text("Off")');
    await page.click('.res-lane button:has-text("Membrane")');
    for (const kind of ['Saturate', 'Punch', 'Glue', 'Drive', 'Room']) await page.selectOption('.fx-lane select >> nth=0', { label: kind });
    await page.waitForTimeout(200);

    // the impacts, and every picture animating through a hit without errors
    await page.click('.drawer[data-d="9"]', { position: { x: 30, y: 12 } });
    check(await page.evaluate(() => window.spiceDrawer.S.drawers[9].gen) === 'Impact', 'drawer 10 is an Impact');
    await page.click('.drawer[data-d="8"]', { position: { x: 30, y: 12 } });
    await page.waitForSelector('#g-modes');
    await page.waitForTimeout(400);
    // mid-hit, the pictures move: the head and its modes are lit
    const lit = await page.evaluate(() => ['g-head', 'g-modes', 'g-beater'].map(id => {
      const c = document.getElementById(id), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
      return s / (d.length / 4);
    }));
    check(lit.every(x => x > 8), `the head, the modes and the beater are drawn (${lit.map(x => x.toFixed(1)).join(', ')})`);

    // narrow: no sideways scroll
    await page.setViewportSize({ width: 400, height: 900 });
    await page.waitForTimeout(200);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    check(wide <= 400, `no sideways scroll at 400 px (${wide})`);
    check(!errors.length, 'no page errors: ' + errors.join(' | '));
  } finally {
    await browser.close();
    server.close();
  }
  if (failures) { console.log(`${failures} failures`); process.exit(1); }
  console.log('the window works');
})().catch(e => { console.error(e); process.exit(1); });
