import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
// 在内存中执行真实入口；不依赖 electron-dist，不生成发行产物。
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
}).outputText;
const source = compile('electron/main.ts');
const layerSource = compile('electron/startup-layer.ts');

// 主进程、过滤帧、窗口和位图的生命周期跑真实实现，只替换 Win32 函数。
function startupLayer(failure) {
  const actions = [];
  const native = {
    CreateWindowExW(styles, name, title, style, x, y, width, height) {
      actions.push({ styles, style, x, y, width, height });
      return 1n;
    },
    CreateCompatibleDC: () => 2n,
    CreateDIBSection(_dc, header, _format, bits) {
      if (failure === 'dib') return null;
      bits[0] = Buffer.alloc(-header[1] * header[2] * 4);
      return 3n;
    },
    SelectObject: () => 4n,
    UpdateLayeredWindow(_hwnd, _dst, _pos, size, _dc, _src, _key, blend, flags) {
      actions.push({ size: [...size], blend: [...blend], flags });
      return failure !== 'paint';
    },
    ShowWindow(_hwnd, show) { actions.push({ show }); },
    DeleteObject() { actions.push('bitmap'); },
    DeleteDC() { actions.push('dc'); },
    DestroyWindow() { actions.push('destroy'); }
  };
  const koffi = {
    load: () => ({ func: signature => native[signature.match(/__stdcall (\w+)\(/)[1]] }),
    encode: (bits, _type, pixels) => pixels.copy(bits)
  };
  const api = {};
  vm.runInNewContext(layerSource, { exports: api, Buffer, require() {
    if (failure === 'load') throw new Error('unavailable');
    return koffi;
  } });
  return { api, actions };
}

function paintSplash(win, kind = 'book', width = 192, height = 192) {
  const pixels = Buffer.alloc(width * height * 4, kind === 'white' ? 255 : 0);
  if (kind === 'book') pixels[4 * (Math.floor(height / 2) * width + Math.floor(width / 2)) + 3] = 255;
  win.webContents.emit('paint', {}, {}, { getSize: () => ({ width, height }), getBitmap: () => pixels });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function boot({ ownsLock = true, automaticUpdate = false, bootingUpdate = false, missingAnimation = false, layerFailure, platform = 'win32' } = {}) {
  const calls = [];
  const windows = [];
  const splashes = [];
  const layer = startupLayer(layerFailure);
  const timers = new Set();
  const handlers = new Map();
  const written = new Map();
  const saveDialog = { options: null, result: { canceled: true } };
  const quitDialog = { answer: 1, shown: [] };
  const ready = deferred();
  const backendReady = deferred();
  const warningClosed = deferred();
  const paths = { root: path.join(root, 'temp', 'mock-app'), config: path.join(root, 'temp', 'mock-app', 'config') };
  const handle = { baseUrl: 'http://127.0.0.1:54321' };
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false,
    requestSingleInstanceLock() { calls.push('lock'); return ownsLock; },
    whenReady() { calls.push('ready'); return ready.promise; },
    quit() { calls.push('quit'); app.emit('before-quit'); },
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.minimized = false;
      this.visible = options.show !== false;
      this.onTop = options?.alwaysOnTop === true;
      this.actions = [];
      this.sent = [];
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send: (channel, value) => this.sent.push([channel, value]) });
      if (options.transparent) {
        splashes.push(this);
        calls.push('splash');
      } else {
        windows.push(this);
        calls.push('window');
      }
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return this.minimized; }
    isVisible() { return this.visible; }
    restore() { this.actions.push('restore'); this.minimized = false; }
    show() { this.actions.push('show'); this.visible = true; }
    showInactive() { this.actions.push('showInactive'); this.visible = true; }
    setIgnoreMouseEvents(value) { this.ignoreMouse = value; }
    focus() { this.actions.push('focus'); this.focused = true; this.emit('focus'); }
    loadFile(file) {
      this.file = file;
      this.actions.push('load');
      if (missingAnimation && this.options.transparent) return Promise.reject(new Error('not found'));
      return Promise.resolve();
    }
    loadURL() { this.actions.push('load'); return Promise.resolve(); }
    hide() { this.actions.push('hide'); this.visible = false; this.emit('hide'); }
    maximize() { this.actions.push('maximize'); }
    isMaximized() { return false; }
    isFocused() { return this.focused === true; }
    isAlwaysOnTop() { return this.onTop; }
    setAlwaysOnTop(value) { this.actions.push(value ? 'fix' : 'unfix'); this.onTop = value; }
    blur() { this.focused = false; this.emit('blur'); }
    flashFrame(value) { if (value) this.actions.push('flash'); }
    getBounds() { return { x: 0, y: 0, width: this.options.width, height: this.options.height }; }
    getNormalBounds() { return { x: 100, y: 80, width: 980, height: 760 }; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (prevented) return;
      this.destroy();
    }
  }
  const modules = {
    electron: {
      app, BrowserWindow, ipcMain: { handle(channel, handler) { handlers.set(channel, handler); } }, net: {}, shell: {},
      screen: { dipToScreenPoint: ({ x, y }) => ({ x: x * 1.25, y: y * 1.25 }),
        getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
        getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
        getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
      session: { defaultSession: { webRequest: { onHeadersReceived() {}, onBeforeSendHeaders() {} } } },
      dialog: { showMessageBox() { calls.push('warning'); return warningClosed.promise; },
        showErrorBox() { calls.push('error'); },
        async showSaveDialog(_window, options) { saveDialog.options = options; return saveDialog.result; },
        showMessageBoxSync(_window, options) { quitDialog.shown.push(options); return quitDialog.answer; } },
    },
    'node:fs': { existsSync(file) { return written.has(file); }, readFileSync(file) { return written.get(file); },
      writeFileSync(file, content) { written.set(file, content); } },
    './startup-layer': layer.api,
    './paths': {
      setupPortablePaths() { calls.push('paths'); return paths; },
      getPortablePaths(rootPath) { assert.equal(rootPath, paths.root); return paths; },
      clearPortableTemp(value) { assert.equal(value, paths); calls.push('clear'); },
    },
    './java-bridge': {
      startBackend(value, signal) {
        assert.equal(value, paths);
        calls.push('backend');
        backendReady.signal = signal;
        return backendReady.promise;
      },
      stopBackend(value) { calls.push(['stop', value]); },
    },
    './update-host': {
      PortableUpdateHost: class {
        bootingUpdate = bootingUpdate;
        awaitingBoot = bootingUpdate;
        failBoot() { calls.push('failBoot'); }
        updater = { getState: () => ({ settings: { automaticUpdate } }), setStartupBusy() {}, startup: async () => false };
        async recoverIfNeeded() { return false; }
        backendReady() {}
        backendUnavailable() {}
        dispose() {}
      },
    },
  };
  vm.runInNewContext(source, {
    exports: {}, __dirname: path.join(root, 'electron'),
    require(id) { return modules[id] ?? require(id); },
    process: { platform, env: {} },
    console: { error() {} }, URL, AbortController,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  }, { filename: 'electron/main.ts' });
  // 模拟渲染进程调用：sender 即发起窗口，来源页面按受信入口处理。
  const entryUrl = new URL('../frontend/dist/index.html', import.meta.url).href;
  const invoke = (channel, sender, ...args) => handlers.get(channel)({ sender: sender.webContents, senderFrame: { url: entryUrl + '#/x' } }, ...args);
  const firstScreen = () => {
    windows[0].emit('ready-to-show');
    invoke('app:first-screen', windows[0]);
  };
  return { app, calls, windows, splashes, layer: layer.actions, timers, firstScreen, ready, backendReady, warningClosed, handle, invoke, written, quitDialog, saveDialog };
}

