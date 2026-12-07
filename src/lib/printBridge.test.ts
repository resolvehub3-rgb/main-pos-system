import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBridge,
  isDesktopApp,
  listBridgePrinters,
  openCashDrawer,
  sendTestPage,
  shouldOpenDrawerForSale,
} from './printBridge.ts';

test('shouldOpenDrawerForSale pops drawer for cash sales when enabled', () => {
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'cash', payment_details: { cash_tendered: 50, change_due: 10 } },
      { cash_drawer_enabled: true, cash_drawer_on_cash_sale: true },
    ),
    true,
  );
});

test('shouldOpenDrawerForSale pops drawer for split sales with cash tendered', () => {
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'split', payment_details: { cash_tendered: 20, momo_amount: 30 } },
      { cash_drawer_enabled: true, cash_drawer_on_cash_sale: true },
    ),
    true,
  );
});

test('shouldOpenDrawerForSale keeps drawer closed for mobile money and card sales', () => {
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'mobile_money', payment_details: { momo_network: 'MTN MoMo' } },
      { cash_drawer_enabled: true, cash_drawer_on_cash_sale: true },
    ),
    false,
  );
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'card', payment_details: { card_reference: 'CARD-123' } },
      { cash_drawer_enabled: true, cash_drawer_on_cash_sale: true },
    ),
    false,
  );
});

test('shouldOpenDrawerForSale respects owner drawer toggles', () => {
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'cash', payment_details: { cash_tendered: 100 } },
      { cash_drawer_enabled: false, cash_drawer_on_cash_sale: true },
    ),
    false,
  );
  assert.equal(
    shouldOpenDrawerForSale(
      { payment_method: 'cash', payment_details: { cash_tendered: 100 } },
      { cash_drawer_enabled: true, cash_drawer_on_cash_sale: false },
    ),
    false,
  );
});

test('isDesktopApp detects Electron desktop bridge and routes hardware calls', async () => {
  assert.equal(isDesktopApp(null), false);
  assert.equal(isDesktopApp({}), false);

  const g = globalThis as unknown as { window?: { samtillDesktop?: unknown } };
  const previousWindow = g.window;
  let drawerCalled = false;
  let testCalled = false;

  g.window = {
    samtillDesktop: {
      isDesktop: true,
      platform: 'win32',
      hardwareInfo: async () => ({
        ok: true,
        transport: 'desktop-usb',
        printer: 'POS-80',
        printers: [{ name: 'POS-80', port: 'USB001', isDefault: true, isUsb: true }],
      }),
      listPrinters: async () => [
        { name: 'POS-80', port: 'USB001', isDefault: true, isUsb: true },
      ],
      printEscPos: async () => ({ ok: true, transport: 'desktop-usb', target: 'POS-80' }),
      openCashDrawer: async () => {
        drawerCalled = true;
        return { ok: true, transport: 'desktop-usb', target: 'POS-80', drawerOpened: true };
      },
      testPrint: async () => {
        testCalled = true;
        return { ok: true, transport: 'desktop-usb', target: 'POS-80' };
      },
    },
  };

  try {
    assert.equal(isDesktopApp(), true);

    const status = await checkBridge();
    assert.equal(status.state, 'online');
    if (status.state === 'online') {
      assert.equal(status.transport, 'desktop-usb');
      assert.equal(status.printer, 'POS-80');
    }

    const printers = await listBridgePrinters();
    assert.equal(printers.length, 1);
    assert.equal(printers[0].name, 'POS-80');

    const drawer = await openCashDrawer();
    assert.equal(drawerCalled, true);
    assert.equal(drawer.ok, true);
    assert.equal(drawer.drawerOpened, true);

    const testRes = await sendTestPage();
    assert.equal(testCalled, true);
    assert.equal(testRes.ok, true);
  } finally {
    if (previousWindow === undefined) delete g.window;
    else g.window = previousWindow;
  }
});
