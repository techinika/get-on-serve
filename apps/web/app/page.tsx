import Link from "next/link";
import { TaskRecommender } from "@/components/TaskRecommender";
import { CodeSample } from "@/components/CodeSample";
import { Logo } from "@/components/Logo";
import { getPricedModels } from "@/lib/pricing";

/**
 * Landing page.
 *
 * Revalidated rather than fully static: prices come from the database, so a
 * price change should reach the page without a redeploy, but it must not cost a
 * query on every visit.
 */
export const revalidate = 300;

export default async function HomePage() {
  const { models, degraded } = await getPricedModels();

  const featured = models.filter((m) => m.modality === "text").slice(0, 6);
  const extras = models.length - featured.length;

  return (
    <main className="mx-auto max-w-5xl px-6 py-16">
      <header className="flex items-center justify-between pb-20">
        <Logo />
        <nav className="flex items-center gap-6 text-sm text-muted">
          <Link href="/#models" className="hover:text-zinc-100">Models</Link>
          <Link href="/#pricing" className="hover:text-zinc-100">Pricing</Link>
          <Link href="/login" className="btn-primary">Get an API key</Link>
        </nav>
      </header>

      <section className="pb-16">
        <h1 className="max-w-3xl text-5xl font-semibold leading-[1.1] tracking-tight">
          Every Amazon Bedrock model.
          <br />
          <span className="text-muted">One API key. No AWS account.</span>
        </h1>
        <p className="mt-6 max-w-2xl text-lg text-muted">
          Claude, Nova, Llama and Mistral behind a single OpenAI-compatible
          endpoint. Change one line of code and you are running on Bedrock —
          no IAM roles, no region setup, no capacity requests.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link href="/login" className="btn-primary">Start with $0.25 free</Link>
          <Link href="/#quickstart" className="btn-secondary">See the 3-line setup</Link>
        </div>
      </section>

      {/* The recommender is the differentiator, so it goes above the fold. */}
      <section className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Not sure which model?</h2>
        <p className="pb-5 text-sm text-muted">
          Describe what you are building and we will rank the models with real costs.
        </p>
        <TaskRecommender />
      </section>

      <section id="quickstart" className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Drop-in compatible</h2>
        <p className="pb-5 text-sm text-muted">
          Works with the official OpenAI SDKs, LangChain, the Vercel AI SDK, Cursor
          and anything else that speaks the OpenAI protocol.
        </p>
        <CodeSample />
      </section>

      <section id="models" className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Models &amp; pricing</h2>
        <p className="pb-5 text-sm text-muted">
          USD per million tokens. Billed from your prepaid credit — no
          subscription, no minimum spend.
        </p>

        {degraded && (
          <p className="mb-4 rounded-lg border border-amber-900/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            Live pricing is temporarily unavailable; figures shown are estimates.
          </p>
        )}

        <div className="overflow-hidden rounded-xl border border-border">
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

      <section id="pricing" className="grid gap-4 pb-20 sm:grid-cols-3">
        {[
          {
            title: "Prepaid credits in USD",
            body: "Top up with M-Pesa or card via Pesapal. Your balance is held in USD, so what you are charged never drifts with exchange rates.",
          },
          {
            title: "Free cache hits",
            body: "Send cache: true and identical requests are served from the edge at zero token cost. We pass the whole saving to you.",
          },
          {
            title: "Automatic failover",
            body: "Pass a fallbacks list and we reroute around throttling and capacity errors before your request ever fails.",
          },
        ].map((f) => (
          <div key={f.title} className="card">
            <h3 className="pb-2 font-medium">{f.title}</h3>
            <p className="text-sm text-muted">{f.body}</p>
          </div>
        ))}
      </section>

      <footer className="border-t border-border pt-8 text-xs text-muted">
        <p>
          Serve is an independent service built on Amazon Bedrock. Not
          affiliated with or endorsed by Amazon Web Services, Anthropic, Meta or
          Mistral AI.
        </p>
      </footer>
    </main>
  );
}
