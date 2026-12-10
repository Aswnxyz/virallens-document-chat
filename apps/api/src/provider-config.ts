export const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";

type ProviderConfig =
  | { provider: "mock" }
  | { provider: "groq"; enabled: boolean; model: string; endpoint: string };

// Inspect readiness without retaining the credential in the returned configuration.
export function readProviderConfig(env: NodeJS.ProcessEnv): ProviderConfig {
  if (env.LLM_PROVIDER === "mock") return { provider: "mock" };
  if (env.LLM_PROVIDER && env.LLM_PROVIDER !== "groq") {
    throw new Error("LLM_PROVIDER must be groq or mock");
  }

  const apiKey = env.GROQ_API_KEY?.trim();
  return {
    provider: "groq",
    enabled: Boolean(apiKey && !apiKey.startsWith("<") && env.GROQ_FREE_TIER_CONFIRMED === "true"),
    model: env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL,
    endpoint: GROQ_ENDPOINT,
  };
}
