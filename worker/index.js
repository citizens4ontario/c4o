// Handles form submissions; everything else falls through to the static assets.
export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === '/api/petitions/d4se') return signD4Petition(request, env);
        if (url.pathname in AUTH_ROUTES) {
            if (request.method !== 'POST' && url.pathname !== '/api/me') return new Response('Method Not Allowed', { status: 405 });
            return AUTH_ROUTES[url.pathname](request, env, ctx);
        }
        if (url.pathname === '/' || url.pathname === '/petitions/d4se' || url.pathname === '/admin') {
            // Site key lives in a Worker secret, so inject it into the static page at request time.
            return new HTMLRewriter()
                .on('.cf-turnstile', { element: el => el.setAttribute('data-sitekey', env.TURNSTILE_SITE_KEY ?? '') })
                .transform(await env.ASSETS.fetch(request));
        }
        if (url.pathname !== '/api/intake') return env.ASSETS.fetch(request);
        if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

        let body;
        try {
            body = await request.json();
        } catch {
            return Response.json({ error: 'Invalid JSON' }, { status: 400 });
        }

        const fullName = String(body.fullName ?? '').trim().slice(0, 200);
        const email = String(body.email ?? '').trim().slice(0, 320);
        const phone = String(body.phone ?? '').replace(/\D/g, '');
        const involvement = Array.isArray(body.involvement)
            ? body.involvement.map(String).slice(0, 10)
            : [];

        if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length !== 10 || !involvement.length || !body.token) {
            return Response.json({ error: 'Missing or invalid fields' }, { status: 400 });
        }
        if (!(await verifyTurnstile(String(body.token), request, env))) {
            return Response.json({ error: 'Verification failed' }, { status: 403 });
        }

        await env.DB.prepare('INSERT INTO intake (full_name, email, phone, involvement) VALUES (?, ?, ?, ?)')
            .bind(fullName, email, phone, JSON.stringify(involvement))
            .run();

        // Row is saved; a failed email shouldn't fail the submission, so send in the background.
        ctx.waitUntil(
            env.EMAIL.send({
                to: { email, name: fullName },
                from: { email: 'welcome@intake.citizens4ontario.org', name: 'Citizens 4 Ontario' },
                subject: 'Thanks for joining Citizens 4 Ontario',
                text: `Hi ${fullName.split(' ')[0]},\n\nThanks for your interest in Citizens 4 Ontario! We'll reach out soon.\n\n— Citizens 4 Ontario`,
            }).catch(err => console.error('Email send failed', err.code, err.message))
        );

        return Response.json({ ok: true }, { status: 201 });
    },
};

// Server-side Turnstile check; the widget alone proves nothing.
async function verifyTurnstile(token, request, env) {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({
            secret: env.TURNSTILE_SECRET,
            response: token,
            remoteip: request.headers.get('CF-Connecting-IP') ?? '',
        }),
    });
    const result = await res.json();
    if (!result.success) return false;
    // Optional comma-separated allowlist; stops tokens minted on other sites using our key.
    const hosts = env.TURNSTILE_HOSTNAMES?.split(',').map(h => h.trim()).filter(Boolean);
    return !hosts?.length || hosts.includes(result.hostname);
}

async function signD4Petition(request, env) {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

    let body;
    try {
        body = await request.json();
    } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const fullName = String(body.fullName ?? '').trim().slice(0, 200);
    const email = String(body.email ?? '').trim().slice(0, 320);
    const city = String(body.city ?? '').trim().slice(0, 100);
    const zip = String(body.zip ?? '').trim();
    const token = String(body.token ?? '');

    if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !city || !/^\d{5}$/.test(zip) || !token) {
        return Response.json({ error: 'Missing or invalid fields' }, { status: 400 });
    }
    if (!(await verifyTurnstile(token, request, env))) {
        return Response.json({ error: 'Verification failed' }, { status: 403 });
    }

    await env.DB.prepare('INSERT INTO d4_petitioners (full_name, email, zip, city) VALUES (?, ?, ?, ?)')
        .bind(fullName, email, zip, city)
        .run();

    return Response.json({ ok: true }, { status: 201 });
}

// ---- Auth: emailed access code → 7-day refresh cookie → 1-hour access JWTs ----

const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 7 * 24 * 60 * 60;
const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hmacKey = secret => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const hmac = async (secret, data) => b64url(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data)));

// ponytail: hand-rolled HS256, ~15 lines; the header is never read, so there's no alg-confusion surface.
export async function signJwt(claims, secret, ttl) {
    const now = Math.floor(Date.now() / 1000);
    const data = [{ alg: 'HS256', typ: 'JWT' }, { ...claims, iat: now, exp: now + ttl }]
        .map(part => b64url(enc.encode(JSON.stringify(part)))).join('.');
    return `${data}.${await hmac(secret, data)}`;
}

export async function verifyJwt(token, secret, typ) {
    const [header, payload, sig] = String(token ?? '').split('.');
    if (!sig) return null;
    try {
        const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64url(sig), enc.encode(`${header}.${payload}`));
        const claims = JSON.parse(new TextDecoder().decode(unb64url(payload)));
        return ok && claims.typ === typ && claims.exp > Date.now() / 1000 ? claims : null;
    } catch {
        return null;
    }
}

// Lockout and expiry are computed in SQL so all date math uses one clock and one format.
const USER_SELECT = `SELECT id, first_name, last_name, email, access_code,
    datetime(admin_at) <= datetime('now') AS admin,
    access_code_attempts >= 3 AND access_code_expires_at > datetime('now') AS locked,
    access_code_expires_at > datetime('now') AS live
    FROM users WHERE deleted_at IS NULL`;

