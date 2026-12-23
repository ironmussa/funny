/**
 * Avatar hosts the server and the runner CSP let the client `fetch()`.
 *
 * The client downloads each avatar once and shows it from a `blob:` URL
 * (`client/src/lib/avatar-cache.ts`), so these hosts belong in `connect-src`.
 * `img-src` alone would not do for Gravatar: it sends no
 * `Cross-Origin-Resource-Policy`, and the app's `require-corp` embedder policy
 * then blocks a plain `<img>`; a CORS fetch is allowed. Both hosts only serve
 * public images. Keep this list closed (Security HI-9).
 */
export const AVATAR_ORIGINS = ['https://avatars.githubusercontent.com', 'https://gravatar.com'];