async function launch() {
  const harness = boot();
  harness.ready.resolve();
  await flush();
  harness.backendReady.resolve(harness.handle);
  await flush();
  assert.equal(harness.windows.length, 1);
  harness.firstScreen();
  return harness;
}

test('JSON 导出使用独立文件类型，取消不写入，确认后直接保存原文', async () => {
  const h = await launch();
  const content = JSON.stringify({ questions: [{ type: 'fill', stem: '计算 2 + 2', answer: '4' }] });
  const request = { format: 'json', suggestedName: '题库.json', content, html: '' };
  const save = () => h.invoke('export:save', h.windows[0], request);
  assert.equal((await save()).canceled, true);
  assert.equal(h.saveDialog.options.defaultPath, request.suggestedName);
  assert.equal(h.saveDialog.options.filters[0].name, 'JSON');
  assert.deepEqual([...h.saveDialog.options.filters[0].extensions], ['json']);
  assert.equal(h.written.has(request.suggestedName), false);
  h.saveDialog.result = { canceled: false, filePath: request.suggestedName };
  assert.equal((await save()).canceled, false);
  assert.equal(h.written.get(request.suggestedName), content);
  assert.equal(h.windows.length, 1);
});

test('便携路径先于锁，只有主实例在 ready 后启动一次后端', async () => {
  const h = boot();
  assert.deepEqual(h.calls, ['paths', 'lock', 'ready']);
  h.ready.resolve();
  await flush();
  assert.deepEqual(h.calls, ['paths', 'lock', 'ready', 'splash', 'backend']);
  h.backendReady.resolve(h.handle);
  await flush();
  assert.equal(h.windows.length, 1);
});

