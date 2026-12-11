import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpecimen } from '../drawing/catalog.js';
import { Drawing } from '../drawing/document.js';
import { expectedPixelSize, planProof, STOCKS } from '../proof/plan.js';
import { makeReceipt } from '../proof/receipt.js';
import { Camera } from '../view/camera.js';
import {
  encodeChunk,
  listChunks,
  physPayload,
  withPhysicalDensity
} from '../proof/png-phys.js';

test('whole drawing fits centered on a tall sheet', () => {
  const drawing = new Drawing(createSpecimen('exchange'));
  const camera = new Camera(drawing.paper);
  camera.resize(900, 600, 1);
  const plan = planProof(drawing, camera, { stock: 'portrait', scope: 'drawing', density: 4 }, null);
  assert.deepEqual(plan.crop, drawing.paper);
  assert.equal(plan.width, 800);
  assert.equal(plan.height, 1200);
  assert.ok(plan.marginY > 0 && plan.marginX === 0);
});

test('selected proof contains selected center and a clipped paper rectangle', () => {
  const drawing = new Drawing(createSpecimen('exchange'));
  const camera = new Camera(drawing.paper);
  const selected = drawing.index.get(drawing.specimen.primaryObject);
  const plan = planProof(drawing, camera, { stock: 'field', scope: 'object', density: 16 }, selected);
  assert.equal(plan.width, 4000);
  assert.equal(plan.bytes, plan.width * plan.height * 4);
  assert.ok(plan.crop.x <= selected.bounds.x);
  assert.equal(plan.requestedObject, selected.id);
  assert.equal(plan.reduced, true);
});

test('plan declares in-file physical density, lowered when the pixel cap binds', () => {
  const drawing = new Drawing(createSpecimen('exchange'));
  const camera = new Camera(drawing.paper);

  // 常规密度：pHYs 即所选 4 px/mm = 4000 px/m
  const regular = planProof(drawing, camera, { stock: 'field', scope: 'drawing', density: 4 }, null);
  assert.equal(regular.reduced, false);
  assert.equal(regular.effectiveDensity, 4);
  assert.deepEqual(regular.phys, { x: 4000, y: 4000, unit: 1 });

  // 16 px/mm 受 4000 px 单边上限约束，等比降到约 13.33 px/mm
  const capped = planProof(drawing, camera, { stock: 'field', scope: 'object', density: 16 }, null);
  assert.equal(capped.reduced, true);
  assert.ok(Math.abs(capped.effectiveDensity - 4000 / 300) < 1e-9);
  assert.equal(capped.phys.x, capped.phys.y);
  assert.equal(capped.phys.unit, 1);
  // 声明的实物尺寸仍等于所选纸面 300 × 200 mm
  assert.ok(Math.abs(capped.width / (capped.phys.x / 1000) - 300) < 0.05);
  assert.ok(Math.abs(capped.height / (capped.phys.y / 1000) - 200) < 0.05);

  // 复核侧推算的像素尺寸与出图计划完全一致
  const expected = expectedPixelSize(STOCKS[0], 16);
  assert.equal(expected.width, capped.width);
  assert.equal(expected.height, capped.height);
});

test('pHYs chunk is inserted after IHDR and survives a round trip', () => {
  // 构造最小合法 PNG 骨架（签名 + IHDR + IDAT 占位 + IEND）
  function skeleton() {
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = encodeChunk('IHDR', Uint8Array.from([
      0, 0, 2, 0, // 宽 512（0x0200）
      0, 0, 1, 128, // 高 400（0x0190）
      8, 6, 0, 0, 0 // 8 位 RGBA
    ]));
    const idat = encodeChunk('IDAT', new Uint8Array([1, 2, 3, 4]));
    const iend = encodeChunk('IEND', new Uint8Array(0));
    const out = new Uint8Array(signature.length + ihdr.length + idat.length + iend.length);
    let cursor = 0;
    for (const part of [signature, ihdr, idat, iend]) {
      out.set(part, cursor);
      cursor += part.length;
    }
    return out;
  }

  const phys = { x: 4000, y: 4000, unit: 1 };
  const declared = withPhysicalDensity(skeleton(), phys);
  const chunks = listChunks(declared);
  assert.deepEqual(chunks.map(chunk => chunk.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  const physChunk = chunks[1];
  const payload = physPayload(phys);
  // 载荷内容与请求的密度一致
  const body = declared.subarray(physChunk.start + 8, physChunk.start + 8 + 9);
  assert.deepEqual(Array.from(body), Array.from(payload));

  // 重复写入时替换旧 pHYs，不会产生重复分段
  const replaced = withPhysicalDensity(declared, { x: 13333, y: 13333, unit: 1 });
  const again = listChunks(replaced);
  assert.equal(again.filter(chunk => chunk.type === 'pHYs').length, 1);
  assert.deepEqual(again.map(chunk => chunk.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  const updated = again[1];
  assert.equal(new DataView(replaced.buffer).getUint32(updated.start + 8), 13333);
});

test('receipt records the in-file density and declared millimeters', () => {
  const drawing = new Drawing(createSpecimen('gallery'));
  const camera = new Camera(drawing.paper);
  const plan = planProof(drawing, camera, { stock: 'field', scope: 'drawing', density: 4 }, null);
  const result = { blob: new Blob(['png']), rasterWork: {
    objects: 1500,
    paintMs: 2,
    encodeWaitMs: 2,
    estimatedBytes: plan.bytes
  } };
  const receipt = makeReceipt(drawing.snapshot(), plan, result, null);
  assert.equal(receipt.image.name, 'press-gallery-r1-field.png');
  assert.equal(receipt.image.bytes, 3);
  assert.equal(receipt.image.physical.pxPerMmX, 4);
  assert.equal(receipt.image.physical.unit, 'meter');
  assert.deepEqual(receipt.image.physical.declaredMm, { width: 300, height: 200 });
  assert.equal(receipt.paper.reduced, false);
  assert.equal(receipt.paper.effectivePxPerMm, 4);
  assert.equal(receipt.ink.length, 4);
});
