// Cloudflare Workers entry point. Needs a KV namespace bound as SHARES.
import { handleRequest } from './handler.js';

export default {
	fetch(request, env) {
		const store = {
			get: (id) => env.SHARES.get(`share:${id}`),
			put: (id, text, ttlSeconds) => env.SHARES.put(`share:${id}`, text, { expirationTtl: ttlSeconds })
		};
		return handleRequest(request, { store, allowedOrigins: env.ALLOWED_ORIGINS });
	}
};
