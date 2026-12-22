import Link from "next/link";
import { TaskRecommender } from "@/components/TaskRecommender";
import { CodeSample } from "@/components/CodeSample";
import { Logo } from "@/components/Logo";
import { getMailPricing, getPricedModels } from "@/lib/pricing";
import { getUser } from "@/lib/supabase/server";

/**
 * Landing page.
 *
 * Dynamic rather than revalidated: the header shows a Dashboard link to
 * signed-in visitors, which means reading cookies, and a cached render would
 * serve one visitor's auth state to everyone. Prices still come from the
 * database on each render — one indexed read against a 24-row view.
 */
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [{ models, degraded }, user, mailPrice] = await Promise.all([
    getPricedModels(),
    // Signed-in visitors previously saw an identical page to signed-out ones,
    // so a successful sign-in that landed here looked like nothing happened.
    getUser().catch(() => null),
    getMailPricing(),
  ]);

  const featured = models.filter((m) => m.modality === "text").slice(0, 6);
  const extras = models.length - featured.length;

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-5">
        <Logo />
        <nav className="flex items-center gap-3 text-sm text-zinc-300 sm:gap-6">
          <a href="#pricing" className="hover:text-white">Pricing</a>
          <Link href="/docs" className="hover:text-white">Docs</Link>
          {user ? (
            <Link href="/dashboard" className="btn-primary">Dashboard</Link>
          ) : (
            <Link href="/login" className="btn-primary">Sign in</Link>
          )}
        </nav>
      </header>

      <section className="py-14 text-center sm:py-20">
        <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          AI and transactional email.
          <br />
          <span className="text-indigo-300">One developer account.</span>
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-zinc-400">
          Use either API or both. Manage keys, track requests and pay for what
          you use from one prepaid USD balance.
        </p>
      </section>

      <section id="pricing" aria-label="Products and pricing" className="grid scroll-mt-6 gap-4 pb-16 sm:grid-cols-2">
        {([
          { name: "AI", docs: "/docs", dashboard: "/dashboard/playground", action: "Try the playground",
            text: "Build a chatbot, extract data or generate embeddings. Switch between Claude, Llama and Nova with the OpenAI SDK.",
            rate: "Pay per input and output token. Rates vary by model.", anchor: "#models", detail: "Model pricing" },
          { name: "Mail", docs: "/docs/mail", dashboard: "/dashboard/mail", action: "Set up Mail",
            text: "Send sign-in links, receipts and order updates from your verified domain. Use our REST API or connect an existing app over SMTP.",
            rate: mailPrice, anchor: "#mail", detail: "Send an email" },
        ] as const).map(p => (
          <article key={p.name} className="card flex flex-col gap-4 sm:p-7">
            <h2 className="flex items-center gap-3 text-2xl font-semibold">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" className={p.name === "AI" ? "size-7 text-indigo-300" : "size-7 text-teal-300"}>
                {p.name === "AI" ? <path d="M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6"/> : <><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 9 7 9-7"/></>}
              </svg>Serve {p.name}
            </h2>
            <p className="flex-1 leading-relaxed text-zinc-300">{p.text}</p>
            <div className="border-t border-border pt-4 text-sm text-zinc-400">
              <p>{p.rate}</p>
              <a href={p.anchor} className="mt-2 inline-block text-zinc-200 underline underline-offset-4">{p.detail} ↓</a>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <Link href={p.dashboard} className="btn-primary">{p.action}</Link>
              <Link href={p.docs} className="text-sm hover:underline">{p.name} docs →</Link>
            </div>
          </article>
        ))}
      </section>

      <section id="mail" className="scroll-mt-6 pb-16">
        <h2 className="text-xl font-semibold">Send an order confirmation</h2>
        <p className="py-4 text-sm text-zinc-400">
          <Link className="text-teal-300 underline" href="/docs/mail#setup">Verify your domain and create a Mail key</Link>.
          Set SERVE_API_KEY on your server and replace the example addresses below.
        </p>
        <CodeSample product="mail" />
      </section>

      <section className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Not sure which model?</h2>
        <p className="pb-5 text-sm text-muted">
          Describe what you are building and we will rank the models with real costs.
        </p>
        <TaskRecommender />
      </section>

      <section id="quickstart" className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Call an AI model</h2>
        <p className="pb-5 text-sm text-muted">
          Change one line — the base URL. Works with the official OpenAI SDKs,
          LangChain, the Vercel AI SDK, Cursor and anything else that speaks the
          OpenAI protocol.
        </p>
        <CodeSample />
      </section>

      <section id="models" className="scroll-mt-6 overflow-x-auto pb-20">
        <h2 className="pb-1 text-xl font-semibold">Models &amp; pricing</h2>
        <p className="pb-5 text-sm text-muted">
          USD per million tokens. AI requests have a minimum charge of $0.001.
        </p>

        {degraded && (
          <p className="mb-4 rounded-lg border border-amber-900/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            Live pricing is temporarily unavailable; figures shown are estimates.
          </p>
        )}

        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Context</th>
                <th className="px-4 py-3 text-right font-medium">Input</th>
                <th className="px-4 py-3 text-right font-medium">Output</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {featured.map((m) => (
                <tr key={m.slug}>
                  <td className="px-4 py-3">
                    <div className="font-medium">{m.displayName}</div>
                    <code className="text-xs text-muted">{m.slug}</code>
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {(m.contextWindow / 1000).toFixed(0)}K
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs">
                    ${m.inputPer1M.toFixed(3)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs">
                    ${m.outputPer1M.toFixed(3)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {extras > 0 && (
          <p className="pt-3 text-xs text-muted">
            Plus {extras} more including embeddings.{" "}
            <Link href="/dashboard/models" className="underline hover:text-zinc-100">
              See the full catalog
            </Link>
            .
          </p>
        )}
      </section>

      <footer className="border-t border-border pt-8 text-xs text-muted">
        <p>
          Serve is an independent service and is not affiliated with or endorsed
          by Anthropic, Meta, Mistral AI, Cohere or Amazon Web Services. Models
          are served via Amazon Bedrock. All trademarks belong to their
          respective owners.
        </p>
      </footer>
    </main>
  );
}
