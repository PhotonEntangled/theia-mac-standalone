import test from 'node:test';
import assert from 'node:assert/strict';
import { localOwnerIdentity, localOwnerModeEnabled } from '../app/lib/server/agent/localIdentity.ts';

const INSTALL = '8c1a0b2e-4d5f-4a6b-9c0d-1e2f3a4b5c6d';

test('local owner mode uses the installation id and does not need a commercial user', () => {
  const previous = process.env.JARVIS_LOCAL_OWNER_MODE;
  process.env.JARVIS_LOCAL_OWNER_MODE = 'true';
  try {
    assert.deepEqual(localOwnerIdentity(INSTALL), { userId: INSTALL, deviceId: INSTALL });
    assert.equal(localOwnerIdentity('  ' + INSTALL + '  ')?.userId, INSTALL);
    assert.equal(localOwnerIdentity('   '), null);
  } finally {
    if (previous === undefined) delete process.env.JARVIS_LOCAL_OWNER_MODE;
    else process.env.JARVIS_LOCAL_OWNER_MODE = previous;
  }
});

test('without local owner mode the installation id is not treated as a signed-in account', () => {
  const previousServer = process.env.JARVIS_LOCAL_OWNER_MODE;
  const previousPublic = process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;
  delete process.env.JARVIS_LOCAL_OWNER_MODE;
  delete process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;
  try {
    assert.equal(localOwnerModeEnabled(), false);
    assert.equal(localOwnerIdentity(INSTALL), null);
  } finally {
    if (previousServer === undefined) delete process.env.JARVIS_LOCAL_OWNER_MODE;
    else process.env.JARVIS_LOCAL_OWNER_MODE = previousServer;
    if (previousPublic === undefined) delete process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;
    else process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE = previousPublic;
  }
});

test('the public local owner flag enables the same installation identity', () => {
  const previousServer = process.env.JARVIS_LOCAL_OWNER_MODE;
  const previousPublic = process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;
  delete process.env.JARVIS_LOCAL_OWNER_MODE;
  process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE = 'true';
  try {
    assert.equal(localOwnerModeEnabled(), true);
    assert.deepEqual(localOwnerIdentity(INSTALL), { userId: INSTALL, deviceId: INSTALL });
  } finally {
    if (previousServer === undefined) delete process.env.JARVIS_LOCAL_OWNER_MODE;
    else process.env.JARVIS_LOCAL_OWNER_MODE = previousServer;
    if (previousPublic === undefined) delete process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;
    else process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE = previousPublic;
  }
});
