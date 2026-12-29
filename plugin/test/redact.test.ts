// Every value here is made up. Key-shaped ones are put together at run time so secret scanners don't flag this file.
import { describe, it, expect } from 'vitest';
import { createRedactor } from '../src/redact.js';

const clean = (s: string) => createRedactor().clean(s);
const r = (n: number) => 'aB3xK9mQ7tR2vW5yZ8cD4fG6hJ1kL0nP3sT8uV2wX7'.slice(0, n);

const hidden: [text: string, secret: string][] = [
  ...['gh' + 'p_', 'github_' + 'pat_', 'gl' + 'pat-', 'np' + 'm_', 'sk' + '-ant-api03-', 'sk' + '-proj-', 'sk_' + 'live_', 'wh' + 'sec_', 'xox' + 'b-12-', 'AI' + 'za', 'hf' + '_']
    .map((p): [string, string] => [`I used ${p}${r(36)} for it`, p + r(36)]),
  ['id AKIA' + 'ABCDEFGH12345678 here', 'ABCDEFGH12345678'],
  [`aws ${r(12)}/${r(12)}/${r(14)} now`, r(12)],
  ['jwt eyJ' + 'hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc-DEF_123', 'eyJzdWIi'],
  ['key:\n-----BEGIN RSA PRIVATE' + ' KEY-----\nMIIEabc\ndef+/=\n-----END RSA PRIVATE KEY-----\nthen', 'MIIEabc'],
  ['-----BEGIN PRIVATE' + ' KEY-----\nMIIEcutoff', 'MIIEcutoff'],
  ['postgres://app:s3cr3t@db.local/x', 's3cr3t'],
  ['postgres://app:p@ss/w0rd@db.local/x', 'ss/w0rd'],
  ['redis://:onlypass@localhost:6379', 'onlypass'],
  ['Authorization: Bearer abc123def456', 'abc123def456'],
  ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
  ['curl -u admin:letmein https://x.test', 'letmein'],
  ['mysql --password hunter2 -h db', 'hunter2'],
  ['Cookie: sid=abc; theme=dark', 'sid=abc'],
  ['https://hooks.slack.com/services/' + 'T000/B000/xyzxyz', 'xyzxyz'],
  ['GET https://x.test/a?user=me&token=abc123&x=1', 'abc123'],
  ['DB_PASSWORD=banana', 'banana'],
  ['PGPASSWORD="two words"', 'two words'],
  ['DB_PASS=banana', 'banana'],
  ['{"apiKey": "k-12-34"}', 'k-12-34'],
  ['{\\"password\\":\\"x1y2z3\\"}', 'x1y2z3'],
  ['**Password:** `banana`', 'banana'],
  ['| password | tr0ub4dor |', 'tr0ub4dor'],
  ['password: Tr0ub4dor&3!', 'Tr0ub4dor'],
  ["password: it's;complex", 'complex'],
  ['pwd: 4821', '4821'],
  ['Password:\n  hunter2', 'hunter2'],
  ['the password is hunter2.', 'hunter2'],
  ['the admin password for the staging db is Summer2026!', 'Summer2026'],
  ['I changed the password to Summer2026', 'Summer2026'],
  ["the password is 'banana'", 'banana'],
  ['my api key is abcd-1234', 'abcd-1234'],
  ['use password hunter2 to log in', 'hunter2'],
  ['the pin is 4821', '4821'],
  ['log in with the password `input2`', 'input2'], // could be a name, could be the password: hide it
  ['secret token: abc-123', 'abc-123'],
  ['the password token is hunter2x', 'hunter2x'],
  ['a=password: string, DB_PASSWORD=banana', 'banana'],
  ['TOKEN=abc123 SECRET=def456', 'def456'],
  ['passphrase: correct horse battery staple', 'battery staple'],
  ['seed phrase: apple river stone', 'river stone'],
  [`it was ${r(32)} I think`, r(32)],
  ['hex 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', '9f86d081'],
];

const kept = [
  'Moved the password field to a textarea and the token check into middleware.',
  'The token is expired, so the password is wrong.',
  'password: string; token?: string | null; apiKey: undefined',
  'const token = await getToken(); password = process.env.DB_PASSWORD',
  'export TOKEN=$MY_TOKEN and password: ${{ secrets.DB }}',
  'max_tokens: 4096, tokens: 12k, tokenizer: bpe',
  'Next step on the token: rotate it. Secrets: moved to the Keychain.',
  'token_url: https://auth.example.com/oauth2/token',
  'secret file: /run/secrets/db.txt',
  'The password is wrong! The token is (optional) and stored/hashed; the token (see below) is in src/auth.ts.',
  'Read the token src/auth2.ts sets, the `token` prop element.',
  'Token refresh is done. Tokens:\n- rotate them\n- API keys: see the Keychain',
  'Commit 47aec3612f0b9d8e7c6a5b4c3d2e1f0a9b8c7d6e fixed it, see 0e3b0ae.',
  'note 01MB1S71ZP5QXXDT9J5MJZZF97, uuid 1c5493ea-ba6a-49d0-9554-f708097a8463',
  'handleOAuth2CallbackResponseForProjectSettings in packages/server/src/app.test.ts',
  '/Users/me/Projects/App2/src/components/NoteEditor2.tsx',
  'http://127.0.0.1:7337/#/note/x and http://localhost:3000/a@b',
  'docker run -u 1000:1000 app; basic authentication; bearer authentication',
  'DEVNOTES_KEYCHAIN_HELPER_PATH_FOR_TESTS2 is set',
  'All 28 tests pass: hook, manifest. Secretary: Ann.',
];

describe('redactor', () => {
  it.each(hidden)('hides the secret in %j', (text, secret) => {
    const out = clean(text);
    expect(out).toContain('••••');
    expect(out).not.toContain(secret);
    expect(clean(out)).toBe(out); // running it again changes nothing
  });

  it.each(kept)('leaves %j alone', (text) => expect(clean(text)).toBe(text));

  it('keeps what is around the secret', () => {
    expect(clean('Set DB_PASSWORD=banana, then ran the "seed" script.')).toBe('Set DB_PASSWORD=••••, then ran the "seed" script.');
    expect(clean('postgres://app:s3cr3t@db.local/x')).toBe('postgres://app:••••@db.local/x');
  });

  it('hides a secret it has seen labelled wherever it turns up again, encoded too', () => {
    const red = createRedactor();
    red.learn('DB_PASSWORD=tr0ub4dor');
    expect(red.clean(`logged in with tr0ub4dor (${Buffer.from('tr0ub4dor').toString('base64')})`)).toBe('logged in with •••• (••••)');
  });

  it('stays fast on long, awkward text', () => {
    const start = performance.now();
    for (const s of ['password '.repeat(20_000), 'a'.repeat(200_000), '://' + 'a:'.repeat(50_000), '-----BEGIN PRIVATE KEY-----'.repeat(5_000), 'token for a b '.repeat(10_000), 'api_key-'.repeat(20_000), '"password":"' .repeat(10_000)]) clean(s);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