test('透明启动页不抢焦点，主窗口绘制与首屏通知任一先到都能立即交接', async () => {
  for (const paintFirst of [true, false]) {
    const h = boot();
    h.ready.resolve();
    await flush();
    const [splash] = h.splashes;
    assert.equal(splash.file, path.join(root, 'resources', 'icon', 'startup.html'));
    assert.equal(splash.options.webPreferences.preload, undefined);
    assert.equal(splash.options.webPreferences.sandbox, true);
    assert.equal(splash.options.focusable, false);
    assert.equal(splash.options.hasShadow, false);
    assert.equal(splash.options.frame, false);
    assert.equal(splash.options.backgroundColor, '#00000000');
    assert.equal(splash.options.webPreferences.offscreen, true);
    assert.ok(splash.options.skipTaskbar && !splash.isVisible());
    splash.emit('ready-to-show');
    assert.deepEqual(splash.actions, ['load']);
    paintSplash(splash, 'empty');
    paintSplash(splash, 'white');
    assert.deepEqual(h.layer, []);
    paintSplash(splash, 'book', 240, 243);
    paintSplash(splash, 'white', 240, 243);
    paintSplash(splash, 'book', 240, 243);
    // 鼠标穿透，无焦点，无任务栏图标，首个透明帧提交之后才显示，逐像素透明。
    const update = { size: [240, 243], blend: [0, 0, 255, 1], flags: 2 };
    assert.deepEqual(h.layer, [
      { styles: 0x080800a0, style: 0x80000000, x: 0, y: -1, width: 240, height: 243 },
      update, { show: 4 }, update
    ]);
    h.backendReady.resolve(h.handle);
    await flush();
    const [main] = h.windows;
    const paint = () => main.emit('ready-to-show');
    const render = () => h.invoke('app:first-screen', main);
    assert.equal(h.invoke('app:first-screen', splash), false);
    if (paintFirst) paint();
    let acknowledged = false;
    const shown = render().then(first => { acknowledged = first; });
    if (!paintFirst) {
      await flush();
      assert.equal(acknowledged, false);
      assert.ok(!splash.isVisible() && !main.isVisible());
      paint();
    }
    await shown;
    assert.equal(acknowledged, true);
    assert.equal(main.isVisible(), true);
    assert.equal(splash.isDestroyed(), true);
    paintSplash(splash);
    assert.deepEqual(h.layer.slice(4), ['bitmap', 'dc', 'destroy']);
    assert.equal(h.timers.size, 0);
    assert.equal(render(), false);
    assert.deepEqual(main.actions, ['load', 'show']);
  }
});

test('Windows 启动层初始化或绘制失败会释放资源，主界面照常显示，绝不退回方窗', async () => {
  for (const layerFailure of ['load', 'dib', 'paint']) {
    const h = boot({ layerFailure });
    h.ready.resolve();
    await flush();
    const [splash] = h.splashes;
    paintSplash(splash);
    assert.ok(splash.isDestroyed() && !splash.isVisible());
    assert.equal(h.layer.some(action => action.show), false);
    if (layerFailure !== 'load') assert.deepEqual(h.layer.slice(-2), ['dc', 'destroy']);
    h.backendReady.resolve(h.handle);
    await flush();
    h.firstScreen();
    assert.ok(h.windows[0].isVisible());
  }
});

