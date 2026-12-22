import Link from "next/link";
import { Logo } from "@/components/Logo";
import { CodeSample } from "@/components/CodeSample";
import { gatewayUrl } from "@/lib/gateway-url";
import { getMailPricing } from "@/lib/pricing";

export const metadata = {
  title: "Mail API reference",
  description: "Verify your sending domain, create a Serve Mail key and send transactional email with cURL, Node.js or Python.",
};

const fields = [
  ["from", "String, required", "A verified sender, such as Orders <orders@mail.example.com>."],
  ["to, cc, bcc", "String or array of strings", "Include at least one recipient across these fields. The combined limit is 50. Bcc addresses are hidden from the other recipients."],
  ["subject", "String, required", "The subject line shown in the inbox."],
  ["text, html", "Strings", "Provide at least one body. Send both to support recipients who prefer plain text."],
  ["reply_to", "String or array of strings", "Where replies should go, for example support@example.com."],
  ["tags", "Array of objects", 'Optional labels, for example [{"name":"type","value":"receipt"}].'],
];

const errors = [
  ["400", "Invalid request", "Check addresses, subject, message body and recipient count."],
  ["401", "Invalid or missing key", "Check the Bearer header and confirm that the key is active."],
  ["402", "Insufficient credit or key cap reached", "Check your shared balance and the key’s spend cap."],
  ["403", "product_not_enabled", "Turn on Mail in Settings."],
  ["403", "product_not_in_scope", "Replace the AI-only key with a Mail key."],
  ["403", "no_verified_sender / sender_not_verified", "Check verification and make sure the From address uses your verified domain."],
  ["409", "Identity conflict", "Check whether another account has registered the domain or you have reached the 25-identity limit."],
  ["429", "Rate or sending limit", "Pause sending and check the retry guidance in error.message."],
];

function Reference({ rows }: { rows: string[][] }) {
  return <dl className="divide-y divide-border rounded-xl border border-border bg-surface">
    {rows.map(([name, type, detail]) => (
      <div key={name + type} className="grid gap-2 p-4 sm:grid-cols-[35%_1fr]">
        <dt className="break-anywhere"><code className="text-teal-300">{name}</code><span className="block text-xs text-zinc-400">{type}</span></dt>
        <dd className="break-anywhere">{detail}</dd>
      </div>
    ))}
  </dl>;
}

