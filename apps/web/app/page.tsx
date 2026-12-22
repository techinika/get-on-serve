import Link from "next/link";
import { TaskRecommender } from "@/components/TaskRecommender";
import { CodeSample } from "@/components/CodeSample";
import { Logo } from "@/components/Logo";
import { getPricedModels } from "@/lib/pricing";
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
  const [{ models, degraded }, user] = await Promise.all([
    getPricedModels(),
    // Signed-in visitors previously saw an identical page to signed-out ones,
    // so a successful sign-in that landed here looked like nothing happened.
    getUser().catch(() => null),
  ]);

  const featured = models.filter((m) => m.modality === "text").slice(0, 6);
  const extras = models.length - featured.length;

  return (
    <main className="mx-auto max-w-5xl px-6 py-16">
      <header className="flex items-center justify-between pb-20">
        <Logo />
        <nav className="flex items-center gap-6 text-sm text-muted">
          <Link href="/#models" className="hover:text-zinc-100">Models</Link>
          <Link href="/#pricing" className="hover:text-zinc-100">Pricing</Link>
          <Link href="/docs" className="hover:text-zinc-100">Docs</Link>
          {user ? (
            <Link href="/dashboard" className="btn-primary">Dashboard</Link>
          ) : (
            <Link href="/login" className="btn-primary">Get an API key</Link>
          )}
        </nav>
      </header>

      <section className="pb-16">
        <h1 className="max-w-3xl text-5xl font-semibold leading-[1.1] tracking-tight">
          Every major AI model.
          <br />
          <span className="text-muted">One API key. No accounts to set up.</span>
        </h1>
        <p className="mt-6 max-w-2xl text-lg text-muted">
          Claude, Llama, Mistral and Command behind a single OpenAI-compatible
          endpoint. Pick whichever model suits the job and switch whenever you
          like — same key, same request shape, one bill.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          {user ? (
            <Link href="/dashboard" className="btn-primary">Go to dashboard</Link>
          ) : (
            <Link href="/login" className="btn-primary">Start with $0.25 free</Link>
          )}
          <Link href="/docs" className="btn-secondary">Read the docs</Link>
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
          Change one line — the base URL. Works with the official OpenAI SDKs,
          LangChain, the Vercel AI SDK, Cursor and anything else that speaks the
          OpenAI protocol.
        </p>
        <CodeSample />
      </section>

      <section id="models" className="pb-20">
        <h2 className="pb-1 text-xl font-semibold">Models &amp; pricing</h2>
        <p className="pb-5 text-sm text-muted">
          Every model here is reachable with the same key and the same request
          shape. USD per million tokens, billed from prepaid credit — no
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

      <section id="pricing" className="grid gap-4 pb-20 sm:grid-cols-2">
        {[
          {
            title: "No accounts to set up",
            body: "No cloud console, no IAM roles, no quota requests, no waiting for model access. Sign up, take a key, make a request.",
          },
          {
            title: "Prepaid credit in USD",
            body: "Top up by card or mobile money. Your balance is held in USD, so what you pay is exactly what you are credited.",
          },
          {
            title: "Free cache hits",
            body: "Send cache: true and identical requests are served from the edge at zero token cost. We pass the whole saving to you.",
          },
          {
            title: "Automatic failover",
            body: "Pass a fallbacks list and we reroute around throttling and capacity errors before your request ever fails.",
          },
          {
            title: "Switch models in one line",
            body: "Every model takes the same request shape, so comparing a cheap model against a frontier one is a one-word change.",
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
          Serve is an independent service and is not affiliated with or endorsed
          by Anthropic, Meta, Mistral AI, Cohere or Amazon Web Services. Models
          are served via Amazon Bedrock. All trademarks belong to their
          respective owners.
        </p>
      </footer>
    </main>
  );
}
