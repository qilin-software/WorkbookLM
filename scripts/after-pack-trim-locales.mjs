// electron-builder afterPack hook: strip unused Chromium locale .pak files.
// The app UI is Chinese + English only, but Electron ships ~55 locales (~42 MB) by default.
// Keep zh-CN.pak (primary) + en-US.pak (Chromium fallback locale); delete every other .pak.
// Local and GitHub Actions builds both package Windows x64 with --win dir.
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = new Set(['zh-CN.pak', 'en-US.pak']);

export default async function afterPack(context) {
  if (context.electronPlatformName === 'win32') {
    // Koffi 的平台包是可选依赖。漏装时 npm ci 也可能成功，须在压缩前检查实际产物。
    const resources = join(context.appOutDir, 'resources');
    for (const file of [
      'icon/icon.ico', 'icon/icon.png',
      'app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
    ]) {
      const entry = statSync(join(resources, file), { throwIfNoEntry: false });
      if (!entry?.isFile() || !entry.size) throw new Error(`Missing WorkbookLM Windows x64 resource: ${file}`);
    }
  }
  const localesDir = join(context.appOutDir, 'locales');
  if (!existsSync(localesDir)) {
    console.warn(`[trim-locales] locales dir not found (${localesDir}); nothing to trim`);
    return;
  }
  let removed = 0;
  let freedBytes = 0;
  for (const entry of readdirSync(localesDir)) {
    if (!entry.endsWith('.pak') || KEEP.has(entry)) continue;
    const full = join(localesDir, entry);
    freedBytes += statSync(full).size;
    unlinkSync(full);
    removed += 1;
  }
  console.log(
    `[trim-locales] removed ${removed} unused locale(s), freed ${(freedBytes / 1048576).toFixed(1)} MB; kept ${[...KEEP].join(', ')}`
  );
}