const refreshCookie = (value, maxAge) => `refresh=${value}; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=${maxAge}`;
const accessTokenFor = (user, env) =>
    signJwt({ sub: user.id, typ: 'access', name: user.first_name, admin: !!user.admin }, env.JWT_SECRET, ACCESS_TTL);

async function readJson(request) {
    try { return await request.json(); } catch { return {}; }
}

const AUTH_ROUTES = {
    // Always answers the same way, so it can't be used to discover who has an account.
    async '/api/auth/code'(request, env, ctx) {
        const body = await readJson(request);
        const email = String(body.email ?? '').trim().slice(0, 320);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !body.token) {
            return Response.json({ error: 'Missing or invalid fields' }, { status: 400 });
        }
        if (!(await verifyTurnstile(String(body.token), request, env))) {
            return Response.json({ error: 'Verification failed' }, { status: 403 });
        }

        const user = await env.DB.prepare(`${USER_SELECT} AND email = ?`).bind(email).first();
        if (user && !user.locked) {
            const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
            // Re-sending while a code is still live keeps its attempt count, so resends can't reset the 3-try limit.
            await env.DB.prepare(`UPDATE users SET access_code = ?, access_code_expires_at = datetime('now', '+15 minutes'),
                access_code_attempts = CASE WHEN access_code_expires_at > datetime('now') THEN access_code_attempts ELSE 0 END
                WHERE id = ?`).bind(await hmac(env.JWT_SECRET, `code:${user.id}:${code}`), user.id).run();
            ctx.waitUntil(
                env.EMAIL.send({
                    to: { email: user.email, name: `${user.first_name} ${user.last_name}` },
                    from: { email: 'login@intake.citizens4ontario.org', name: 'Citizens 4 Ontario' },
                    subject: `Your Citizens 4 Ontario login code: ${code}`,
                    text: `Hi ${user.first_name},\n\nYour login code is ${code}. It expires in 15 minutes.\n\nIf you didn't request this, you can ignore this email.\n\n— Citizens 4 Ontario`,
                }).catch(err => console.error('Login email failed', err.code, err.message))
            );
        }
        return Response.json({ ok: true });
    },

    async '/api/auth/verify'(request, env) {
        const body = await readJson(request);
        const email = String(body.email ?? '').trim().slice(0, 320);
        const code = String(body.code ?? '').trim();
        const invalid = Response.json({ error: 'Invalid or expired code' }, { status: 400 });
        const locked = Response.json({ error: 'Too many attempts. Try again in 30 minutes.' }, { status: 429 });
        if (!email || !/^\d{6}$/.test(code)) return invalid;

        const user = await env.DB.prepare(`${USER_SELECT} AND email = ?`).bind(email).first();
        if (!user?.access_code) return invalid;
        if (user.locked) return locked;
        if (!user.live) return invalid;

        if (await hmac(env.JWT_SECRET, `code:${user.id}:${code}`) !== user.access_code) {
            // Atomic increment; the 3rd miss turns the expiry into a 30-minute lockout.
            const row = await env.DB.prepare(`UPDATE users SET access_code_attempts = access_code_attempts + 1,
                access_code_expires_at = CASE WHEN access_code_attempts + 1 >= 3 THEN datetime('now', '+30 minutes') ELSE access_code_expires_at END
                WHERE id = ? AND access_code_attempts < 3 RETURNING access_code_attempts`).bind(user.id).first();
            return !row || row.access_code_attempts >= 3 ? locked : invalid;
        }

        // Guarded on the code itself so a code can only be redeemed once.
        const { meta } = await env.DB.prepare(`UPDATE users SET access_code = NULL, access_code_expires_at = NULL, access_code_attempts = NULL
            WHERE id = ? AND access_code = ?`).bind(user.id, user.access_code).run();
        if (!meta.changes) return invalid;

        const refresh = await signJwt({ sub: user.id, typ: 'refresh' }, env.JWT_SECRET, REFRESH_TTL);
        return Response.json({ accessToken: await accessTokenFor(user, env) }, {
            headers: { 'Set-Cookie': refreshCookie(refresh, REFRESH_TTL) },
        });
    },

    // Re-reads the user every time, so deleting someone (or revoking admin) bites within the hour.
    async '/api/auth/refresh'(request, env) {
        const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)refresh=([^;]+)/)?.[1];
        const claims = await verifyJwt(token, env.JWT_SECRET, 'refresh');
        const user = claims && await env.DB.prepare(`${USER_SELECT} AND id = ?`).bind(claims.sub).first();
        if (!user) {
            return Response.json({ error: 'Not logged in' }, { status: 401, headers: { 'Set-Cookie': refreshCookie('', 0) } });
        }
        return Response.json({ accessToken: await accessTokenFor(user, env) });
    },

    // ponytail: refresh tokens are stateless, so logout only drops the cookie; add a token denylist if stolen cookies become a concern.
    async '/api/auth/logout'() {
        return Response.json({ ok: true }, { headers: { 'Set-Cookie': refreshCookie('', 0) } });
    },

    async '/api/me'(request, env) {
        const user = await requireUser(request, env);
        return user ? Response.json({ name: user.name, admin: user.admin }) : Response.json({ error: 'Unauthorized' }, { status: 401 });
    },
};

// Access-token check for API routes; the admin data endpoints should start with this.
export function requireUser(request, env) {
    return verifyJwt(request.headers.get('Authorization')?.replace(/^Bearer /, ''), env.JWT_SECRET, 'access');
}
