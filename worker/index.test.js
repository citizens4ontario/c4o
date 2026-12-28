import assert from 'node:assert';
import { signJwt, verifyJwt } from './index.js';

const t = await signJwt({ sub: 1, typ: 'access' }, 's3cret', 60);
assert.strictEqual((await verifyJwt(t, 's3cret', 'access')).sub, 1);
assert.strictEqual(await verifyJwt(t, 's3cret', 'refresh'), null, 'wrong typ');
assert.strictEqual(await verifyJwt(t, 'other', 'access'), null, 'wrong key');
const [h, , s] = t.split('.');
const forged = Buffer.from(JSON.stringify({ sub: 2, typ: 'access', exp: 9e9 })).toString('base64url');
assert.strictEqual(await verifyJwt(`${h}.${forged}.${s}`, 's3cret', 'access'), null, 'tampered payload');
assert.strictEqual(await verifyJwt(await signJwt({ typ: 'access' }, 's3cret', -1), 's3cret', 'access'), null, 'expired');
assert.strictEqual(await verifyJwt('garbage', 's3cret', 'access'), null);
console.log('ok');
