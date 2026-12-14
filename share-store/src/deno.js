// Deno Deploy entry point, using the built-in Deno KV store.
// ALLOWED_ORIGINS can be set as an environment variable in the project settings.
import { handleRequest } from './handler.js';

const kv = await Deno.openKv();
const store = {
	async get(id) {
		const entry = await kv.get(['share', id]);
		return entry.value ?? null;
	},
	async put(id, text, ttlSeconds) {
		await kv.set(['share', id], text, { expireIn: ttlSeconds * 1000 });
	}
};

Deno.serve((request) => handleRequest(request, {
	store,
	allowedOrigins: Deno.env.get('ALLOWED_ORIGINS') || 'https://skillq.net'
}));