export default async function MailDocs() {
  const price = await getMailPricing();
  const host = process.env.SMTP_HOST || "<SMTP host from Integrations>";
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <header className="mb-12 flex items-center justify-between">
        <Link href="/" aria-label="Serve home"><Logo /></Link>
        <Link href="/dashboard/mail" className="btn-secondary">Open Mail →</Link>
      </header>
      <nav aria-label="Product documentation" className="mb-6 flex gap-5 text-sm">
        <Link href="/docs">AI API</Link>
        <Link href="/docs/mail" aria-current="page" className="text-teal-300 underline underline-offset-4">Mail API</Link>
      </nav>
      <h1 className="text-3xl font-semibold tracking-tight">Mail API reference</h1>
      <p className="mt-3 text-zinc-400">Send transactional email from your server using a verified domain.</p>
      <nav aria-label="On this page" className="my-8 flex flex-wrap gap-4 border-y border-border py-4 text-sm text-teal-300">
        <a href="#setup">Setup</a><a href="#smtp">SMTP</a><a href="#send">REST API</a><a href="#fields">Fields</a>
        <a href="#identities">Sender identities</a><a href="#billing">Pricing</a><a href="#errors">Errors</a>
      </nav>
      <div className="space-y-12 text-sm leading-6 text-zinc-300 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_a]:text-teal-300 [&_a]:underline [&_section]:scroll-mt-6 [&_section]:space-y-4">
        <section id="setup">
          <h2>Set up your sender</h2>
          <ol className="list-decimal space-y-3 pl-5 marker:text-teal-300">
            <li>Enable Mail in <Link href="/dashboard/settings?workspace=mail">Mail settings</Link>. Switching workspaces alone does not enable sending.</li>
            <li>Open <Link href="/dashboard/mail">Sending domains</Link> and add a domain you control, such as <code>mail.example.com</code>.</li>
            <li>Publish all three DKIM CNAME records at your DNS provider. If it appends your zone automatically, enter only the relative record name. Leave proxying off.</li>
            <li>Click <strong>Check now</strong> or wait for the hourly check. DNS changes can take up to 72 hours. Once verified, you can send as <code>orders@mail.example.com</code>.</li>
            <li>Choose <a href="#smtp">SMTP</a> or <Link href="/dashboard/keys?workspace=mail">create a REST key</Link>. For REST, save it as <code>SERVE_API_KEY</code> in your server environment. Keep credentials out of browser code and source control.</li>
            <li>Check your <Link href="/dashboard/billing?workspace=mail">prepaid balance</Link> before sending.</li>
          </ol>
        </section>
        <section id="smtp">
          <h2>Connect an app with SMTP</h2>
          <p>Open <Link href="/dashboard/keys?workspace=mail&tab=smtp">Mail → Integrations → SMTP</Link>, generate a login and save the password immediately. A REST key cannot be used for SMTP. Rotating a password keeps the username and invalidates the previous password.</p>
          <Reference rows={[
            ["Host", host, "Use the outgoing mail server shown under Integrations."],
            ["Port", "587 or 465", "Require STARTTLS on 587 or select implicit TLS (SSL/TLS) on 465. Keep certificate checks enabled."],
            ["Authentication", "LOGIN or PLAIN over TLS", "Use your generated SMTP username and password. Set the envelope sender and From address to the same verified address."],
          ]} />
          <p>For WordPress, choose Other SMTP in your mail plugin. For Laravel, configure the SMTP mailer with these environment variables:</p>
          <pre className="card overflow-auto text-xs"><code>{`MAIL_MAILER=smtp
MAIL_HOST=${host}
MAIL_PORT=587
MAIL_ENCRYPTION=tls
MAIL_USERNAME=your_smtp_username
MAIL_PASSWORD=your_smtp_password
MAIL_FROM_ADDRESS=orders@mail.example.com`}</code></pre>
          <p>Send a test to an inbox you control and check <Link href="/dashboard/requests?workspace=mail">Mail requests</Link> for SMTP. A 250 after DATA means accepted, not delivered. Check credentials on 535, sender matching on 553 and credit on 452. Connection tests that only authenticate do not send or bill a message.</p>
          <p>Submit plain text or HTML, up to 2 MiB and 50 recipients. Serve rebuilds the email from the sender, recipients, reply-to, subject and bodies. Custom headers are not retained. Attachments and inline files are rejected.</p>
        </section>
        <section id="send">
          <h2>Send your first email over REST</h2>
          <code className="break-anywhere block text-teal-300">POST {gatewayUrl}/v1/emails</code>
          <p>Replace the sender with your verified address and the recipient with an inbox you can check. Running the example sends a real email. The Node.js example uses built-in fetch; Python uses requests.</p>
          <CodeSample product="mail" />
          <h3 className="font-medium text-white">Example response · HTTP 200</h3>
          <pre className="card overflow-x-auto text-xs"><code>{`{
  "id": "example-message-id",
  "object": "email",
  "from": "Orders <orders@mail.example.com>",
  "to": ["customer@example.com"],
  "subject": "Order #1042 confirmed",
  "created_at": "2026-01-15T09:00:00.000Z"
}`}</code></pre>
          <p>A successful response means the provider accepted the message. It does not confirm inbox delivery. Save the message ID and the <code>x-request-id</code> response header. Use the latter to search <Link href="/dashboard/requests?workspace=mail">Mail requests</Link>.</p>
        </section>
        <section id="fields">
          <h2>Request fields</h2>
          <p>Send JSON with <code>Content-Type: application/json</code> and <code>Authorization: Bearer YOUR_MAIL_KEY</code>.</p>
          <Reference rows={fields} />
        </section>
        <section id="identities">
          <h2>Manage sender identities by API</h2>
          <p>Use the same gateway and authorization header. For every operation except GET, send a JSON body such as <code>{'{"identity":"mail.example.com"}'}</code>.</p>
          <Reference rows={[
            ["POST", "/v1/mail/identities", "Register a domain. Publish each CNAME in the returned dns_records array. A new identity returns HTTP 201."],
            ["GET", "/v1/mail/identities", "List your identities and their last recorded status in data."],
            ["POST", "/v1/mail/identities/verify", "Refresh verification. A pending status means the identity cannot send yet. Wait for verified."],
            ["DELETE", "/v1/mail/identities", "Remove an identity. Update any applications using it before removal."],
          ]} />
        </section>
        <section id="billing">
          <h2>Pricing and usage</h2>
          <p className="font-mono text-teal-300">{price}</p>
          <p>REST and SMTP use the same USD balance and rates. Each To, Cc or Bcc recipient counts once. The payload includes the subject, text and HTML in UTF-8 bytes, counted once per submission. Charges round up to whole microdollars before markup. See individual charges in <Link href="/dashboard/usage?workspace=mail">Mail usage</Link>.</p>
        </section>
        <section id="errors">
          <h2>Troubleshooting</h2>
          <p>Read <code>error.message</code> and <code>error.code</code> in the JSON response. If a request times out, check the request log before resending to avoid duplicate emails.</p>
          <Reference rows={errors} />
        </section>
      </div>
    </main>
  );
}
