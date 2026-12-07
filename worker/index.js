// Handles form submissions; everything else falls through to the static assets.
export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === '/api/petitions/d4se') return signD4Petition(request, env);
        if (url.pathname === '/' || url.pathname === '/petitions/d4se') {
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
