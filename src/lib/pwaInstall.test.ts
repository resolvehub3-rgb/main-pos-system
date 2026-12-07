import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  detectDeviceCategory,
  detectInstallPlatform,
  detectNavigatorOs,
  detectUserOs,
  getOsDisplayName,
  isWindowsOs,
  MOBILE_INSTALL_GUIDES,
  PLATFORM_INSTALL_GUIDES,
  resolvePwaInstallState,
} from './pwaInstall.ts';

test('resolvePwaInstallState returns installed when running in standalone mode', () => {
  assert.equal(
    resolvePwaInstallState({
      isStandalone: true,
      isInstalledConfirmed: false,
      hasDeferredPrompt: false,
    }),
    'installed',
  );
  assert.equal(
    resolvePwaInstallState({
      isStandalone: true,
      isInstalledConfirmed: false,
      hasDeferredPrompt: true,
    }),
    'installed',
  );
});

test('resolvePwaInstallState returns installable when beforeinstallprompt is captured', () => {
  assert.equal(
    resolvePwaInstallState({
      isStandalone: false,
      isInstalledConfirmed: false,
      hasDeferredPrompt: true,
    }),
    'installable',
  );
  // A fresh beforeinstallprompt proves the app is not currently installed
  // (e.g. user uninstalled it since last visit).
  assert.equal(
    resolvePwaInstallState({
      isStandalone: false,
      isInstalledConfirmed: true,
      hasDeferredPrompt: true,
    }),
    'installable',
  );
});

test('resolvePwaInstallState returns installed when appinstalled or related app confirmed', () => {
  assert.equal(
    resolvePwaInstallState({
      isStandalone: false,
      isInstalledConfirmed: true,
      hasDeferredPrompt: false,
    }),
    'installed',
  );
});

test('resolvePwaInstallState returns unsupported when neither installed nor promptable', () => {
  assert.equal(
    resolvePwaInstallState({
      isStandalone: false,
      isInstalledConfirmed: false,
      hasDeferredPrompt: false,
    }),
    'unsupported',
  );
});

test('detectInstallPlatform identifies Windows Chrome, Windows Edge, Android Chrome, and iOS Safari', () => {
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    ),
    'chrome-windows',
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0',
    ),
    'edge-windows',
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
    ),
    'chrome-android',
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
    ),
    'safari-ios',
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
    ),
    'safari-ios',
  );
});

test('PLATFORM_INSTALL_GUIDES covers all four required platforms with actionable steps', () => {
  const ids = PLATFORM_INSTALL_GUIDES.map((g) => g.id);
  assert.deepEqual(ids, [
    'chrome-windows',
    'edge-windows',
    'chrome-android',
    'safari-ios',
  ]);
  for (const guide of PLATFORM_INSTALL_GUIDES) {
    assert.ok(guide.steps.length >= 3, `${guide.label} has clear steps`);
  }
});

test('detectDeviceCategory classifies desktop vs mobile accurately including iPadOS desktop-mode', () => {
  assert.equal(
    detectDeviceCategory(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    ),
    'desktop',
  );
  assert.equal(
    detectDeviceCategory(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      0,
    ),
    'desktop',
  );
  assert.equal(
    detectDeviceCategory(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      5,
    ),
    'mobile',
  );
  assert.equal(
    detectDeviceCategory(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    ),
    'mobile',
  );
  assert.equal(
    detectDeviceCategory(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) Mobile/15E148 Safari/604.1',
    ),
    'mobile',
  );
});

test('MOBILE_INSTALL_GUIDES includes only Android Chrome and iOS Safari', () => {
  assert.deepEqual(
    MOBILE_INSTALL_GUIDES.map((g) => g.id),
    ['chrome-android', 'safari-ios'],
  );
});

test('detectUserOs and isWindowsOs distinguish Windows, macOS, Linux/ChromeOS, Android, iOS/iPadOS, and unknown', () => {
  const winUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36';
  assert.equal(detectUserOs(winUa), 'windows');
  assert.equal(isWindowsOs(winUa), true);
  assert.equal(isWindowsOs('', 'Win32'), true);

  const macUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  assert.equal(detectUserOs(macUa, 'MacIntel', 0), 'macos');
  assert.equal(isWindowsOs(macUa, 'MacIntel', 0), false);

  // iPadOS requesting desktop site sends Macintosh UA + multi-touch points > 1
  assert.equal(detectUserOs(macUa, 'MacIntel', 5), 'ios');
  assert.equal(isWindowsOs(macUa, 'MacIntel', 5), false);

  const androidUa =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/128.0.0.0 Mobile Safari/537.36';
  assert.equal(detectUserOs(androidUa, 'Linux armv8l', 5), 'android');
  assert.equal(isWindowsOs(androidUa), false);

  const linuxUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36';
  assert.equal(detectUserOs(linuxUa, 'Linux x86_64'), 'linux');
  assert.equal(isWindowsOs(linuxUa), false);

  const crosUa = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36';
  assert.equal(detectUserOs(crosUa), 'linux');

  assert.equal(detectUserOs(''), 'unknown');
  assert.equal(isWindowsOs(''), false);
});

test('detectNavigatorOs prioritizes userAgentData.platform and getOsDisplayName formats labels cleanly', () => {
  assert.equal(
    detectNavigatorOs({
      userAgent: 'Mozilla/5.0',
      userAgentData: { platform: 'Windows' },
    }),
    'windows',
  );
  assert.equal(
    detectNavigatorOs({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      platform: 'Linux x86_64',
    }),
    'linux',
  );
  assert.equal(detectNavigatorOs(null), 'unknown');
  assert.equal(getOsDisplayName('windows'), 'Windows PC');
  assert.equal(getOsDisplayName('macos'), 'macOS');
  assert.equal(getOsDisplayName('ios'), 'iPhone / iPad');
  assert.equal(getOsDisplayName('unknown'), 'this device');
});
