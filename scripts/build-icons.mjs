// 用 Electron 自带的 Chromium 渲染应用图标。16–24px 复用 favicon 的小尺寸母版。
//   resources/icon/icon.png  —— 512×512（electron-builder / 文档预览）
//   resources/icon/icon.ico  —— 16…256 多尺寸（窗口图标 + 便携 exe 图标）
// 用法：npm run build:icons。改了任一母版后重新运行并提交产物。
// 实现：隐藏窗口内把 SVG 按目标尺寸逐个画到 <canvas>（Chromium 会按目标尺寸重新光栅化，小图标依然锐利），
// 再把 PNG 数据传回主进程打包；不依赖 capturePage（隐藏窗口下可能永不出帧）。
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const iconDir = path.join(root, 'resources', 'icon');
const temp = path.join(root, 'temp');
const PNG_SIZE = 512;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

// Windows 上 Chromium 在进程退出前一直占用用户目录，交由启动它的 Node 进程清理。
function build(executable) {
  fs.mkdirSync(temp, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(temp, 'icon-build-'));
  try {
    const env = { ...process.env, TEMP: scratch, TMP: scratch, TMPDIR: scratch };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(executable, [fileURLToPath(import.meta.url), scratch], {
      env, stdio: 'inherit', windowsHide: true, timeout: 60_000
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    // 只清理本次 mkdtemp 创建的目录，拒绝跟随重定向到其他位置的路径。
    if (fs.realpathSync(scratch) === path.resolve(scratch) && path.dirname(scratch) === path.resolve(temp)) {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

/** ICO 容器：每个条目直接内嵌 PNG（Vista+ 支持，electron-builder 也按此解析）。 */
function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const directory = Buffer.alloc(16 * entries.length);
  let offset = header.length + directory.length;
  entries.forEach(({ size, png }, index) => {
    const at = index * 16;
    directory.writeUInt8(size >= 256 ? 0 : size, at);
    directory.writeUInt8(size >= 256 ? 0 : size, at + 1);
    directory.writeUInt8(0, at + 2);
    directory.writeUInt8(0, at + 3);
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)]);
}

/** 在渲染进程里把 SVG 画成各尺寸 PNG，返回 { size: base64 }。 */
async function rasterize(sizes) {
  const image = (id, file) => `<img id="${id}" src="data:image/svg+xml;base64,${fs.readFileSync(file).toString('base64')}">`;
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
    image('icon', path.join(iconDir, 'icon.svg')) +
    image('small', path.join(root, 'frontend', 'public', 'favicon.svg')) + '</body></html>';
  const win = new electron.BrowserWindow({
    width: 640,
    height: 640,
    show: false,
    webPreferences: { partition: 'build-icons', backgroundThrottling: false, sandbox: true }
  });
  try {
    console.error('[build-icons] window created, loading svg…');
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    console.error('[build-icons] page loaded, rasterizing…');
    return await win.webContents.executeJavaScript(`(async () => {
      for (const img of document.images) {
        // 隐藏窗口下 decode() 可能不回调，最多等 2s 后直接绘制
        await Promise.race([img.decode().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2000))]);
        if (!img.naturalWidth) throw new Error(img.id + ' svg failed to load');
      }
      const out = {};
      for (const size of ${JSON.stringify(sizes)}) {
        const img = document.getElementById(size <= 24 ? 'small' : 'icon');
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, size, size);
        out[size] = canvas.toDataURL('image/png').split(',')[1];
      }
      return out;
    })()`);
  } finally {
    win.destroy();
  }
}

async function renderIcons() {
  const rendered = await rasterize([PNG_SIZE, ...ICO_SIZES]);
  const pngOf = (size) => Buffer.from(rendered[size], 'base64');
  fs.writeFileSync(path.join(iconDir, 'icon.png'), pngOf(PNG_SIZE));
  fs.writeFileSync(path.join(iconDir, 'icon.ico'), buildIco(ICO_SIZES.map((size) => ({ size, png: pngOf(size) }))));
  console.log(`icons written: ${path.relative(root, iconDir)}/icon.png (${PNG_SIZE}), icon.ico (${ICO_SIZES.join('/')})`);
}

// 在 Node 中 electron 包提供可执行文件路径，在 Electron 主进程中提供 API。
if (typeof electron === 'string') {
  build(electron);
} else {
  const { app } = electron;
  const scratch = process.argv[2];
  if (!scratch || path.dirname(scratch) !== path.resolve(temp) || !/^icon-build-\w{6}$/.test(path.basename(scratch))) {
    throw new Error('Use npm run build:icons to create a temporary build directory.');
  }
  for (const name of ['userdata', 'cache', 'tmp']) fs.mkdirSync(path.join(scratch, name));
  app.setPath('userData', path.join(scratch, 'userdata'));
  app.setPath('sessionData', path.join(scratch, 'userdata'));
  app.setPath('cache', path.join(scratch, 'cache'));
  app.setPath('temp', path.join(scratch, 'tmp'));
  app.disableHardwareAcceleration();
  // ESM 主入口须先完成求值，不能在顶层等待 ready。
  app.whenReady().then(renderIcons).catch(error => {
    console.error('[build-icons] failed', error);
    process.exitCode = 1;
  }).finally(() => app.quit());
}
