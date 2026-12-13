// Lock screen PIN: lengths, saved options, and the number pad's key order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPadStyle, cleanPinLength, hashPin, isValidPin, padDigits, verifyPin } from '../app/lib/pin.ts';

test('a PIN is 4 to 6 digits and nothing else', () => {
  for (const pin of ['1234', '12345', '123456', '0000']) assert.equal(isValidPin(pin), true, pin);
  for (const pin of ['', '123', '1234567', '12a4', ' 1234', '12.4']) assert.equal(isValidPin(pin), false, pin);
});

test('a PIN set before lengths were saved still counts as 4 digits', () => {
  assert.equal(cleanPinLength(undefined), 4);
  assert.equal(cleanPinLength(6), 6);
  for (const bad of [3, 7, 4.5, '6', null, NaN]) assert.equal(cleanPinLength(bad), 4, String(bad));
  assert.equal(verifyPin('1234', hashPin('1234')), true);
  assert.equal(verifyPin('123456', hashPin('123456')), true);
  assert.equal(verifyPin('12345', hashPin('123456')), false);
});

test('the number pad is the style unless floating numbers was chosen', () => {
  assert.equal(cleanPadStyle(undefined), 'numpad');
  assert.equal(cleanPadStyle('something else'), 'numpad');
  assert.equal(cleanPadStyle('orbit'), 'orbit');
});

test('the number pad reads 1 to 9 then 0, and a shuffle keeps all ten digits', () => {
  assert.deepEqual(padDigits(false), [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shuffled = padDigits(true, random);
  assert.notDeepEqual(shuffled, [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
  assert.deepEqual([...shuffled].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});