test('启动中 DPI 改变时释放旧位图，退出时关闭最后一层', async () => {
  const h = boot();
  h.ready.resolve();
  await flush();
  const [splash] = h.splashes;
  paintSplash(splash);
  paintSplash(splash, 'book', 384, 384);
  assert.deepEqual(h.layer.slice(3, 6), ['bitmap', 'dc', 'destroy']);
  assert.deepEqual(h.layer[7].size, [384, 384]);
  h.app.quit();
  assert.deepEqual(h.layer.slice(9), ['bitmap', 'dc', 'destroy']);
});

test('非 Windows 启动页保留透明窗口，不加载 Win32 模块', async () => {
  const h = boot({ platform: 'linux', layerFailure: 'load' });
  h.ready.resolve();
  await flush();
  const [splash] = h.splashes;
  splash.emit('ready-to-show');
  assert.deepEqual(splash.actions, ['load', 'showInactive']);
  assert.ok(splash.ignoreMouse);
  h.app.quit();
  assert.equal(splash.isDestroyed(), true);
});

test('主窗口先就绪、启动文件缺失或首屏通知缺失都不会卡住或重新弹出动画', async () => {
  for (const missingAnimation of [true, false]) {
    const h = boot({ missingAnimation });
    h.ready.resolve();
    await flush();
    const [splash] = h.splashes;
    if (missingAnimation) {
      assert.equal(splash.isDestroyed(), true);
      h.app.emit('window-all-closed');
    }
    h.backendReady.resolve(h.handle);
    await flush();
    if (missingAnimation) h.firstScreen();
    else for (const timeout of h.timers) timeout();
    splash.emit('ready-to-show');
    assert.equal(splash.isDestroyed(), true);
    assert.equal(splash.isVisible(), false);
    assert.equal(h.windows[0].isVisible(), true);
    assert.equal(h.invoke('app:first-screen', h.windows[0]), false);
    assert.equal(h.calls.includes('quit'), false);
  }
});

test('启动时退出会中断后端等待，迟到的结果不会重新打开窗口或弹出告警', async () => {
  for (const automaticUpdate of [true, false]) {
    const h = boot({ automaticUpdate });
    h.ready.resolve();
    await flush();
    const [splash] = h.splashes;
    splash.emit('ready-to-show');
    h.windows[0]?.close();
    h.app.quit();
    assert.equal(h.backendReady.signal.aborted, true);
    assert.equal(splash.isDestroyed(), true);
    h.backendReady.reject(new Error('cancelled'));
    await flush();
    assert.equal(h.windows.length, automaticUpdate ? 1 : 0);
    assert.equal(h.calls.includes('warning'), false);
  }
});

test('仅主框架加载失败退出启动页，更新后的首次启动沿用原有失败反馈', async () => {
  for (const bootingUpdate of [true, false]) {
    const h = boot({ bootingUpdate, automaticUpdate: true });
    h.ready.resolve();
    await flush();
    const contents = h.windows[0].webContents;
    contents.emit('did-fail-load', {}, -2, 'iframe', '', false);
    contents.emit('did-fail-load', {}, -3, 'aborted', '', true);
    assert.equal(h.calls.includes('quit'), false);
    contents.emit('did-fail-load', {}, -6, 'missing', '', true);
    assert.equal(h.splashes[0].isDestroyed(), true);
    assert.ok(h.calls.includes(bootingUpdate ? 'failBoot' : 'error'));
    assert.ok(h.calls.includes('quit'));
  }
});

test('启动更新期间提前打开的窗口等待真实后端端口，不缓存备用地址', async () => {
  const h = boot({ automaticUpdate: true });
  h.ready.resolve();
  await flush();
  assert.equal(h.windows.length, 1);
  h.firstScreen();
  assert.equal(h.windows[0].isVisible(), true, '更新界面允许在后端就绪前显示');
  assert.equal(h.splashes[0].isDestroyed(), true);
  let settled = false;
  const baseUrl = h.invoke('backend:get-base-url', h.windows[0]).then(value => { settled = true; return value; });
  await flush();
  assert.equal(settled, false, '后端就绪前不返回备用端口');
  h.backendReady.resolve(h.handle);
  assert.equal(await baseUrl, h.handle.baseUrl);
  assert.equal(await h.invoke('backend:get-base-url', h.windows[0]), h.handle.baseUrl);
});

