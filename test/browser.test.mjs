import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { startServer } from '../tools/static.mjs';
import { click, choose, loadInputFile, openChromium, stageReady, until } from './chromium.mjs';

test('Chromium draws real paper, changes backend, and downloads verifiable artifacts', { timeout: 40000 }, async t => {
  const requests = [];
  const server = await startServer(0, pathname => requests.push(pathname));
  t.after(() => server.close());
  const browser = await openChromium();
  t.after(() => browser.close());
  await browser.navigate(server.url + '/');
  assert.ok(await stageReady(browser));
  const info = await browser.evaluate(`({
    pixels: document.querySelector('#sheet-stage').width,
    backend: document.querySelector('#frame-marker').textContent,
    marks: performance.getEntriesByName('raster-tile-press:frame').length
  })`);
  assert.ok(info.pixels > 600 && info.marks > 0);
  assert.match(info.backend, /OffscreenCanvas/);

  await choose(browser, 'backend', 'dom');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('HTML Canvas')"));

  // 跳到接缝工位后，画布角标尺按工程图标称毫米标注（换热站图纸 8 u/mm）
  await browser.evaluate(`Array.from(document.querySelectorAll('#station-list button'))
    .find(btn => btn.textContent.includes('接缝工位'))?.click()`);
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('接缝工位')"));
  await stageReady(browser);
  const rulerText = await browser.evaluate(`(async () => {
    const { chooseRuler } = await import('./view/camera.js');
    const zoom = Number(document.querySelector('#view-state').textContent.match(/[\\d.]+%/)[0].replace('%', '')) / 100;
    const ruler = chooseRuler(zoom, 112, 8);
    return { ...ruler, zoom };
  })()`);
  assert.ok(rulerText.millimeters > 0);
  assert.ok(rulerText.pixels <= 112);
  // 标尺像素长度 = 标称毫米 × 8 u/mm × 屏幕倍率
  assert.ok(Math.abs(rulerText.pixels - rulerText.millimeters * 8 * rulerText.zoom) < 1e-6);

  await click(browser, 'select-active');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('定位活动线')"));
  await stageReady(browser);
  assert.match(await browser.evaluate("document.querySelector('#selection').textContent"), /J-04/);
  await click(browser, 'nudge');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('移动')"));
  await stageReady(browser);
  assert.match(await browser.evaluate("document.querySelector('#view-state').textContent"), /R2/);

  await click(browser, 'sample-frame');
  await click(browser, 'trace');
  const samplePath = await browser.getDownload(name => name === 'raster-frames.json');
  const sample = JSON.parse(await readFile(samplePath, 'utf8'));
  assert.equal(sample.savedFrame.edition, 2);
  assert.ok(sample.savedFrame.trail.frames.some(value => value.tiles.length > 0));

  await choose(browser, 'scope', 'drawing');
  await click(browser, 'print');
  const pngPath = await browser.getDownload(name => name === 'press-exchange-r2-field.png');
  const png = await readFile(pngPath);
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 800);
  // pHYs 位于 IHDR 之后（IHDR 占 8 签名 + 25 字节，pHYs 从偏移 33 开始）
  assert.equal(png.toString('latin1', 37, 41), 'pHYs');
  assert.equal(png.readUInt32BE(41), 4000); // 4 px/mm = 4000 px/m
  assert.equal(png.readUInt32BE(45), 4000);
  assert.equal(png.readUInt8(49), 1); // 单位 = 米
  await click(browser, 'receipt');
  const receiptPath = await browser.getDownload(name => name.endsWith('-proof.json'));
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  assert.equal(receipt.sheet.edition, 2);
  assert.equal(receipt.image.bytes, png.length);
  assert.equal(receipt.image.physical.pxPerMmX, 4);
  assert.deepEqual(receipt.image.physical.declaredMm, { width: 300, height: 200 });

  await browser.navigate(server.url + '/?station=inspection');
  await until(() => browser.evaluate("Boolean(document.querySelector('#proof-file'))"));
  await loadInputFile(browser, '#proof-file', pngPath);
  const inspected = await until(() => browser.evaluate("document.querySelector('#inspection-result').textContent"));
  assert.match(inspected, /press-exchange-r2-field\.png/);
  assert.match(inspected, /1200 × 800 px/);
  assert.match(inspected, /4\.00 × 4\.00 px\/mm/);
  assert.match(inspected, /300 × 200 mm/);
  assert.equal(await browser.evaluate("document.querySelector('#inspection-status').textContent"), '尺寸相符');
  // 编码分段面板同样能读到文件内密度，而不是“无文件内实物密度声明”
  await until(() => browser.evaluate(
    "document.querySelector('#inspection-encoding').textContent.includes('px/mm')"
  ));
  const encoding = await browser.evaluate("document.querySelector('#inspection-encoding').textContent");
  assert.match(encoding, /4\.00 × 4\.00 px\/mm/);
  assert.doesNotMatch(encoding, /无文件内实物密度声明/);
  assert.ok(requests.includes('/raster/engine.js'));
  assert.deepEqual(browser.exceptions, []);
  t.diagnostic(browser.revision.product + ', ' + info.pixels + ' px stage, proof PNG ' + png.length + ' bytes');
});

test('Capped high-density proof still declares the selected sheet in millimeters', { timeout: 40000 }, async t => {
  const server = await startServer(0, () => {});
  t.after(() => server.close());
  const browser = await openChromium();
  t.after(() => browser.close());
  await browser.navigate(server.url + '/');
  await stageReady(browser);

  // 现场横样 300×200 mm，选 16 px/mm 会触及 4000 px 单边上限
  await choose(browser, 'density', '16');
  await choose(browser, 'scope', 'drawing');
  await stageReady(browser);
  const planText = await browser.evaluate("document.querySelector('#paper-plan').textContent");
  assert.match(planText, /文件内 13\.33 px\/mm/);
  await click(browser, 'print');
  const pngPath = await browser.getDownload(name => name.startsWith('press-exchange') && name.endsWith('.png'));
  const png = await readFile(pngPath);
  // 触顶后像素尺寸 4000×2667 附近，pHYs 写等比降低后的 13333 px/m
  assert.equal(png.readUInt32BE(16), 4000);
  assert.equal(png.toString('latin1', 37, 41), 'pHYs');
  assert.equal(png.readUInt32BE(41), 13333);
  assert.equal(png.readUInt8(49), 1);

  // 复核台按 16 px/mm 比对时，像素尺寸相符且密度提示触顶后的等比值
  await browser.navigate(server.url + '/?station=inspection');
  await until(() => browser.evaluate("Boolean(document.querySelector('#proof-file'))"));
  await choose(browser, 'inspection-density', '16');
  await loadInputFile(browser, '#proof-file', pngPath);
  const result = await until(() => browser.evaluate("document.querySelector('#inspection-result').textContent"));
  assert.match(result, /4000 × /);
  assert.match(result, /300 × 200 mm/);
  assert.equal(await browser.evaluate("document.querySelector('#inspection-status').textContent"), '尺寸相符');
  assert.deepEqual(browser.exceptions, []);
});
