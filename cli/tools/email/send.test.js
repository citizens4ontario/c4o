import assert from 'node:assert';
import { parseCsv, render } from './send.js';

const rows = parseCsv('Name,Email\r\n"Smith, Jo",jo@x.org\n"Say ""hi""",a@b.co\n\n');
assert.deepStrictEqual(rows, [{ name: 'Smith, Jo', email: 'jo@x.org' }, { name: 'Say "hi"', email: 'a@b.co' }]);

const { html, text } = render('<title>{{subject}}</title>{{body}}', '# Hi {{name}}\n\n**bold**', 'A & B', '<Eve>');
assert.match(html, /<title>A &amp; B<\/title>/);
assert.match(html, /<h1>Hi &lt;Eve&gt;<\/h1>/);
assert.match(html, /<strong>bold<\/strong>/);
assert.strictEqual(text, '# Hi <Eve>\n\n**bold**');
console.log('ok');
