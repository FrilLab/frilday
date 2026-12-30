import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const native = (file: string) => readFileSync(resolve(import.meta.dir, '../src-tauri', file));
const config = JSON.parse(native('tauri.conf.json').toString());
const { bundle } = config;

test('Windows app, setup and uninstall use the multi-resolution FrilDay icon', () => {
  const file = 'icons/icon.ico';
  expect(bundle.icon).toContain(file);
  expect(bundle.windows.nsis.installerIcon).toBe(file);
  expect(bundle.windows.nsis.uninstallerIcon).toBe(file);
  const ico = native(file);
  expect(ico.readUInt32LE(0)).toBe(65536);
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const size = ico[entry] || 256;
    expect(ico[entry + 1] || 256).toBe(size);
    const start = ico.readUInt32LE(entry + 12);
    expect(start + ico.readUInt32LE(entry + 8)).toBeLessThanOrEqual(ico.length);
    expect(ico.readUInt32BE(start + 16)).toBe(size);
    sizes.push(size);
  }
  expect(sizes).toEqual(expect.arrayContaining([16, 24, 32, 48, 64, 256]));
});

test('macOS bundles a full-size ICNS and a separate menu bar template', () => {
  expect(bundle.icon).toContain('icons/icon.icns');
  const icon = native('icons/icon.icns');
  expect(icon.toString('ascii', 0, 4)).toBe('icns');
  expect(icon.readUInt32BE(4)).toBe(icon.length);
  const sizes = [];
  for (let pos = 8; pos < icon.length;) {
    const length = icon.readUInt32BE(pos + 4);
    expect(length).toBeGreaterThan(8);
    expect(pos + length).toBeLessThanOrEqual(icon.length);
    if (icon.readUInt32BE(pos + 8) === 0x89504e47) sizes.push(icon.readUInt32BE(pos + 24));
    pos += length;
  }
  expect(sizes).toEqual(expect.arrayContaining([32, 64, 128, 256, 512, 1024]));
  const tray = native('icons/tray-icon.png');
  expect([tray.readUInt32BE(16), tray.readUInt32BE(20), tray[25]]).toEqual([36, 36, 6]);
});

test('Linux launchers have a category and square icons for common display scales', () => {
  expect(bundle.category).toBe('Productivity');
  const sizes = bundle.icon.filter((file: string) => file.endsWith('.png')).map((file: string) => {
    const png = native(file);
    expect(png.readUInt32BE(16)).toBe(png.readUInt32BE(20));
    return png.readUInt32BE(16);
  });
  expect(sizes).toEqual(expect.arrayContaining([32, 48, 64, 128, 256, 512]));
  // Tauri adds a scale suffix to @2x PNGs, leaving the normal 256px slot empty.
  expect(bundle.icon).toContain('icons/256x256.png');
  for (const target of [bundle.linux.deb, bundle.linux.appimage]) {
    const svg = target.files['/usr/share/icons/hicolor/scalable/apps/frilday-desktop.svg'];
    expect(native(svg).toString()).toContain('<title>FrilDay</title>');
  }
});
