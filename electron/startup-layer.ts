import type { NativeImage, Point } from 'electron';

// Windows 上把离屏的预乘 BGRA 直接交给系统合成。普通 BrowserWindow 绝不显示，
// 避免 DWM 为它补上矩形底色、边框或整窗投影。
export function createStartupLayer(center: Point) {
  // 只在主实例准备播放时载入。缺少本机模块也不能影响主界面启动。
  const koffi: typeof import('koffi') = require('koffi');
  const user = koffi.load('user32.dll');
  const gdi = koffi.load('gdi32.dll');
  const createWindow = user.func('void* __stdcall CreateWindowExW(uint32_t, str16, str16, uint32_t, int, int, int, int, void*, void*, void*, void*)');
  const update = user.func('int __stdcall UpdateLayeredWindow(void*, void*, void*, void*, void*, void*, uint32_t, void*, uint32_t)');
  const show = user.func('int __stdcall ShowWindow(void*, int)');
  const destroy = user.func('int __stdcall DestroyWindow(void*)');
  const createDC = gdi.func('void* __stdcall CreateCompatibleDC(void*)');
  const createDIB = gdi.func('void* __stdcall CreateDIBSection(void*, void*, uint32_t, _Out_ void**, void*, uint32_t)');
  const select = gdi.func('void* __stdcall SelectObject(void*, void*)');
  const deleteBitmap = gdi.func('int __stdcall DeleteObject(void*)');
  const deleteDC = gdi.func('int __stdcall DeleteDC(void*)');

  const WS_POPUP = 0x80000000;
  const WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x8000000, WS_EX_TOOLWINDOW = 0x80, WS_EX_TRANSPARENT = 0x20;
  const ULW_ALPHA = 2, SW_SHOWNOACTIVATE = 4;
  const origin = new Int32Array([0, 0]);
  const blend = Buffer.from([0, 0, 255, 1]); // AC_SRC_OVER，整窗不降透明度，逐像素使用 AC_SRC_ALPHA。

  function allocate(width: number, height: number) {
    const x = center.x - Math.floor(width / 2);
    const y = center.y - Math.floor(height / 2);
    const size = new Int32Array([width, height]);
    const style = WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT;
    const hwnd = createWindow(style, 'STATIC', null, WS_POPUP, x, y, width, height, null, null, null, null);
    // BITMAPINFOHEADER，负高度表示从上到下，1 个平面，每像素 32 位。
    const header = new Int32Array([40, width, -height, 1 | (32 << 16), 0, 0, 0, 0, 0, 0]);
    const bits: [bigint | null] = [null];
    const dc = hwnd && createDC(null);
    const bitmap = dc && createDIB(dc, header, 0, bits, null, 0);
    const original = bitmap && select(dc, bitmap);
    const close = () => {
      if (original) select(dc, original);
      if (bitmap) deleteBitmap(bitmap);
      if (dc) deleteDC(dc);
      if (hwnd) destroy(hwnd);
    };
    if (!original || !bits[0]) {
      close();
      throw new Error('Cannot create startup layer');
    }

    let visible = false;
    return {
      width, height, close,
      draw(pixels: Buffer) {
        koffi.encode(bits[0], 'uint8_t', pixels, pixels.length);
        if (!update(hwnd, null, null, size, dc, origin, 0, blend, ULW_ALPHA)) {
          throw new Error('Cannot update startup layer');
        }
        if (!visible) {
          show(hwnd, SW_SHOWNOACTIVATE);
          visible = true;
        }
      }
    };
  }

  let surface: ReturnType<typeof allocate> | undefined;
  const close = () => {
    surface?.close();
    surface = undefined;
  };
  return {
    close,
    paint(image: NativeImage) {
      const { width, height } = image.getSize();
      const pixels = image.getBitmap();
      const stride = width * 4;
      // 跳过空帧、无透明通道的白底帧。书脊正中应有颜色，四角必须透明。
      if (!width || !height || pixels.length !== stride * height ||
          !pixels[Math.floor(height / 2) * stride + Math.floor(width / 2) * 4 + 3] ||
          pixels[3] || pixels[stride - 1] || pixels[pixels.length - stride + 3] || pixels[pixels.length - 1]) return;

      // 分数缩放时实际像素尺寸可能与窗口 DIP 换算的尺寸相差数个像素。
      if (surface?.width !== width || surface.height !== height) {
        close();
        surface = allocate(width, height);
      }
      surface.draw(pixels);
    }
  };
}
