import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, newShareId } from '../share-store/src/handler.js';

const { publicKey, privateKey } = await crypto.subtle.generateKey(
	{ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
	true,
	['sign', 'verify']
);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'JWT-Signature-Key', alg: 'RS256' };
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function token(characterId, overrides = {}) {
	const header = b64url(JSON.stringify({ alg: 'RS256', kid: 'JWT-Signature-Key', typ: 'JWT' }));
	const claims = b64url(JSON.stringify({
		sub: `CHARACTER:EVE:${characterId}`,
		iss: 'https://login.eveonline.com',
		aud: ['client-id', 'EVE Online'],
		exp: Math.floor(Date.now() / 1000) + 600,
		...overrides
	}));
	const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${header}.${claims}`));
	return `${header}.${claims}.${b64url(new Uint8Array(sig))}`;
}
globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }));

function makeStore() {
	const data = new Map();
	return { data, get: async (id) => data.get(id)?.text ?? null, put: async (id, text, ttl) => { data.set(id, { text, ttl }); } };
}
const call = (store, method, path, { auth, body } = {}) => handleRequest(new Request(`https://store.example${path}`, {
	method,
	headers: { Origin: 'https://skillq.net', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
	body: body ? JSON.stringify(body) : undefined
}), { store });

test('ids are 8 unambiguous characters', () => {
	for (let i = 0; i < 200; i += 1) assert.match(newShareId(), /^[A-HJ-NP-Za-km-z2-9]{8}$/);
});

test('owner stores a snapshot and anyone reads it back for 30 days', async () => {
	const store = makeStore();
	const created = await call(store, 'POST', '/v1/shares', { auth: await token('90000001'), body: { characterId: '90000001', payload: 'zAbc-_123sigsig' } });
	assert.equal(created.status, 201);
	assert.equal(created.headers.get('Access-Control-Allow-Origin'), 'https://skillq.net');
	const { id } = await created.json();
	assert.equal(store.data.get(id).ttl, 30 * 24 * 60 * 60);
	const read = await call(store, 'GET', `/v1/shares/${id}`);
	assert.equal(read.status, 200);
	assert.deepEqual(await read.json(), { payload: 'zAbc-_123sigsig' });
});

test('unknown or malformed ids are 404', async () => {
	const store = makeStore();
	assert.equal((await call(store, 'GET', '/v1/shares/AAAAAAAA')).status, 404);
	assert.equal((await call(store, 'GET', '/v1/shares/../etc')).status, 404);
});

test('cannot store for another character or without a valid token', async () => {
	const store = makeStore();
	const body = { characterId: '90000001', payload: 'zAbc' };
	assert.equal((await call(store, 'POST', '/v1/shares', { auth: await token('90000002'), body })).status, 403);
	assert.equal((await call(store, 'POST', '/v1/shares', { auth: await token('90000001', { exp: 1000 }), body })).status, 401);
	const [h, , s] = (await token('90000001')).split('.');
	const forged = b64url(JSON.stringify({ sub: 'CHARACTER:EVE:90000001', iss: 'login.eveonline.com', aud: 'EVE Online', exp: 9e9 }));
	assert.equal((await call(store, 'POST', '/v1/shares', { auth: `${h}.${forged}.${s}`, body })).status, 401);
	assert.equal((await call(store, 'POST', '/v1/shares', { body })).status, 401);
	assert.equal(store.data.size, 0);
});

test('rejects anything that is not share data', async () => {
	const store = makeStore();
	const auth = await token('90000001');
	for (const payload of ['<script>', 'a.b', '', 'x'.repeat(40000)]) {
		const res = await call(store, 'POST', '/v1/shares', { auth, body: { characterId: '90000001', payload } });
		assert.equal(res.status, 400, payload.slice(0, 10));
	}
});
