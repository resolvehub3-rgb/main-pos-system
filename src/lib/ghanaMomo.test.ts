import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMomoKeypadKey,
  detectGhanaMomoNetwork,
  formatGhanaMomoDisplay,
  normalizeGhanaMomoPhone,
  toLocalGhanaDigits,
} from './ghanaMomo';

test('detectGhanaMomoNetwork auto-detects MTN, Telecel, and AT prefixes', () => {
  for (const prefix of ['024', '053', '054', '055', '059']) {
    const detected = detectGhanaMomoNetwork(`${prefix}1234567`);
    assert.equal(detected?.channel, 'MTN', `${prefix} should map to MTN`);
    assert.equal(detected?.label, 'MTN Mobile Money');
  }

  for (const prefix of ['020', '050']) {
    const detected = detectGhanaMomoNetwork(`${prefix}7654321`);
    assert.equal(detected?.channel, 'TELECEL', `${prefix} should map to TELECEL`);
    assert.equal(detected?.label, 'Telecel Cash');
  }

  for (const prefix of ['026', '027', '056', '057']) {
    const detected = detectGhanaMomoNetwork(`${prefix}8889999`);
    assert.equal(detected?.channel, 'AT', `${prefix} should map to AT`);
    assert.equal(detected?.label, 'AT Money');
  }

  assert.equal(detectGhanaMomoNetwork('+233 54 123 4567')?.channel, 'MTN');
  assert.equal(detectGhanaMomoNetwork('233201112233')?.channel, 'TELECEL');
  assert.equal(detectGhanaMomoNetwork('02')?.channel, undefined);
  assert.equal(detectGhanaMomoNetwork('0191234567'), null);
});

test('normalizeGhanaMomoPhone validates local 10-digit and +233 formats', () => {
  const local = normalizeGhanaMomoPhone('055 123 4567');
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.local10, '0551234567');
    assert.equal(local.e164, '+233551234567');
    assert.equal(local.display, '055 123 4567');
    assert.equal(local.detectedNetwork?.channel, 'MTN');
  }

  const intl = normalizeGhanaMomoPhone('+233 (26) 444-5555');
  assert.equal(intl.ok, true);
  if (intl.ok) {
    assert.equal(intl.local10, '0264445555');
    assert.equal(intl.e164, '+233264445555');
    assert.equal(intl.detectedNetwork?.channel, 'AT');
  }

  const tooShort = normalizeGhanaMomoPhone('024123');
  assert.equal(tooShort.ok, false);

  const nonMobile = normalizeGhanaMomoPhone('0302123456');
  assert.equal(nonMobile.ok, false);
});

test('toLocalGhanaDigits and formatGhanaMomoDisplay handle counter typing cleanly', () => {
  assert.equal(toLocalGhanaDigits('+233249998877'), '0249998877');
  assert.equal(formatGhanaMomoDisplay('0241234567'), '024 123 4567');
  assert.equal(formatGhanaMomoDisplay('02412'), '024 12');
});

test('applyMomoKeypadKey handles digits, 10-digit cap, backspace, and clear', () => {
  let phone = '';
  for (const d of ['0', '5', '4', '1', '2', '3', '4', '5', '6', '7', '8']) {
    phone = applyMomoKeypadKey(phone, d);
  }
  assert.equal(phone, '0541234567', 'capped at 10 digits');

  phone = applyMomoKeypadKey(phone, 'backspace');
  assert.equal(phone, '054123456');

  phone = applyMomoKeypadKey(phone, 'x');
  assert.equal(phone, '054123456', 'ignores non-digit keys');

  phone = applyMomoKeypadKey(phone, 'clear');
  assert.equal(phone, '');
});
