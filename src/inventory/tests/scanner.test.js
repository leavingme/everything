// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openScanner } from '../src/ui/scanner.js';

vi.mock('../src/ui/modal.js', () => ({
  openModal: ({ content, onClose }) => {
    const root = document.createElement('div');
    root.className = 'modal-root';
    root.append(content);
    document.body.append(root);
    return { close: () => { root.remove(); onClose?.(); } };
  },
}));

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
let stop, detect, getUserMedia;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  stop = vi.fn();
  detect = vi.fn().mockResolvedValue([]);
  getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('BarcodeDetector', class {
    static getSupportedFormats = async () => ['ean_13'];
    detect(...args) { return detect(...args); }
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('ignores a camera result that arrives after the scanner is closed', async () => {
  const result = deferred();
  detect.mockReturnValue(result.promise);
  const onCode = vi.fn();
  const scanner = openScanner({ onCode });
  await vi.advanceTimersByTimeAsync(250);
  expect(detect).toHaveBeenCalledTimes(1);
  scanner.close();
  result.resolve([{ rawValue: '1234567890123' }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(onCode).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not restart the camera timer when video playback resolves after close', async () => {
  const playback = deferred();
  HTMLMediaElement.prototype.play.mockReturnValue(playback.promise);
  const scanner = openScanner({ onCode: vi.fn() });
  await vi.advanceTimersByTimeAsync(0);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  scanner.close();
  playback.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(stop).toHaveBeenCalledTimes(1);
});

it('still delivers a live camera result and stops its stream after a single scan', async () => {
  detect.mockResolvedValue([{ rawValue: '1234567890123' }]);
  const onCode = vi.fn();
  openScanner({ onCode });
  await vi.advanceTimersByTimeAsync(250);
  expect(onCode).toHaveBeenCalledExactlyOnceWith('1234567890123');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('uses native Feishu scanning without BarcodeDetector and can scan again after cancellation', async () => {
  vi.resetModules();
  vi.stubEnv('VITE_INVENTORY_SHARED', '1');
  vi.stubGlobal('BarcodeDetector', undefined);
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 iPhone Feishu/7.0' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    appId: 'cli_test', timestamp: 123, nonceStr: 'nonce', signature: 'signature',
  })));
  const config = vi.fn(({ onSuccess }) => onSuccess());
  vi.stubGlobal('h5sdk', { ready: callback => callback(), config });
  const scanCode = vi.fn()
    .mockImplementationOnce(({ fail }) => fail({ errno: 1505002 }))
    .mockImplementation(({ success }) => success({ result: '0012345678905' }));
  vi.stubGlobal('tt', { scanCode });
  try {
    const { openScanner } = await import('../src/ui/scanner.js');
    const onCode = vi.fn();
    const scanner = openScanner({ onCode, continuous: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(onCode).not.toHaveBeenCalled();
    const button = [...document.querySelectorAll('button')].find(el => el.textContent === 'Open Feishu scanner');
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(onCode.mock.calls).toEqual([['0012345678905'], ['0012345678905']]);
    expect(scanCode).toHaveBeenCalledWith(expect.objectContaining({ scanType: ['barCode', 'qrCode'] }));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(config).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jsApiList: ['scanCode'] }));
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/feishu/scan-config', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ url: location.href.split('#')[0] }),
    }));
    scanner.close();
  } finally {
    vi.unstubAllEnvs();
  }
});
