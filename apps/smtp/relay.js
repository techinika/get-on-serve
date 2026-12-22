import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const MAX_BYTES = 2 * 1024 * 1024;
const failure = (responseCode, message) => Object.assign(new Error(message), { responseCode });
const temporary = () => failure(451, 'Mail service unavailable. Try again later.');

// The envelope is authoritative for delivery. Never promote hidden recipients
// into To, or forward any recipients supplied only in the MIME headers.
export async function messageForGateway(raw, envelope) {
  const mail = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  if (mail.attachments.length) throw failure(554, 'Attachments and inline files are not supported.');
  const from = mail.from?.value[0];
  if (mail.headerLines.filter(h => h.key === 'from').length !== 1 || mail.from.value.length !== 1 ||
      !from?.address || from.address.toLowerCase() !== envelope.mailFrom.address.toLowerCase()) {
    throw failure(553, 'Use a single From address matching MAIL FROM.');
  }
  const addresses = header => [header].flat().flatMap(h => h?.value ?? []).map(v => v.address).filter(Boolean);
  const to = addresses(mail.to), cc = addresses(mail.cc);
  const result = { from: mail.from.text, subject: mail.subject, text: mail.text,
    html: mail.html || undefined, reply_to: addresses(mail.replyTo), to: [], cc: [], bcc: [] };
  for (const { address } of envelope.rcptTo) {
    const dest = to.includes(address) ? result.to : cc.includes(address) ? result.cc : result.bcc;
    dest.push(address);
  }
  return result;
}

export function createRelay({ tls, secure, host, gateway, secret, request = fetch }) {
  const url = new URL(gateway);
  if (url.protocol !== 'https:' || !secret || !tls.key || !tls.cert) throw Error('HTTPS gateway, relay secret and TLS files required');
  const sessions = new WeakMap();
  async function submit(action, credentials, data) {
    const res = await request(`${url.origin}/internal/smtp/${action}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { 'content-type': 'application/json', 'x-relay-secret': secret,
        authorization: `Bearer ${credentials}` },
      body: JSON.stringify(data ?? {}),
    });
    if (res.status === 401) throw failure(action === 'auth' ? 535 : 550, 'Invalid or revoked SMTP credentials.');
    if (res.status === 402) throw failure(452, 'Insufficient credit or spend cap reached.');
    if (res.status === 403) throw failure(action === 'auth' ? 535 : 553, 'Mail access or sender not authorized.');
    if (res.status === 400) throw failure(554, 'Invalid message. Check addresses, subject and message body.');
    if (!res.ok) throw temporary();
    const reply = await res.json();
    if (action === 'auth' ? reply.ok !== true : !reply.id) throw temporary();
    return reply;
  }
  const reject = (done, err) => done(err.responseCode ? err : temporary());
  const server = new SMTPServer({
    ...tls, name: host, secure, minVersion: 'TLSv1.2', size: MAX_BYTES, maxClients: 40,
    authMethods: ['PLAIN', 'LOGIN'], allowInsecureAuth: false, authOptional: false,
    hideSMTPUTF8: true, disableReverseLookup: true, socketTimeout: 90000,
    onAuth({ username, password }, session, done) {
      if (!session.secure || !/^smtp-[a-f0-9]{24}$/.test(username) || !/^[a-f0-9]{64}$/.test(password)) {
        return done(failure(535, 'Invalid SMTP credentials.'));
      }
      const credentials = `${username}:${password}`;
      submit('auth', credentials).then(() => {
        sessions.set(session, credentials);
        done(null, { user: username });
      }, err => reject(done, err));
    },
    onMailFrom(sender, session, done) {
      if (!sessions.has(session)) return done(failure(530, 'Authentication required.'));
      done(sender.address ? null : failure(553, 'Sender required.'));
    },
    onRcptTo(_recipient, session, done) {
      done(session.envelope.rcptTo.length >= 50 ? failure(452, 'Maximum 50 recipients.') : null);
    },
    onData(stream, session, done) {
      async function deliver() {
        const chunks = [];
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size <= MAX_BYTES) chunks.push(chunk);
        }
        if (size > MAX_BYTES || stream.sizeExceeded) throw failure(552, 'Maximum message size is 2 MiB.');
        const credentials = sessions.get(session);
        if (!credentials) throw failure(530, 'Authentication required.');
        const message = await messageForGateway(Buffer.concat(chunks), session.envelope);
        return submit('send', credentials, message);
      }
      deliver().then(({ id }) => done(null, `Accepted ${id}`), err => reject(done, err));
    },
  });
  server.on('error', err => console.error('SMTP error:', err.code));
  return server;
}
