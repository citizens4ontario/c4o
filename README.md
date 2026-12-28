# Citizens 4 Ontario

Static site built with Vite + Tailwind CSS v4, hosted on Cloudflare Workers (static assets). The "Action Intake Form" posts to `/api/intake` (`worker/index.js`), which checks Cloudflare Turnstile (same keys as below) and stores rows in the D1 table `intake`.

Unlisted petition page `/petitions/d4se` (`petitions/d4se.html`, `src/petition.js`) posts to `/api/petitions/d4se`, which checks Cloudflare Turnstile and stores rows in `d4_petitioners`. The Worker injects the site key into the page at request time. Needs the secrets `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` (`npx wrangler secret put <NAME>`; also add both to `.dev.vars` for local preview) and optionally `TURNSTILE_HOSTNAMES` (comma list).

Admin page `/admin` (`admin.html`, `src/admin.js`): users in the D1 `users` table log in with an emailed 6-digit code (15 min, 3 tries then a 30-min lock). Success sets a 7-day HttpOnly refresh cookie; the page keeps a 1-hour access JWT in memory and refreshes it silently. Admin = `admin_at` set and in the past. Needs the secret `JWT_SECRET` (any long random string, e.g. `openssl rand -base64 32`; also in `.dev.vars`). Protect new API routes with `requireUser(request, env)` in `worker/index.js`; call them from the page with `api(path)`.

```sh
npx wrangler d1 execute c4o-intake --remote --command "INSERT INTO users (first_name, last_name, email, admin_at) VALUES ('Jane', 'Doe', 'jane@example.com', datetime('now'))"
```

```sh
npm install        # once
npm run dev        # local dev server with hot reload
npm run preview    # build + serve on the Cloudflare runtime locally
npm run deploy     # build + deploy to Cloudflare (run `npx wrangler login` first)

npx wrangler d1 migrations apply c4o-intake --local    # create the table for local preview
npx wrangler d1 migrations apply c4o-intake --remote   # once, after first deploy
npx wrangler d1 execute c4o-intake --remote --command "SELECT * FROM intake"
```

- Markup: `index.html` · Styles & brand tokens: `src/style.css` (`@theme`) · Behaviour: `src/main.js`
- Cloudflare config: `wrangler.jsonc`
- Update dependencies: `npm outdated`, then `npm update`
