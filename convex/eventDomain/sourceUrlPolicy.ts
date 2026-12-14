import { DomainError } from "../../lib/domain/errors";
import { canonicalizeSourceUrl } from "../../lib/domain/source-url";

export function requireCanonicalInstagramPostUrl(
  value: string | null | undefined,
  context: string,
): string {
  const canonical = canonicalizeSourceUrl("instagram", value);
  if (!canonical.ok) {
    throw new DomainError(
      "SOURCE_URL_INVALID",
      `${context} requires a canonical Instagram post URL.`,
      {
        cause: canonical.error,
        details: { context },
      },
    );
  }
  return canonical.value.canonicalUrl;
}
