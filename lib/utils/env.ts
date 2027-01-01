export function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function hasEnvValue(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

export function getClerkAuthorizedParties(): string[] | undefined {
  const values = (process.env.CLERK_AUTHORIZED_PARTIES ?? "")
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  return values.length > 0 ? values : undefined;
}

// Clerk production sessions are bound to eventzeka.com. The Vercel frontend
// uses the guest library and hands account navigation to that origin.
export function getClerkPublishableKey(): string | undefined {
  return process.env.VERCEL === "1" ? undefined : process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
}

export function hasClerkEnv(): boolean {
  return Boolean(
    getClerkPublishableKey() &&
      hasEnvValue("CLERK_SECRET_KEY"),
  );
}

export function isProductionRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production"
  );
}

export function shouldFailClosedForAdminRoutes(): boolean {
  return isProductionRuntime() && !hasClerkEnv();
}

export function getOpenAiModelEnv(name: "OPENAI_REVIEW_MODEL" | "OPENAI_VISION_MODEL"): string {
  const configured = process.env[name]?.trim();
  if (configured) {
    return configured;
  }

  if (isProductionRuntime()) {
    throw new Error(`Missing required production environment variable: ${name}`);
  }

  return "gpt-6-luna";
}
