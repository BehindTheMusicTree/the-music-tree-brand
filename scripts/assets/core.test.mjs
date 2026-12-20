import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { checkSvg, inspect, validateFile, check, generate, renderFamily, loadCatalog } from './core.mjs';
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#09f"/></svg>');

test('reject incorrect format, dimensions, budget, broken/external SVG references and malformed XML', async () => {
  const entry = { path: 'marks/example/example.svg', maxBytes: 1000, budgetReason: 'Fixture baseline', metadata: await inspect(svg, 'source.svg') };
  await validateFile(entry, svg);
  await assert.rejects(validateFile({ ...entry, maxBytes: 1 }, svg), /budget exceeded/);
  await assert.rejects(validateFile({ ...entry, metadata: { ...entry.metadata, width: 16 } }, svg), /dimensions/);
  await assert.rejects(inspect(await sharp(svg).png().toBuffer(), 'wrong.jpg'), /format mismatch/);
  assert.throws(() => checkSvg('<svg xmlns="http://www.w3.org/2000/svg"><use href="#missing"/></svg>', 'bad'), /broken SVG reference/);
  assert.throws(() => checkSvg('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png"/></svg>', 'bad'), /external SVG reference/);
  assert.throws(() => checkSvg('<svg xmlns="http://www.w3.org/2000/svg"><path></svg>', 'bad'));
});

test('catalog fails for missing source, stale derivatives and undeclared assets', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'brand-test-'));
  try {
    for (const dir of ['marks/test', 'favicons/test', 'banners']) await mkdir(path.join(base, dir), { recursive: true });
    await writeFile(path.join(base, 'marks/test/source.svg'), svg);
    const family = { id: 'test', source: 'marks/test/source.svg', outputs: [{ path: 'favicons/test/icon.png', kind: 'png', size: 32 }] };
    const catalog = { families: [family], files: [{ path: family.source, role: 'source', maxBytes: svg.length, budgetReason: 'Fixture', metadata: await inspect(svg, 'source.svg') }] };
    await generate(catalog, base);
    const png = await readFile(path.join(base, family.outputs[0].path));
    catalog.files.push({ path: family.outputs[0].path, role: 'derived', maxBytes: png.length + 1000, budgetReason: 'Fixture', metadata: await inspect(png, 'icon.png') });
    await check(catalog, base);
    await rm(path.join(base, family.source));
    await assert.rejects(check(catalog, base), /ENOENT/);
    await writeFile(path.join(base, family.source), svg);
    const wrong = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ff0000' } }).png().toBuffer();
    await writeFile(path.join(base, family.outputs[0].path), wrong);
    await assert.rejects(check(catalog, base), /inconsistent derivative/);
    await generate(catalog, base);
    await writeFile(path.join(base, 'marks/test/extra.svg'), svg);
    await assert.rejects(check(catalog, base), /Uncatalogued/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('all approved families produce byte-identical successive generations', async () => {
  for (const family of (await loadCatalog()).families) {
    const first = await renderFamily(family); const second = await renderFamily(family);
    for (const [name, data] of first) assert.ok(data.equals(second.get(name)), name);
  }
});

test('home-screen PNGs are opaque black squares with the mark inside the safe area', async () => {
  const family = (await loadCatalog()).families.find(f => f.id === 'grow-the-music-tree');
  const rendered = await renderFamily(family);
  for (const size of [180, 192, 512]) {
    const { data, info } = await sharp(rendered.get(`favicons/grow-the-music-tree/home-${size}.png`)).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, size);
    assert.equal(info.channels, 3);
    const pixel = (x, y) => [0, 1, 2].map(c => data[(y * size + x) * 3 + c]);
    assert.deepEqual(pixel(0, 0), [0, 0, 0]);
    assert.deepEqual(pixel(size - 1, size - 1), [0, 0, 0]);
    let mark = 0, minX = size, minY = size, maxX = -1, maxY = -1;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > 0.4 * size) {
        assert.ok(pixel(x, y).every(v => v < 8), `pixel ${x},${y} outside the safe area`);
      } else if (pixel(x, y).some(v => v > 40)) {
        mark++;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
    assert.ok(mark > size * size * 0.05, `mark too small at ${size}`);
    const width = (maxX - minX + 1) / size, height = (maxY - minY + 1) / size;
    assert.ok(width > 0.74 && width < 0.8, `mark width ${width} at ${size}`);
    assert.ok(height > 0.74 && height < 0.8, `mark height ${height} at ${size}`);
    assert.ok(Math.abs((minX + maxX + 1) / 2 / size - 0.5) < 0.01, `mark not centred horizontally at ${size}`);
    assert.ok(Math.abs((minY + maxY + 1) / 2 / size - 0.5) < 0.01, `mark not centred vertically at ${size}`);
  }
});

test('Grow social card is a 1200x630 opaque PNG whose centred square crop keeps the whole mark', async () => {
  const family = (await loadCatalog()).families.find(f => f.id === 'grow-the-music-tree');
  const rendered = await renderFamily(family);
  const name = 'banners/grow-the-music-tree/grow-the-music-tree-banner-og.png';
  const { data, info } = await sharp(rendered.get(name)).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 1200);
  assert.equal(info.height, 630);
  assert.equal(info.channels, 3);
  const pixel = (x, y) => [0, 1, 2].map(c => data[(y * info.width + x) * 3 + c]);
  assert.deepEqual(pixel(0, 0), [0, 0, 0]);
  assert.deepEqual(pixel(1199, 629), [0, 0, 0]);
  const crop = { left: 285, top: 0, width: 630, height: 630 };
  const { data: c, info: ci } = await sharp(rendered.get(name)).extract(crop).raw().toBuffer({ resolveWithObject: true });
  let minX = ci.width, minY = ci.height, maxX = -1, maxY = -1;
  for (let y = 0; y < ci.height; y++) for (let x = 0; x < ci.width; x++) {
    const o = (y * ci.width + x) * 3;
    if (c[o] + c[o + 1] + c[o + 2] > 120) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  assert.ok(maxX > minX + 300 && maxY > minY + 300, `no mark found in the crop (${minX},${minY}-${maxX},${maxY})`);
  assert.ok(minX >= 70 && minY >= 70 && maxX <= ci.width - 71 && maxY <= ci.height - 71, `mark bounds ${minX},${minY}-${maxX},${maxY} crowd the crop edge`);
  assert.ok(Math.abs((minX + maxX) / 2 - ci.width / 2) <= 3 && Math.abs((minY + maxY) / 2 - ci.height / 2) <= 3, `mark is off-centre (${minX},${minY}-${maxX},${maxY})`);
});
