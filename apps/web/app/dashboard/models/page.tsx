import { getPricedModels } from "@/lib/pricing";

export const revalidate = 300;

export default async function ModelsPage() {
  const { models, degraded } = await getPricedModels();

  const groups = [
    { title: "Chat & reasoning", items: models.filter((m) => m.modality === "text") },
    { title: "Embeddings", items: models.filter((m) => m.modality === "embedding") },
  ];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Models</h1>
        <p className="pt-1 text-sm text-muted">
          Use the slug as the <code className="text-zinc-300">model</code> value in your
          requests. All prices are USD per million tokens and are exactly what you
          are billed — nothing is added at request time.
        </p>
      </div>

      {degraded && (
        <p className="rounded-lg border border-amber-900/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          Live pricing is temporarily unavailable; figures shown are estimates.
        </p>
      )}

      {groups.map((group) => (
        <section key={group.title}>
          <h2 className="pb-3 text-sm font-medium text-muted">{group.title}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {group.items.map((m) => (
              <div key={m.slug} className="card">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-medium">{m.displayName}</div>
                    <code className="text-xs text-muted">{m.slug}</code>
                  </div>
                  <span className="badge capitalize">{m.provider}</span>
                </div>

                <p className="pt-3 text-sm text-muted">{m.description}</p>

                <div className="flex flex-wrap gap-1.5 pt-3">
                  {m.capabilities.map((c) => (
                    <span key={c} className="badge">{c.replace(/_/g, " ")}</span>
                  ))}
                </div>

                <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-border pt-3 text-xs">
                  <div>
                    <dt className="text-muted">Input</dt>
                    <dd className="font-mono">${m.inputPer1M.toFixed(3)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Output</dt>
                    <dd className="font-mono">
                      {m.modality === "embedding" ? "—" : `$${m.outputPer1M.toFixed(3)}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Context</dt>
                    <dd className="font-mono">{(m.contextWindow / 1000).toFixed(0)}K</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
