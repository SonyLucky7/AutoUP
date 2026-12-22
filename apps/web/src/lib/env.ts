export interface ServerEnv {
  databaseUrl: string;
  databaseAuthToken?: string;
  masterKey: string;
  sessionSecret: string;
  appUrl: string;
  sponsorUrl: string;
  googleClientId?: string;
  googleClientSecret?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  graphApiBaseUrl?: string;
  graphApiVersion?: string;
}

function optionalEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function getServerEnv(): ServerEnv {
  const databaseUrl = optionalEnv(process.env.TURSO_DATABASE_URL) ?? optionalEnv(process.env.DATABASE_URL);
  const databaseAuthToken = optionalEnv(process.env.TURSO_AUTH_TOKEN);
  const masterKey = optionalEnv(process.env.AUTOUP_MASTER_KEY);
  const sessionSecret = optionalEnv(process.env.AUTOUP_SESSION_SECRET);

  if (!databaseUrl) {
    throw new Error("TURSO_DATABASE_URL (or DATABASE_URL) environment variable is required");
  }
  if (!masterKey) {
    throw new Error("AUTOUP_MASTER_KEY environment variable is required");
  }
  if (!sessionSecret) {
    throw new Error("AUTOUP_SESSION_SECRET environment variable is required");
  }

  return {
    databaseUrl,
    databaseAuthToken,
    masterKey,
    sessionSecret,
    appUrl: optionalEnv(process.env.NEXT_PUBLIC_APP_URL) ?? "http://localhost:3000",
    sponsorUrl: optionalEnv(process.env.NEXT_PUBLIC_SPONSOR_URL) ?? "",
    googleClientId: optionalEnv(process.env.GOOGLE_CLIENT_ID),
    googleClientSecret: optionalEnv(process.env.GOOGLE_CLIENT_SECRET),
    metaAppId: optionalEnv(process.env.META_APP_ID),
    metaAppSecret: optionalEnv(process.env.META_APP_SECRET),
    graphApiBaseUrl: optionalEnv(process.env.GRAPH_API_BASE_URL),
    graphApiVersion: optionalEnv(process.env.GRAPH_API_VERSION),
  };
}
