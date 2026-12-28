#!/usr/bin/env node
// Bulk-send a markdown email through Cloudflare's Email Sending REST API.
//
//   node cli/tools/email/send.js <template.html> <body.md> <recipients.csv> --subject "..." [--from addr] [--dry-run]
//
// template.html: uses {{subject}}, {{body}} (rendered markdown) and {{name}}.
// body.md:       markdown; {{name}} is replaced per recipient.
// recipients.csv: header row with `name` and `email` columns.
// Needs CLOUDFLARE_EMAIL_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .dev.vars (or the environment).
// --dry-run writes the first rendered email to ./email-preview.html and sends nothing.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { marked } from 'marked';

export function parseCsv(text) {
    const rows = [[]];
    let field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
            else if (c === '"') quoted = false;
            else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { rows.at(-1).push(field); field = ''; }
        else if (c === '\n') { rows.at(-1).push(field); field = ''; rows.push([]); }
        else if (c !== '\r') field += c;
    }
    rows.at(-1).push(field);
    const [header, ...data] = rows.filter(r => r.some(f => f.trim()));
    const keys = header.map(h => h.trim().toLowerCase());
    return data.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function render(template, markdown, subject, name) {
    const body = marked.parse(markdown.replaceAll('{{name}}', escapeHtml(name)));
    const html = template
        .replaceAll('{{subject}}', escapeHtml(subject))
        .replaceAll('{{name}}', escapeHtml(name))
        .replace('{{body}}', () => body);
    return { html, text: markdown.replaceAll('{{name}}', name) };
}

function loadEnv() {
    try {
        for (const line of readFileSync(new URL('../../../.dev.vars', import.meta.url), 'utf8').split('\n')) {
            const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
            if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
        }
    } catch {} // ponytail: no .dev.vars is fine if the env already has the values
}

async function send(payload, { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_EMAIL_API_TOKEN: token }) {
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success) return json.result;
        // Throttled or server-side: back off and retry. Anything else needs a fix, not a retry.
        if ((res.status === 429 || res.status >= 500) && attempt < 4) {
            await new Promise(r => setTimeout(r, 2000 * 2 ** attempt));
            continue;
        }
        throw new Error(`${res.status} ${json.errors?.map(e => `${e.code} ${e.message}`).join('; ') || res.statusText}`);
    }
}

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            subject: { type: 'string' },
            from: { type: 'string', default: 'action@citizens4ontario.org' },
            'from-name': { type: 'string', default: 'Citizens 4 Ontario' },
            'dry-run': { type: 'boolean', default: false },
        },
    });
    const [templatePath, mdPath, csvPath] = positionals;
    if (!templatePath || !mdPath || !csvPath || !values.subject) {
        console.error('Usage: node cli/tools/email/send.js <template.html> <body.md> <recipients.csv> --subject "..." [--from addr] [--from-name name] [--dry-run]');
        process.exit(1);
    }

    const template = readFileSync(templatePath, 'utf8');
    const markdown = readFileSync(mdPath, 'utf8');
    const recipients = parseCsv(readFileSync(csvPath, 'utf8'));
    const bad = recipients.filter(r => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email ?? ''));
    if (bad.length) {
        console.error('Invalid or missing email in rows:', bad);
        process.exit(1);
    }

    if (values['dry-run']) {
        const r = recipients[0];
        writeFileSync('email-preview.html', render(template, markdown, values.subject, r.name ?? '').html);
        console.log(`Wrote email-preview.html for ${r.email}. ${recipients.length} recipient(s) would be emailed.`);
        return;
    }

    loadEnv();
    for (const k of ['CLOUDFLARE_EMAIL_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
        if (!process.env[k]) { console.error(`Missing ${k} in .dev.vars or environment`); process.exit(1); }
    }

    let failed = 0;
    // ponytail: sequential sends; fine for hundreds, batch with concurrency if lists get big
    for (const r of recipients) {
        const { html, text } = render(template, markdown, values.subject, r.name ?? '');
        try {
            await send({
                to: r.email,
                from: { address: values.from, name: values['from-name'] },
                subject: values.subject,
                html,
                text,
            }, process.env);
            console.log(`sent    ${r.email}`);
        } catch (err) {
            failed++;
            console.error(`FAILED  ${r.email}: ${err.message}`);
        }
    }
    console.log(`\n${recipients.length - failed} sent, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