test('后端启动失败也结束地址等待，不让提前发起的请求永久挂起', async () => {
  const h = boot({ automaticUpdate: true });
  h.ready.resolve();
  await flush();
  const baseUrl = h.invoke('backend:get-base-url', h.windows[0]);
  h.backendReady.reject(new Error('startup failed'));
  assert.equal(await baseUrl, 'http://127.0.0.1:18080');
  h.warningClosed.resolve({ response: 0 });
  await flush();
});

test('未获锁的实例只退出，不启动后端/窗口，也不清理主实例资源', async () => {
  const h = boot({ ownsLock: false });
  h.ready.resolve();
  h.backendReady.resolve(h.handle);
  await flush();
  h.app.emit('before-quit');
  h.app.emit('second-instance');
  assert.deepEqual(h.calls, ['paths', 'lock', 'quit']);
  assert.equal(h.windows.length, 0);
});

test('重复启动恢复最小化窗口并聚焦，不重建窗口或后端', async () => {
  const h = await launch();
  const window = h.windows[0];
  window.actions = [];
  window.minimized = true;
  h.app.emit('second-instance');
  assert.deepEqual(window.actions, ['restore', 'focus']);
  assert.equal(h.windows.length, 1);
  assert.equal(h.calls.filter(call => call === 'backend').length, 1);
});

test('隐藏窗口会显示并聚焦，已显示窗口只聚焦', async () => {
  const h = await launch();
  const window = h.windows[0];
  window.actions = [];
  window.visible = false;
  h.app.emit('second-instance');
  h.app.emit('second-instance');
  assert.deepEqual(window.actions, ['show', 'focus', 'focus']);
  assert.equal(h.windows.length, 1);
});

test('后端启动期间重复启动，待主窗口首屏就绪后兑现唤起请求', async () => {
  const h = boot();
  h.ready.resolve();
  await flush();
  h.app.emit('second-instance');
  h.app.emit('second-instance');
  assert.equal(h.windows.length, 0);
  h.backendReady.resolve(h.handle);
  await flush();
  assert.equal(h.windows.length, 1);
  h.app.emit('second-instance');
  assert.deepEqual(h.windows[0].actions, ['load']);
  h.firstScreen();
  assert.deepEqual(h.windows[0].actions, ['load', 'show', 'focus']);
  assert.equal(h.calls.filter(call => call === 'backend').length, 1);
});

test('后端启动失败的提示关闭后仍打开并唤起唯一主窗口', async () => {
  const h = boot();
  h.ready.resolve();
  await flush();
  h.backendReady.reject(new Error('startup failed'));
  await flush();
  assert.ok(h.calls.includes('warning'));
  assert.equal(h.splashes[0].isDestroyed(), true);
  h.app.emit('window-all-closed');
  assert.equal(h.calls.includes('quit'), false);
  h.app.emit('second-instance');
  h.warningClosed.resolve({ response: 0 });
  await flush();
  assert.equal(h.windows.length, 1);
  h.firstScreen();
  assert.deepEqual(h.windows[0].actions, ['load', 'show', 'focus']);
});

test('窗口关闭后不再操作已销毁对象，主实例退出仍回收自己的资源', async () => {
  const h = await launch();
  const window = h.windows[0];
  window.close();
  window.actions = [];
  h.app.emit('second-instance');
  assert.deepEqual(window.actions, []);
  h.app.emit('window-all-closed');
  assert.deepEqual(h.calls.slice(-3), ['quit', ['stop', h.handle], 'clear']);
});

