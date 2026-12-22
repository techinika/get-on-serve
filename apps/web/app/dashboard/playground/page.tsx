import { Playground } from "@/components/Playground";
import { getPricedModels } from "@/lib/pricing";

export const dynamic = "force-dynamic";

export default async function PlaygroundPage() {
  const { models } = await getPricedModels();

  // Chat-capable models only; embeddings have no conversational interface.
  // Prices come straight from the database view — the client does no markup
  // arithmetic, it only multiplies out token counts for display.
  const options = models
    .filter((m) => m.modality === "text")
    .map((m) => ({
      slug: m.slug,
      displayName: m.displayName,
      provider: m.provider,
      maxOutputTokens: m.maxOutputTokens,
      inputPer1M: m.inputPer1M,
      outputPer1M: m.outputPer1M,
    }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Playground</h1>
        <p className="pt-1 text-sm text-muted">
          Test any model before you write code. Requests run through the same
          gateway as the API and are billed from the same credit, so latency and
          cost here match production exactly.
        </p>
      </div>

      <Playground models={options} />
    </div>
  );
}
