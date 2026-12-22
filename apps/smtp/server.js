import { readFileSync } from 'node:fs';
import { createRelay } from './relay.js';

const tls = { key: readFileSync(process.env.TLS_KEY), cert: readFileSync(process.env.TLS_CERT) };
const listeners = [false, true].map(secure => {
  const relay = createRelay({ tls, secure, host: process.env.SMTP_HOST,
    gateway: process.env.GATEWAY_URL, secret: process.env.SMTP_RELAY_SECRET });
  const port = secure ? 2465 : 2587;
  relay.once('error', err => { if (err.syscall === 'listen') process.exit(1); });
  relay.listen(port, '0.0.0.0', () => console.log(`Serve Mail listening on ${port}`));
  return relay;
});
process.on('SIGTERM', () => listeners.forEach(relay => relay.close()));