test('AI 助手是唯一的独立窗口：重复打开只唤回，关闭只是收起，任务状态保留', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:open', main);
  assert.equal(h.windows.length, 2);
  const assistant = h.windows[1];
  assert.equal(assistant.options.title, 'AI 助手');
  assert.equal(assistant.options.show, false);
  assert.equal(assistant.options.alwaysOnTop, false, '默认不固定');
  assert.deepEqual([assistant.options.minWidth, assistant.options.minHeight], [420, 520]);
  assert.equal(assistant.options.webPreferences.sandbox, true);
  assert.equal(assistant.options.webPreferences.backgroundThrottling, false);
  // 首次打开落在主窗口所在显示器内
  assert.ok(assistant.options.x >= 0 && assistant.options.x + assistant.options.width <= 1920);
  assistant.emit('ready-to-show');
  assert.deepEqual(assistant.actions, ['load', 'show', 'focus']);

  assistant.close();
  assert.equal(assistant.isDestroyed(), false, '关闭只是收起');
  assert.equal(assistant.visible, false);
  assert.equal((await h.invoke('assistant:get-state', main)).visible, false);
  assert.equal(main.sent.at(-1)[0], 'assistant:state');

  await h.invoke('assistant:open', main);
  assert.equal(h.windows.length, 2, '再次打开复用同一个窗口');
  assert.equal(assistant.visible, true);
  assert.equal(assistant.sent.at(-1)[0], 'assistant:activated');
  assert.equal(h.calls.filter(call => call === 'backend').length, 1);
});

test('窗口位置保存到便携配置目录', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:open', main);
  h.windows[1].close();
  const [file, content] = [...h.written.entries()][0];
  assert.ok(file.split(path.sep).join('/').endsWith('temp/mock-app/config/assistant-window.json'), file);
  assert.deepEqual(JSON.parse(content), { x: 100, y: 80, width: 980, height: 760, maximized: false, fixed: false });
});

test('固定：助手浮在其他窗口之上，状态通知两个窗口并随窗口偏好记住', async () => {
  const h = await launch();
  const main = h.windows[0];
  // 窗口还没创建时设置固定不做任何事
  await h.invoke('assistant:set-fixed', main, true);
  assert.equal(h.windows.length, 1);
  await h.invoke('assistant:open', main);
  const assistant = h.windows[1];
  assistant.emit('ready-to-show');
  assert.equal((await h.invoke('assistant:get-state', main)).fixed, false);

  await h.invoke('assistant:set-fixed', assistant, true);
  assert.equal(assistant.isAlwaysOnTop(), true);
  assert.equal(JSON.stringify(main.sent.at(-1)), JSON.stringify(['assistant:state', { visible: true, running: 0, pending: 0, fixed: true }]));
  assert.equal(assistant.sent.at(-1)[0], 'assistant:state');
  const saved = () => JSON.parse([...h.written.values()][0]);
  assert.equal(saved().fixed, true);

  // 固定的窗口一直在最前：主窗口入口把它收起，而不是再聚焦一次
  assistant.blur();
  await new Promise(resolve => setTimeout(resolve, 800));
  await h.invoke('assistant:toggle', main);
  assert.equal(assistant.visible, false, '固定时点击入口是收起');
  await h.invoke('assistant:toggle', main);
  assert.equal(assistant.visible, true);
  assert.equal(assistant.isAlwaysOnTop(), true, '收起再打开仍保持固定');

  // 只接受布尔值；取消后恢复普通层级
  await h.invoke('assistant:set-fixed', assistant, 'yes');
  assert.equal(assistant.isAlwaysOnTop(), false);
  assert.equal(saved().fixed, false);
  assert.equal((await h.invoke('assistant:get-state', main)).fixed, false);
});

test('上次固定的助手窗口重新创建时仍然固定；偏好文件缺字段或损坏按不固定处理', async () => {
  const file = path.join(root, 'temp', 'mock-app', 'config', 'assistant-window.json');
  for (const [content, expected] of [
    [JSON.stringify({ x: 100, y: 80, width: 980, height: 760, maximized: false, fixed: true }), true],
    [JSON.stringify({ x: 100, y: 80, width: 980, height: 760, maximized: false }), false],
    [JSON.stringify({ x: 100, y: 80, width: 980, height: 760, fixed: 'true' }), false],
    ['{ not json', false],
  ]) {
    const h = await launch();
    h.written.set(file, content);
    await h.invoke('assistant:open', h.windows[0]);
    assert.equal(h.windows[1].options.alwaysOnTop, expected, content);
  }
});

