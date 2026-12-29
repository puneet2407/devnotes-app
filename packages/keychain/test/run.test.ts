import { describe, it, expect } from 'vitest';
import { fakeKeychain, maskValues, runMasked, DeniedError } from '../src/index.js';

const SECRET = 'sk_test_51Hq-PLAIN+value/=';

describe('masking', () => {
  it('masks the value and its base64, URL-encoded and JSON-escaped forms', () => {
    const b64 = Buffer.from(SECRET).toString('base64');
    const text = `a ${SECRET} b ${b64} c ${encodeURIComponent(SECRET)} d ${JSON.stringify({ k: 'q"' + SECRET })}`;
    const m = maskValues(text, [SECRET]);
    expect(m.text).not.toContain(SECRET);
    expect(m.text).not.toContain(b64);
    expect(m.text).not.toContain(encodeURIComponent(SECRET));
    expect(m.count).toBe(4);
  });
});

describe('runMasked', () => {
  it('gives the command the value and returns only ••••', async () => {
    const r = await runMasked({ command: 'echo "key=$API_KEY"; echo "err $API_KEY" >&2; printf %s "$API_KEY" | base64; exit 3', env: { API_KEY: SECRET } });
    expect(r.exitCode).toBe(3);
    expect(r.stdout).toBe('key=••••\n••••\n');
    expect(r.stderr).toBe('err ••••\n');
    expect(r.masked).toBe(3);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it('keeps the end of long output and never leaves part of a value at a cut', async () => {
    const r = await runMasked({ command: 'for i in $(seq 1 2000); do echo "line $i $API_KEY"; done', env: { API_KEY: SECRET }, maxOutput: 500 });
    expect(r.truncated).toBe(true);
    expect(r.stdout.endsWith('line 2000 ••••\n')).toBe(true);
    expect(r.stdout).not.toContain('sk_test');
  });

  it('times out', async () => {
    const r = await runMasked({ command: 'sleep 5', env: {}, timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.exitCode).toBeNull();
  });
});

describe('fakeKeychain', () => {
  it('asks before every read and copy, and clears the clipboard only if untouched', async () => {
    const kc = fakeKeychain({ approve: false });
    await kc.set('C1', SECRET);
    expect([...(await kc.has(['C1', 'C2']))]).toEqual(['C1']);
    await expect(kc.read(['C1'], 'show it')).rejects.toBeInstanceOf(DeniedError);
    kc.setApprove(true);
    expect((await kc.read(['C1'], 'show it')).get('C1')).toBe(SECRET);
    const { changeCount } = await kc.copy('C1', 'copy it');
    expect(await kc.clearClipboard(changeCount - 1)).toBe(false);
    expect(await kc.clearClipboard(changeCount)).toBe(true);
    expect(kc.clipboard().value).toBe('');
    expect(kc.prompts).toEqual(['show it', 'show it', 'copy it']);
  });
});

describe('helperKeychain (against a fake helper script)', async () => {
  const { mkdtemp, writeFile, chmod, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = (await import('node:path')).default;
  const { helperKeychain, KeychainError } = await import('../src/index.js');

  const fakeHelper = async (replyJson: string) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kc-'));
    const bin = path.join(dir, 'helper');
    // Records its arguments and stdin, then answers like the Swift helper.
    await writeFile(bin, `#!/bin/sh\necho "$#" > "${dir}/argc"\ncat > "${dir}/stdin"\necho '${replyJson}'\n`);
    await chmod(bin, 0o755);
    return { bin, argc: () => readFile(path.join(dir, 'argc'), 'utf8'), stdin: () => readFile(path.join(dir, 'stdin'), 'utf8') };
  };

  it('sends values on stdin, never as arguments', async () => {
    const h = await fakeHelper('{"ok":true}');
    await helperKeychain(h.bin).set('C1', SECRET, 'Stripe');
    expect((await h.argc()).trim()).toBe('0');
    expect(JSON.parse(await h.stdin())).toEqual({ op: 'set', id: 'C1', value: SECRET, label: 'Stripe' });
  });

  it('maps a refusal to DeniedError and other failures to KeychainError', async () => {
    await expect(helperKeychain((await fakeHelper('{"ok":false,"code":"denied","error":"Canceled by user."}')).bin).read(['C1'], 'r'))
      .rejects.toBeInstanceOf(DeniedError);
    await expect(helperKeychain((await fakeHelper('{"ok":false,"code":"missing","error":"No value stored for C1"}')).bin).read(['C1'], 'r'))
      .rejects.toMatchObject({ code: 'missing' });
    await expect(helperKeychain(null).has(['C1'])).rejects.toBeInstanceOf(KeychainError);
    const ok = await fakeHelper('{"ok":true,"values":{"C1":"v"}}');
    expect((await helperKeychain(ok.bin).read(['C1'], 'run “npm test”')).get('C1')).toBe('v');
    expect(JSON.parse(await ok.stdin()).reason).toBe('run “npm test”');
  });
});
