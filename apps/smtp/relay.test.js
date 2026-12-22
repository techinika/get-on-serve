import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRelay } from './relay.js';

test('Authenticated submission over STARTTLS and implicit TLS', async t => {
  const dir = mkdtempSync(`${tmpdir()}/serve-test-`);
  t.after(() => rmSync(dir, { recursive: true }));
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1',
    '-keyout',`${dir}/key`,'-out',`${dir}/cert`], { stdio: 'ignore' });
  const tls = { key: readFileSync(`${dir}/key`), cert: readFileSync(`${dir}/cert`) };
  for (const secure of [false, true]) {
    const sent = [];
    const relay = createRelay({ secure, tls, host: 'localhost', gateway: 'https://gateway.test', secret: 'fixture',
      async request(url, init) {
        assert.equal(init.headers['x-relay-secret'], 'fixture');
        assert.equal(init.headers.authorization, `Bearer smtp-${'a'.repeat(24)}:${'b'.repeat(64)}`);
        if (url.endsWith('/auth')) return Response.json({ok:true});
        sent.push(JSON.parse(init.body));
        return sent.length === 1 ? Response.json({id:'accepted'}) : new Response(null,{status:403});
      } });
    relay.listen(0, '127.0.0.1');
    await once(relay.server, 'listening');
    try {
      await promisify(execFile)('python3',['-c', `
import smtplib, ssl
ctx=ssl.create_default_context(cafile='${dir}/cert')
addr=('127.0.0.1', ${relay.server.address().port})
if ${secure ? 'True' : 'False'}:
    s=smtplib.SMTP_SSL(*addr,context=ctx,timeout=6)
else:
    s=smtplib.SMTP(*addr,timeout=6)
    assert s.mail('me@example.org')[0] >= 500
    s.starttls(context=ctx)
s.login('smtp-'+'a'*24,'b'*64)
msg='From: Me <me@example.org>\\r\\nTo: other@example.org\\r\\nSubject: Test\\r\\n\\r\\nHello'
for i in range(2):
    try:
        s.sendmail('me@example.org',['private@example.org'],msg)
        assert i==0
    except smtplib.SMTPDataError as e:
        assert e.smtp_code==553 and i==1
s.quit()`]);
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[0].bcc, ['private@example.org']);
      assert.deepEqual(sent[0].to, []);
    } finally { relay.close(); }
  }
});