test('入口切换：助手在前台时收起，在后台、最小化或已收起时唤到前台', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:toggle', main);
  assert.equal(h.windows.length, 2, '尚未打开时创建窗口');
  const assistant = h.windows[1];
  assistant.emit('ready-to-show');
  assert.equal(assistant.focused, true);

  // 点击主窗口入口会先让助手失去焦点：刚失焦仍按「在前台」处理，收起它。
  assistant.blur();
  await h.invoke('assistant:toggle', main);
  assert.equal(assistant.visible, false, '在前台时点击入口是收起');
  assert.equal(assistant.isDestroyed(), false);

  await h.invoke('assistant:toggle', main);
  assert.equal(assistant.visible, true, '已收起时点击入口是唤起');
  assert.equal(assistant.focused, true);

  // 助手早已在后台（被主窗口盖住）：点击入口把它切到前台，而不是收起。
  assistant.blur();
  await new Promise(resolve => setTimeout(resolve, 800));
  const before = assistant.actions.length;
  await h.invoke('assistant:toggle', main);
  assert.equal(assistant.visible, true);
  assert.deepEqual(assistant.actions.slice(before), ['focus']);

  assistant.blur();
  await new Promise(resolve => setTimeout(resolve, 800));
  assistant.minimized = true;
  await h.invoke('assistant:toggle', main);
  assert.deepEqual(assistant.actions.slice(-2), ['restore', 'focus'], '最小化时还原并聚焦');
  assert.equal(h.windows.length, 2);
});

test('跨窗口消息只转发约定类型且只发给另一个窗口', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:open', main);
  const assistant = h.windows[1];
  await h.invoke('bus:publish', assistant, { type: 'navigate', route: '/notebooks?pageId=3' });
  assert.deepEqual(main.sent.at(-1), ['bus:message', { type: 'navigate', route: '/notebooks?pageId=3' }]);
  const before = assistant.sent.length;
  await h.invoke('bus:publish', main, { type: 'page-context', context: { kind: 'note', title: '导数', markdown: '' } });
  assert.equal(assistant.sent.length, before + 1);
  assert.equal(assistant.sent.at(-1)[1].type, 'page-context');
  const mainCount = main.sent.length;
  await h.invoke('bus:publish', assistant, { type: 'run-shell', command: 'x' });
  await h.invoke('bus:publish', assistant, null);
  await h.invoke('bus:publish', main, { type: 'assistant-activity', running: 9, pending: 9 });
  assert.equal(main.sent.length, mainCount, '未知类型与伪造的运行计数都不转发');
  assert.equal((await h.invoke('assistant:get-state', main)).running, 0);
});

test('仍有回复或待发时关闭主窗口先确认；确认后两个窗口一起退出', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:open', main);
  const assistant = h.windows[1];
  assistant.emit('ready-to-show');
  await h.invoke('bus:publish', assistant, { type: 'assistant-activity', running: 2, pending: 1 });
  // 状态对象来自沙箱上下文，按序列化后的值比较。
  assert.equal(JSON.stringify(main.sent.at(-1)), JSON.stringify(['assistant:state', { visible: true, running: 2, pending: 1, fixed: false }]));

  h.quitDialog.answer = 0;
  main.close();
  assert.equal(main.isDestroyed(), false, '取消后应用继续运行');
  assert.equal(h.quitDialog.shown[0].message, '仍有 2 个会话正在回复');
  assert.equal(h.quitDialog.shown[0].buttons.join('|'), '取消|退出应用');

  h.quitDialog.answer = 1;
  main.close();
  assert.equal(main.isDestroyed(), true);
  assert.equal(assistant.isDestroyed(), true, '助手窗口不单独留下');
});

test('没有任务时关闭主窗口不询问；助手窗口随之关闭', async () => {
  const h = await launch();
  const main = h.windows[0];
  await h.invoke('assistant:open', main);
  h.windows[1].close();
  main.close();
  assert.equal(h.quitDialog.shown.length, 0);
  assert.equal(h.windows[1].isDestroyed(), true);
});

test('主窗口最小尺寸允许缩放到半屏（覆盖 1280/1366/1440/1536/1920 半屏分屏）', async () => {
  const h = await launch();
  const main = h.windows[0];
  assert.ok(main.options.minWidth <= 640, `minWidth 应 <= 640 以适配半屏分屏，实际 ${main.options.minWidth}`);
  assert.ok(main.options.minHeight <= 540, `minHeight 应 <= 540，实际 ${main.options.minHeight}`);
});
