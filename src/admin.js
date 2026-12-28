import './style.css';

const $ = id => document.getElementById(id);
const views = ['emailForm', 'codeForm', 'app'];
let email = '';

// The access token lives only in memory; the HttpOnly refresh cookie mints a new one on demand.
let accessToken = null;
let refreshing = null;
function refresh() {
    // Shared promise, so parallel 401s trigger a single refresh.
    return refreshing ??= fetch('/api/auth/refresh', { method: 'POST' })
        .then(async res => (accessToken = res.ok ? (await res.json()).accessToken : null))
        .catch(() => (accessToken = null))
        .finally(() => { refreshing = null; });
}

// Use this for every authenticated call: an expired access token is refreshed and the request retried transparently.
async function api(path, opts = {}) {
    if (!accessToken && !(await refresh())) return new Response(null, { status: 401 });
    const send = () => fetch(path, { ...opts, headers: { ...opts.headers, Authorization: `Bearer ${accessToken}` } });
    const res = await send();
    return res.status === 401 && (await refresh()) ? send() : res;
}

function show(view, error = '') {
    views.forEach(v => $(v).classList.toggle('hidden', v !== view));
    $('logoutBtn').classList.toggle('hidden', view !== 'app');
    $('errorBanner').textContent = error;
    $('errorBanner').classList.toggle('hidden', !error);
    $('card').classList.remove('invisible');
}

async function loadApp() {
    const res = await api('/api/me');
    if (!res.ok) return show('emailForm');
    const me = await res.json();
    $('userName').textContent = me.name;
    $('appHeading').textContent = me.admin ? 'Coming soon!' : "You don't have admin access.";
    show('app');
}

const postJson = (path, body) =>
    fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function submitting(form, fn) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
        await fn();
    } catch (err) {
        console.error(err);
        show(form.id, 'Something went wrong. Please try again in a moment.');
    } finally {
        btn.disabled = false;
    }
}

$('emailForm').addEventListener('submit', e => {
    e.preventDefault();
    const form = e.target;
    email = form.email.value.trim();
    const token = new FormData(form).get('cf-turnstile-response');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return show('emailForm', 'Please enter a valid email address.');
    if (!token) return show('emailForm', 'Please complete the verification check.');

    submitting(form, async () => {
        const res = await postJson('/api/auth/code', { email, token });
        window.turnstile?.reset(); // tokens are single-use
        if (!res.ok) return show('emailForm', (await res.json().catch(() => ({}))).error ?? 'Could not send a code.');
        $('sentTo').textContent = email;
        $('codeForm').reset();
        show('codeForm');
        $('code').focus();
    });
});

$('codeForm').addEventListener('submit', e => {
    e.preventDefault();
    const form = e.target;
    const code = form.code.value.trim();
    if (!/^\d{6}$/.test(code)) return show('codeForm', 'Enter the 6-digit code from your email.');

    submitting(form, async () => {
        const res = await postJson('/api/auth/verify', { email, code });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) return show('codeForm', body.error ?? 'Invalid code.');
        accessToken = body.accessToken;
        await loadApp();
    });
});

$('backBtn').addEventListener('click', () => show('emailForm'));

$('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    accessToken = null;
    show('emailForm');
});

loadApp();
