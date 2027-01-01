import { readRelayModels } from "../src/lib/gateway/openrouter";

// Read-only check. No inference, prompt, credential output or publication.
async function main() {
  const models = await readRelayModels();
  const free = process.argv.includes("--free");
  const ids = process.argv.slice(2).filter((id) => id !== "--free");
  const selected = ids.map((id) => models.find((m) => m.id === id) ?? { id, unavailable: true });
  const freeIds = free
    ? models
        .filter((m) => m.id.endsWith(":free") && Number(m.input) === 0 && Number(m.output) === 0)
        .map((m) => m.id)
    : undefined;
  console.log(JSON.stringify({ eligibleTextCandidates: models.length, freeIds, selected }, null, 2));
  if (!models.length || selected.some((m) => "unavailable" in m)) process.exitCode = 1;
}

main().catch((error) => {
  const message =
    error instanceof Error &&
    /^OpenRouter (?:binding is unavailable|catalog returned HTTP \d+)$/.test(error.message)
      ? error.message
      : "Could not load the authenticated OpenRouter catalog.";
  console.error(message);
  process.exitCode = 1;
});
