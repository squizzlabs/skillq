/**
 * SkillQ share store: platform-neutral request handler.
 *
 * A compact share link carries its whole snapshot after the `#`. This Worker
 * keeps a copy of that text under a short random ID, so the link can be
 * `https://skillq.net/s/<id>` instead. The site still verifies the snapshot
 * exactly as it does for a full link; this only stores and returns the text.
 *
 * Routes:
 *   POST /v1/shares        body { characterId, payload },
 *                          Authorization: Bearer <EVE SSO access token>
 *                          -> { id }
 *   GET  /v1/shares/<id>   -> { payload }
 *
 * Only a signed-in pilot can store a snapshot, and only for their own
 * character. The token is verified and never stored. Snapshots expire after
 * 30 days, the same as share links.
 *
 * Runs on Deno Deploy (deno.js) or Cloudflare Workers (cloudflare.js); each
 * supplies a `store` with get(id) and put(id, text, ttlSeconds).
 */

const EVE_JWKS_URL = 'https://login.eveonline.com/oauth/jwks';
const EVE_ISSUERS = new Set(['login.eveonline.com', 'https://login.eveonline.com']);
const SHARE_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_PAYLOAD_LENGTH = 32 * 1024;
const ID_LENGTH = 8;
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const ID_PATTERN = new RegExp(`^[${ID_ALPHABET}]{${ID_LENGTH}}$`);

let jwksCache = { keys: null, fetchedAt: 0 };

export async function handleRequest(request, { store, allowedOrigins = 'https://skillq.net' }) {
		const cors = corsHeaders(request, allowedOrigins);
		if (request.method === 'OPTIONS') {
			return new Response(null, { status: 204, headers: cors });
		}
		try {
			const url = new URL(request.url);
			if (url.pathname === '/v1/shares' && request.method === 'POST') {
				return await createShare(request, store, cors);
			}
			const match = url.pathname.match(/^\/v1\/shares\/([^/]+)$/);
			if (match && request.method === 'GET') {
				return await getShare(match[1], store, cors);
			}
			return json({ error: 'Not found' }, 404, cors);
		} catch (err) {
			const status = Number(err?.status) || 500;
			return json({ error: status === 500 ? 'Internal error' : err.message }, status, cors);
		}
}

/** Random ID without look-alike characters (no 0/O, 1/l/I). */
export function newShareId() {
	const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH));
	let id = '';
	for (const byte of bytes) id += ID_ALPHABET[byte % ID_ALPHABET.length];
	return id;
}

async function createShare(request, store, cors) {
	const body = await request.json().catch(() => null);
	const characterId = String(body?.characterId || '');
	const payload = String(body?.payload || '');
	if (!/^\d+$/.test(characterId)) throw httpError(400, 'Invalid character.');
	if (!payload || payload.length > MAX_PAYLOAD_LENGTH || !/^[A-Za-z0-9_-]+$/.test(payload)) {
		throw httpError(400, 'Invalid share payload.');
	}
	const verifiedId = await verifyEveToken(request);
	if (verifiedId !== characterId) throw httpError(403, 'Token does not match this character.');

	let id = newShareId();
	for (let attempt = 0; attempt < 3 && (await store.get(id)) !== null; attempt += 1) {
		id = newShareId();
	}
	await store.put(id, payload, SHARE_TTL_SECONDS);
	return json({ id }, 201, cors);
}

async function getShare(id, store, cors) {
	if (!ID_PATTERN.test(id)) return json({ error: 'Not found' }, 404, cors);
	const payload = await store.get(id);
	if (payload === null) return json({ error: 'This share has expired or does not exist.' }, 404, cors);
	return json({ payload }, 200, { ...cors, 'Cache-Control': 'public, max-age=300' });
}

/** Verifies an EVE SSO v2 JWT access token and returns its character id. */
async function verifyEveToken(request) {
	const auth = request.headers.get('Authorization') || '';
	const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
	const parts = token.split('.');
	if (parts.length !== 3) throw httpError(401, 'Missing or malformed EVE token.');

	let header, claims;
	try {
		header = JSON.parse(b64urlText(parts[0]));
		claims = JSON.parse(b64urlText(parts[1]));
	} catch {
		throw httpError(401, 'Malformed EVE token.');
	}
	if (header.alg !== 'RS256') throw httpError(401, 'Unsupported EVE token algorithm.');

	const jwk = await findJwk(header.kid);
	const key = await crypto.subtle.importKey(
		'jwk',
		{ kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['verify']
	);
	const valid = await crypto.subtle.verify(
		'RSASSA-PKCS1-v1_5',
		key,
		b64urlBytes(parts[2]),
		new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
	);
	if (!valid) throw httpError(401, 'Invalid EVE token signature.');

	const now = Math.floor(Date.now() / 1000);
	if (!EVE_ISSUERS.has(claims.iss)) throw httpError(401, 'Unexpected EVE token issuer.');
	if (!(Number(claims.exp) > now - 30)) throw httpError(401, 'EVE token has expired.');
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (!audiences.includes('EVE Online')) throw httpError(401, 'Unexpected EVE token audience.');

	const sub = String(claims.sub || '').match(/^CHARACTER:EVE:(\d+)$/);
	if (!sub) throw httpError(401, 'EVE token is not for a character.');
	return sub[1];
}

async function findJwk(kid) {
	const fresh = Date.now() - jwksCache.fetchedAt < 6 * 60 * 60 * 1000;
	let key = fresh ? jwksCache.keys?.find((k) => k.kid === kid) : null;
	if (!key) {
		const res = await fetch(EVE_JWKS_URL);
		if (!res.ok) throw httpError(502, 'Could not reach EVE login to verify the token.');
		const data = await res.json();
		jwksCache = { keys: data.keys || [], fetchedAt: Date.now() };
		key = jwksCache.keys.find((k) => k.kid === kid && k.kty === 'RSA');
	}
	if (!key) throw httpError(401, 'Unknown EVE token signing key.');
	return key;
}

function corsHeaders(request, allowedOrigins) {
	const allowed = String(allowedOrigins || 'https://skillq.net')
		.split(',')
		.map((o) => o.trim())
		.filter(Boolean);
	const origin = request.headers.get('Origin') || '';
	return {
		'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
		'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
		'Access-Control-Allow-Headers': 'Authorization, Content-Type',
		'Access-Control-Max-Age': '86400',
		Vary: 'Origin'
	};
}

function json(data, status, headers) {
	return new Response(JSON.stringify(data), {
		status,
		headers: { ...headers, 'Content-Type': 'application/json' }
	});
}

function httpError(status, message) {
	const err = new Error(message);
	err.status = status;
	return err;
}

function b64urlBytes(str) {
	const base64 = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function b64urlText(str) {
	return new TextDecoder().decode(b64urlBytes(str));
}
