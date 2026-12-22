import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import { createCryptoVault, type CryptoVault } from "@autoup/core/crypto";
import {
  mediaAssets,
  platformConnections,
  publishJobs,
  publishLogs,
  SCHEMA_DDL_STATEMENTS,
  type AutoUpDb,
} from "@autoup/core/db";
import * as schema from "@autoup/core/db";
import { validateHashtags } from "@autoup/core/seo";
import {
  setAppContextForTests,
  setRequestDbRunnerForTests,
} from "@/lib/context";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as registerPost } from "@/app/api/auth/register/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as authMeGet } from "@/app/api/auth/me/route";
import { GET as workspacesGet, POST as workspacesPost } from "@/app/api/workspaces/route";
import { PATCH as workspacePatch } from "@/app/api/workspaces/[id]/route";
import {
  DELETE as connectionsDelete,
  GET as connectionsGet,
  POST as connectionsPost,
} from "@/app/api/connections/route";
import { GET as oauthStartGet } from "@/app/api/oauth/[provider]/start/route";
import { GET as oauthCallbackGet } from "@/app/api/oauth/[provider]/callback/route";
import { GET as rulesGet, PUT as rulesPut } from "@/app/api/rules/route";
import { POST as importGdrivePost } from "@/app/api/import/gdrive/route";
import { POST as importCommitPost } from "@/app/api/import/commit/route";
import { GET as jobsGet } from "@/app/api/jobs/route";
import { POST as jobRetryPost } from "@/app/api/jobs/[id]/retry/route";
import { POST as jobsRunNowPost } from "@/app/api/jobs/run-now/route";

const TEST_MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_SESSION_SECRET = "test-session-secret-with-plenty-of-entropy-123456";
const TEST_APP_URL = "http://localhost:3000";
const TEST_SPONSOR_URL = "https://github.com/sponsors/SonyLucky7";

const { privateKey: TEST_SA_PRIVATE_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const match = new RegExp(`${name}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ?? null;
}

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string | null;
  } = {}
): Request {
  const headers = new Headers();
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }
  return new Request(`${TEST_APP_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

const CLEAR_TABLES_SQL = [
  "DELETE FROM publish_logs",
  "DELETE FROM publish_jobs",
  "DELETE FROM media_assets",
  "DELETE FROM trend_snapshots",
  "DELETE FROM schedule_rules",
  "DELETE FROM platform_connections",
  "DELETE FROM workspaces",
  "DELETE FROM users",
] as const;

describe("autoup.dev web API routes", () => {
  let dbClient: Client;
  let db: AutoUpDb;
  let vault: CryptoVault;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeAll(async () => {
    dbClient = createClient({ url: ":memory:" });
    for (const stmt of SCHEMA_DDL_STATEMENTS) {
      await dbClient.execute(stmt);
    }
    db = drizzle(dbClient, { schema });
    vault = createCryptoVault(TEST_MASTER_KEY);
    fetchMock = vi.fn<typeof fetch>();
  });

  afterAll(async () => {
    setAppContextForTests(null);
    dbClient.close();
  });

  beforeEach(async () => {
    fetchMock.mockReset();
    setAppContextForTests({
      db,
      vault,
      sessionSecret: TEST_SESSION_SECRET,
      appUrl: TEST_APP_URL,
      sponsorUrl: TEST_SPONSOR_URL,
      oauthEnv: {
        googleClientId: "env-google-client-id",
        googleClientSecret: "env-google-client-secret",
        metaAppId: "env-meta-app-id",
        metaAppSecret: "env-meta-app-secret",
      },
      fetchImpl: fetchMock,
    });
    for (const stmt of CLEAR_TABLES_SQL) {
      await dbClient.execute(stmt);
    }
  });

  async function registerUser(email: string, password = "strongpassword123", name = "Creator") {
    const res = await registerPost(
      makeRequest("/api/auth/register", {
        method: "POST",
        body: { email, password, name },
      })
    );
    const cookieVal = extractCookieValue(res.headers.get("set-cookie"), "autoup_session");
    const json = (await res.json()) as {
      user: { id: string; email: string; name: string };
      workspace: { id: string; name: string; timezone: string; dryRun: boolean };
    };
    return {
      res,
      json,
      cookieHeader: cookieVal ? `autoup_session=${cookieVal}` : null,
      setCookie: res.headers.get("set-cookie"),
    };
  }

  it("returns ok from GET /api/health", async () => {
    const res = await healthGet();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      app: "autoup.dev",
      version: "0.1.0",
    });
  });

  it("rejects unauthenticated requests with 401", async () => {
    const fakeWsId = "11111111-1111-4111-8111-111111111111";
    const fakeJobId = "22222222-2222-4222-8222-222222222222";
    const responses = await Promise.all([
      authMeGet(makeRequest("/api/auth/me")),
      workspacesGet(makeRequest("/api/workspaces")),
      workspacesPost(
        makeRequest("/api/workspaces", { method: "POST", body: { name: "Unauth" } })
      ),
      workspacePatch(
        makeRequest(`/api/workspaces/${fakeWsId}`, {
          method: "PATCH",
          body: { name: "Unauth" },
        }),
        { params: Promise.resolve({ id: fakeWsId }) }
      ),
      connectionsGet(makeRequest(`/api/connections?workspaceId=${fakeWsId}`)),
      connectionsPost(
        makeRequest("/api/connections", {
          method: "POST",
          body: { workspaceId: fakeWsId, platform: "instagram", accessToken: "x" },
        })
      ),
      connectionsDelete(
        makeRequest(`/api/connections?id=${fakeJobId}&workspaceId=${fakeWsId}`, {
          method: "DELETE",
        })
      ),
      oauthStartGet(
        makeRequest(`/api/oauth/google/start?workspaceId=${fakeWsId}&platform=youtube`),
        { params: Promise.resolve({ provider: "google" }) }
      ),
      rulesGet(makeRequest(`/api/rules?workspaceId=${fakeWsId}`)),
      rulesPut(
        makeRequest("/api/rules", {
          method: "PUT",
          body: { workspaceId: fakeWsId, maxHashtags: 4 },
        })
      ),
      jobsGet(makeRequest(`/api/jobs?workspaceId=${fakeWsId}`)),
      jobRetryPost(
        makeRequest(`/api/jobs/${fakeJobId}/retry`, { method: "POST" }),
        { params: Promise.resolve({ id: fakeJobId }) }
      ),
      importGdrivePost(
        makeRequest("/api/import/gdrive", {
          method: "POST",
          body: { workspaceId: fakeWsId, folderUrlOrId: "abc123" },
        })
      ),
      importCommitPost(
        makeRequest("/api/import/commit", {
          method: "POST",
          body: { workspaceId: fakeWsId, items: [], platforms: ["instagram"] },
        })
      ),
      jobsRunNowPost(
        makeRequest("/api/jobs/run-now", {
          method: "POST",
          body: { workspaceId: fakeWsId },
        })
      ),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(401);
    }
  });

  it("registers user with default workspace/rules, handles login/me/logout, and rejects duplicates", async () => {
    const reg = await registerUser("alice@autoup.dev", "strongpassword123", "Alice");
    expect(reg.res.status).toBe(201);
    expect(reg.setCookie).toContain("autoup_session=");
    expect(reg.setCookie).toContain("HttpOnly");
    expect(reg.setCookie).toContain("SameSite=Lax");
    expect(reg.json.workspace.name).toBe("My Channel");
    expect(reg.json.workspace.timezone).toBe("Asia/Kolkata");
    expect(reg.json.workspace.dryRun).toBe(true);

    // Duplicate email -> 409
    const dupRes = await registerPost(
      makeRequest("/api/auth/register", {
        method: "POST",
        body: { email: "ALICE@autoup.dev", password: "anotherpassword", name: "Alice2" },
      })
    );
    expect(dupRes.status).toBe(409);

    // Weak password -> 400
    const weakRes = await registerPost(
      makeRequest("/api/auth/register", {
        method: "POST",
        body: { email: "short@autoup.dev", password: "short", name: "Short" },
      })
    );
    expect(weakRes.status).toBe(400);

    // Wrong password -> 401
    const badLogin = await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        body: { email: "alice@autoup.dev", password: "wrongpassword" },
      })
    );
    expect(badLogin.status).toBe(401);

    // Valid login -> 200 + session cookie
    const loginRes = await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        body: { email: "alice@autoup.dev", password: "strongpassword123" },
      })
    );
    expect(loginRes.status).toBe(200);
    const loginCookie = extractCookieValue(loginRes.headers.get("set-cookie"), "autoup_session");
    expect(loginCookie).toBeTruthy();

    // GET /api/auth/me
    const meRes = await authMeGet(
      makeRequest("/api/auth/me", { cookie: `autoup_session=${loginCookie}` })
    );
    expect(meRes.status).toBe(200);
    const meRaw = await meRes.text();
    expect(meRaw).not.toContain("passwordHash");
    expect(meRaw).not.toContain("scrypt:");
    const meJson = JSON.parse(meRaw) as {
      user: { id: string; email: string; name: string };
      workspaces: Array<{ id: string }>;
      sponsorUrl: string;
    };
    expect(meJson.user.email).toBe("alice@autoup.dev");
    expect(meJson.workspaces).toHaveLength(1);
    expect(meJson.sponsorUrl).toBe(TEST_SPONSOR_URL);

    // Default schedule rules
    const rulesRes = await rulesGet(
      makeRequest(`/api/rules?workspaceId=${reg.json.workspace.id}`, {
        cookie: reg.cookieHeader,
      })
    );
    expect(rulesRes.status).toBe(200);
    const rulesJson = (await rulesRes.json()) as {
      rule: {
        slotsJson: string[];
        platformsJson: string[];
        maxHashtags: number;
        lowercaseTagsOnly: boolean;
      };
    };
    expect(rulesJson.rule.slotsJson).toEqual(["12:30", "20:30"]);
    expect(rulesJson.rule.platformsJson).toEqual(["instagram", "youtube"]);
    expect(rulesJson.rule.maxHashtags).toBe(5);
    expect(rulesJson.rule.lowercaseTagsOnly).toBe(true);

    // Logout clears cookie
    const logoutRes = await logoutPost();
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("enforces tenant isolation across workspaces, connections, rules, imports, and jobs", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const bob = await registerUser("bob@autoup.dev");

    // Alice creates second workspace with encrypted webhook URL
    const createWsRes = await workspacesPost(
      makeRequest("/api/workspaces", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          name: "Car Clips",
          timezone: "UTC",
          dryRun: false,
          webhookUrl: "https://hooks.example.com/super-secret-webhook",
        },
      })
    );
    expect(createWsRes.status).toBe(201);
    const wsRaw = await createWsRes.text();
    expect(wsRaw).not.toContain("super-secret-webhook");
    expect(wsRaw).not.toContain("webhookUrlEncrypted");
    const createdWs = JSON.parse(wsRaw) as {
      workspace: { id: string; hasWebhook: boolean; dryRun: boolean };
    };
    expect(createdWs.workspace.hasWebhook).toBe(true);
    expect(createdWs.workspace.dryRun).toBe(false);

    // Alice patches workspace and clears webhook
    const patchWsRes = await workspacePatch(
      makeRequest(`/api/workspaces/${createdWs.workspace.id}`, {
        method: "PATCH",
        cookie: alice.cookieHeader,
        body: { name: "Car Clips 2", webhookUrl: "" },
      }),
      { params: Promise.resolve({ id: createdWs.workspace.id }) }
    );
    expect(patchWsRes.status).toBe(200);
    const patchedJson = (await patchWsRes.json()) as {
      workspace: { name: string; hasWebhook: boolean };
    };
    expect(patchedJson.workspace.name).toBe("Car Clips 2");
    expect(patchedJson.workspace.hasWebhook).toBe(false);

    // Bob tries accessing Alice's workspace -> 403/404
    const bobPatch = await workspacePatch(
      makeRequest(`/api/workspaces/${alice.json.workspace.id}`, {
        method: "PATCH",
        cookie: bob.cookieHeader,
        body: { name: "Hacked" },
      }),
      { params: Promise.resolve({ id: alice.json.workspace.id }) }
    );
    expect([403, 404]).toContain(bobPatch.status);

    const bobConns = await connectionsGet(
      makeRequest(`/api/connections?workspaceId=${alice.json.workspace.id}`, {
        cookie: bob.cookieHeader,
      })
    );
    expect([403, 404]).toContain(bobConns.status);

    const bobRules = await rulesGet(
      makeRequest(`/api/rules?workspaceId=${alice.json.workspace.id}`, {
        cookie: bob.cookieHeader,
      })
    );
    expect([403, 404]).toContain(bobRules.status);

    const bobJobs = await jobsGet(
      makeRequest(`/api/jobs?workspaceId=${alice.json.workspace.id}`, {
        cookie: bob.cookieHeader,
      })
    );
    expect([403, 404]).toContain(bobJobs.status);

    const bobRunNow = await jobsRunNowPost(
      makeRequest("/api/jobs/run-now", {
        method: "POST",
        cookie: bob.cookieHeader,
        body: { workspaceId: alice.json.workspace.id },
      })
    );
    expect([403, 404]).toContain(bobRunNow.status);

    // Seed connection + asset + job owned by Alice for cross-tenant mutation checks
    const aliceConnRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId: alice.json.workspace.id,
          platform: "instagram",
          accessToken: "alice_tok",
          igUserId: "alice_ig",
        },
      })
    );
    const aliceConn = (await aliceConnRes.json()) as { connection: { id: string } };
    const [aliceAsset] = await db
      .insert(mediaAssets)
      .values({
        workspaceId: alice.json.workspace.id,
        sourceType: "gdrive",
        sourceKey: "alice_src",
        filename: "alice.mp4",
      })
      .returning();
    const [aliceJob] = await db
      .insert(publishJobs)
      .values({
        workspaceId: alice.json.workspace.id,
        assetId: aliceAsset.id,
        connectionId: aliceConn.connection.id,
        platform: "instagram",
        slotKey: "2027-01-01 12:30",
        scheduledAt: new Date("2027-01-01T07:00:00Z"),
        nextRunAt: new Date("2027-01-01T07:00:00Z"),
        status: "FAILED",
      })
      .returning();

    const bobCrossTenant = await Promise.all([
      connectionsPost(
        makeRequest("/api/connections", {
          method: "POST",
          cookie: bob.cookieHeader,
          body: {
            workspaceId: alice.json.workspace.id,
            platform: "youtube",
            accessToken: "evil",
          },
        })
      ),
      connectionsDelete(
        makeRequest(
          `/api/connections?id=${aliceConn.connection.id}&workspaceId=${alice.json.workspace.id}`,
          { method: "DELETE", cookie: bob.cookieHeader }
        )
      ),
      oauthStartGet(
        makeRequest(
          `/api/oauth/google/start?workspaceId=${alice.json.workspace.id}&platform=youtube`,
          { cookie: bob.cookieHeader }
        ),
        { params: Promise.resolve({ provider: "google" }) }
      ),
      rulesPut(
        makeRequest("/api/rules", {
          method: "PUT",
          cookie: bob.cookieHeader,
          body: { workspaceId: alice.json.workspace.id, maxHashtags: 1 },
        })
      ),
      importGdrivePost(
        makeRequest("/api/import/gdrive", {
          method: "POST",
          cookie: bob.cookieHeader,
          body: { workspaceId: alice.json.workspace.id, folderUrlOrId: "folder_1" },
        })
      ),
      importCommitPost(
        makeRequest("/api/import/commit", {
          method: "POST",
          cookie: bob.cookieHeader,
          body: {
            workspaceId: alice.json.workspace.id,
            platforms: ["instagram"],
            items: [{ sourceKey: "x", filename: "x.mp4", bytesSize: 100 }],
          },
        })
      ),
      jobRetryPost(
        makeRequest(`/api/jobs/${aliceJob.id}/retry`, {
          method: "POST",
          cookie: bob.cookieHeader,
        }),
        { params: Promise.resolve({ id: aliceJob.id }) }
      ),
    ]);
    for (const res of bobCrossTenant) {
      expect([403, 404]).toContain(res.status);
    }
  });

  it("saves encrypted BYOK connections, returns strictly masked DTOs, upserts cleanly, and soft-disconnects without wiping jobs", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;
    const igSecret = "IG_SUPER_SECRET_TOKEN_XYZ_999";
    const byokClientSecret = "BYOK_GOOGLE_SECRET_ABC_888";

    // Save BYOK Instagram token
    const igRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "instagram",
          accountLabel: "@carlab",
          accessToken: igSecret,
          igUserId: "178414001",
        },
      })
    );
    expect(igRes.status).toBe(201);
    const igJson = (await igRes.json()) as { connection: { id: string; status: string } };
    expect(igJson.connection.status).toBe("CONNECTED");

    // Re-save Instagram -> updates in place (no duplicate row)
    const igUpdateRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "instagram",
          accountLabel: "@carlab_updated",
          accessToken: `${igSecret}_V2`,
          igUserId: "178414002",
        },
      })
    );
    expect(igUpdateRes.status).toBe(200);
    const igUpdateJson = (await igUpdateRes.json()) as {
      connection: { id: string; accountLabel: string };
    };
    expect(igUpdateJson.connection.id).toBe(igJson.connection.id);
    expect(igUpdateJson.connection.accountLabel).toBe("@carlab_updated");

    // Save Google Service Account JSON
    const saRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "gdrive",
          authMode: "service_account",
          serviceAccount: {
            client_email: "autoup-drive@demo.iam.gserviceaccount.com",
            private_key: TEST_SA_PRIVATE_KEY,
          },
        },
      })
    );
    expect(saRes.status).toBe(201);

    // Save BYOK OAuth app config for YouTube
    const ytByokRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientId: "byok-google-client-id",
          clientSecret: byokClientSecret,
        },
      })
    );
    expect(ytByokRes.status).toBe(201);

    // Verify GET returns strictly masked DTOs with zero secret leaks
    const listRes = await connectionsGet(
      makeRequest(`/api/connections?workspaceId=${workspaceId}`, {
        cookie: alice.cookieHeader,
      })
    );
    expect(listRes.status).toBe(200);
    const rawList = await listRes.text();
    expect(rawList).not.toContain(igSecret);
    expect(rawList).not.toContain("PRIVATE KEY");
    expect(rawList).not.toContain(byokClientSecret);
    expect(rawList).not.toContain("credentialsEncrypted");
    expect(rawList).not.toContain("byokAppConfigEncrypted");
    expect(rawList).not.toContain("v1:");

    const parsedList = JSON.parse(rawList) as {
      connections: Array<{
        id: string;
        platform: string;
        hasByokAppConfig: boolean;
        status: string;
      }>;
    };
    expect(parsedList.connections).toHaveLength(3);
    const ytConn = parsedList.connections.find((c) => c.platform === "youtube");
    expect(ytConn?.hasByokAppConfig).toBe(true);

    // Verify encrypted at rest in DB
    const [igRow] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, igJson.connection.id));
    expect(igRow.credentialsEncrypted.startsWith("v1:")).toBe(true);
    expect(igRow.credentialsEncrypted).not.toContain(igSecret);
    expect(vault.decryptJson<{ accessToken: string }>(igRow.credentialsEncrypted).accessToken).toBe(
      `${igSecret}_V2`
    );

    // Attach historical job + log to IG connection, then soft-disconnect
    const [asset] = await db
      .insert(mediaAssets)
      .values({
        workspaceId,
        sourceType: "gdrive",
        sourceKey: "drv_hist_1",
        filename: "clip_01.mp4",
      })
      .returning();
    const [job] = await db
      .insert(publishJobs)
      .values({
        workspaceId,
        assetId: asset.id,
        connectionId: igJson.connection.id,
        platform: "instagram",
        slotKey: "2026-12-25 12:30",
        scheduledAt: new Date("2026-12-25T07:00:00Z"),
        nextRunAt: new Date("2026-12-25T07:00:00Z"),
        status: "PUBLISHED",
      })
      .returning();
    await db.insert(publishLogs).values({
      jobId: job.id,
      level: "INFO",
      step: "publish",
      message: "Published reel",
    });

    const delRes = await connectionsDelete(
      makeRequest(`/api/connections?id=${igJson.connection.id}&workspaceId=${workspaceId}`, {
        method: "DELETE",
        cookie: alice.cookieHeader,
      })
    );
    expect(delRes.status).toBe(200);
    const [afterDelConn] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, igJson.connection.id));
    expect(afterDelConn.status).toBe("DISCONNECTED");
    expect(afterDelConn.credentialsEncrypted).toBe("");

    const remainingJobs = await db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.id, job.id));
    expect(remainingJobs).toHaveLength(1);
    const remainingLogs = await db
      .select()
      .from(publishLogs)
      .where(eq(publishLogs.jobId, job.id));
    expect(remainingLogs).toHaveLength(1);
  });

  it("handles Google and Meta OAuth start/callback with CSRF state cookie and rejects mismatched state", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    // Google YouTube start
    const gStartRes = await oauthStartGet(
      makeRequest(`/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(gStartRes.status).toBe(302);
    const gLocation = new URL(gStartRes.headers.get("location")!);
    expect(gLocation.hostname).toBe("accounts.google.com");
    expect(gLocation.searchParams.get("scope")).toContain(
      "https://www.googleapis.com/auth/youtube.upload"
    );
    const gState = gLocation.searchParams.get("state")!;
    const gStateCookie = extractCookieValue(
      gStartRes.headers.get("set-cookie"),
      "autoup_oauth_state"
    );
    expect(gStateCookie).toBe(gState);
    expect(gStartRes.headers.get("set-cookie")).toContain("HttpOnly");

    // Reject mismatched state with 400
    const badCbRes = await oauthCallbackGet(
      makeRequest(`/api/oauth/google/callback?code=fake&state=wrong-state`, {
        cookie: `${alice.cookieHeader}; autoup_oauth_state=${gStateCookie}`,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(badCbRes.status).toBe(400);

    // Valid Google callback exchanges code and stores encrypted tokens
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "google_access_tok_123",
          refresh_token: "google_refresh_tok_456",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/youtube.upload",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const gCbRes = await oauthCallbackGet(
      makeRequest(`/api/oauth/google/callback?code=g_code_123&state=${encodeURIComponent(gState)}`, {
        cookie: `autoup_oauth_state=${gStateCookie}`,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(gCbRes.status).toBe(302);
    expect(gCbRes.headers.get("location")).toContain(
      `/connections?workspaceId=${workspaceId}&connected=youtube`
    );
    expect(gCbRes.headers.get("set-cookie")).toContain("Max-Age=0");

    const [ytConn] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    expect(ytConn.platform).toBe("youtube");
    expect(ytConn.authMode).toBe("oauth");
    expect(ytConn.status).toBe("CONNECTED");
    const ytDecrypted = vault.decryptJson<{ accessToken: string; refreshToken: string }>(
      ytConn.credentialsEncrypted
    );
    expect(ytDecrypted.accessToken).toBe("google_access_tok_123");
    expect(ytDecrypted.refreshToken).toBe("google_refresh_tok_456");

    // Meta Instagram start + callback (short-lived -> 60-day exchange -> /me/accounts discovery)
    const mStartRes = await oauthStartGet(
      makeRequest(`/api/oauth/meta/start?workspaceId=${workspaceId}&platform=instagram`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "meta" }) }
    );
    expect(mStartRes.status).toBe(302);
    const mLocation = new URL(mStartRes.headers.get("location")!);
    const mScope = mLocation.searchParams.get("scope") ?? "";
    expect(mScope).toContain("instagram_basic");
    expect(mScope).toContain("instagram_content_publish");
    expect(mScope).toContain("pages_show_list");
    expect(mScope).toContain("pages_read_engagement");
    expect(mScope).toContain("pages_manage_posts");
    const mState = mLocation.searchParams.get("state")!;
    const mStateCookie = extractCookieValue(
      mStartRes.headers.get("set-cookie"),
      "autoup_oauth_state"
    );

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "meta_short_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "meta_long_tok_60d", expires_in: 5184000 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: "page_999",
                name: "CarLab Page",
                access_token: "page_tok_999",
                instagram_business_account: { id: "ig_777", username: "carlab_ig" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );

    const mCbRes = await oauthCallbackGet(
      makeRequest(`/api/oauth/meta/callback?code=m_code_1&state=${encodeURIComponent(mState)}`, {
        cookie: `autoup_oauth_state=${mStateCookie}`,
      }),
      { params: Promise.resolve({ provider: "meta" }) }
    );
    expect(mCbRes.status).toBe(302);
    expect(mCbRes.headers.get("location")).toContain(
      `/connections?workspaceId=${workspaceId}&connected=instagram`
    );

    const allConns = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    const igConn = allConns.find((c) => c.platform === "instagram")!;
    expect(igConn.externalAccountId).toBe("ig_777");
    expect(igConn.accountLabel).toBe("@carlab_ig");
    const igCreds = vault.decryptJson<{
      accessToken: string;
      pageId: string;
      pageAccessToken: string;
      igUserId: string;
    }>(igConn.credentialsEncrypted);
    expect(igCreds.accessToken).toBe("meta_long_tok_60d");
    expect(igCreds.pageId).toBe("page_999");
    expect(igCreds.pageAccessToken).toBe("page_tok_999");
    expect(igCreds.igUserId).toBe("ig_777");
  });

  it("validates and updates schedule rules", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    const badSlot = await rulesPut(
      makeRequest("/api/rules", {
        method: "PUT",
        cookie: alice.cookieHeader,
        body: { workspaceId, slotsJson: ["25:99"] },
      })
    );
    expect(badSlot.status).toBe(400);

    const badHashtags = await rulesPut(
      makeRequest("/api/rules", {
        method: "PUT",
        cookie: alice.cookieHeader,
        body: { workspaceId, maxHashtags: -1 },
      })
    );
    expect(badHashtags.status).toBe(400);

    const badGrace = await rulesPut(
      makeRequest("/api/rules", {
        method: "PUT",
        cookie: alice.cookieHeader,
        body: { workspaceId, graceMinutes: 0 },
      })
    );
    expect(badGrace.status).toBe(400);

    const updateRes = await rulesPut(
      makeRequest("/api/rules", {
        method: "PUT",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          slotsJson: ["09:00", "18:30"],
          platformsJson: ["instagram", "youtube"],
          maxHashtags: 5,
          lowercaseTagsOnly: true,
          igKeywordTemplate: "Watch {title} featuring {subjects}",
          graceMinutes: 120,
        },
      })
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      rule: { slotsJson: string[]; graceMinutes: number; igKeywordTemplate: string };
    };
    expect(updated.rule.slotsJson).toEqual(["09:00", "18:30"]);
    expect(updated.rule.graceMinutes).toBe(120);
    expect(updated.rule.igKeywordTemplate).toBe("Watch {title} featuring {subjects}");
  });

  it("previews Google Drive videos naturally sorted with IST slots and 5 lowercase hashtags", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    // Save Google Drive Service Account
    await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "gdrive",
          authMode: "service_account",
          serviceAccount: {
            client_email: "drive-bot@autoup.iam.gserviceaccount.com",
            private_key: TEST_SA_PRIVATE_KEY,
          },
        },
      })
    );

    // Mock SA token exchange + Drive folder list (out of order)
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "sa_drive_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: [
              { id: "f10", name: "reel_10_drift.mp4", size: "1024", mimeType: "video/mp4" },
              { id: "f2", name: "reel_2_bridge.mp4", size: "2048", mimeType: "video/mp4" },
              { id: "f1", name: "reel_1_jump.mp4", size: "3072", mimeType: "video/mp4" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );

    const previewRes = await importGdrivePost(
      makeRequest("/api/import/gdrive", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          folderUrlOrId: "https://drive.google.com/drive/folders/folder_abc123",
          platforms: ["instagram", "youtube"],
          category: "Cars",
        },
      })
    );
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      folderId: string;
      timezone: string;
      files: Array<{
        sourceKey: string;
        filename: string;
        slots: Record<string, { slotKey: string; scheduledAt: string }>;
        seo: Record<string, { caption: string; title: string; hashtags: string[] }>;
      }>;
    };
    expect(preview.folderId).toBe("folder_abc123");
    expect(preview.timezone).toBe("Asia/Kolkata");
    expect(preview.files.map((f) => f.filename)).toEqual([
      "reel_1_jump.mp4",
      "reel_2_bridge.mp4",
      "reel_10_drift.mp4",
    ]);

    for (const file of preview.files) {
      expect(file.slots.instagram.slotKey).toMatch(/^\d{4}-\d{2}-\d{2} (12:30|20:30)$/);
      const igTags = validateHashtags(file.seo.instagram.caption, {
        maxHashtags: 5,
        lowercaseOnly: true,
        exactCount: true,
      });
      expect(igTags).toHaveLength(5);
    }
    const slotKeys = preview.files.map((f) => f.slots.instagram.slotKey);
    expect(new Set(slotKeys).size).toBe(3);
  });

  it("commits bulk import jobs, deduplicates duplicate slot keys, and supports job listing, retry, and run-now", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    // Configure IG and YT connections
    await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "instagram",
          accessToken: "ig_tok_commit",
          igUserId: "ig_101",
        },
      })
    );
    await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          accessToken: "yt_tok_commit",
          externalAccountId: "yt_chan_1",
        },
      })
    );

    // Reject invalid IG override caption with uppercase tag
    const badOverrideRes = await importCommitPost(
      makeRequest("/api/import/commit", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platforms: ["instagram"],
          items: [
            {
              sourceKey: "drv_bad",
              filename: "bad.mp4",
              bytesSize: 500,
              overrides: {
                instagram: {
                  caption: "Test #Upper #two #three #four #five",
                },
              },
            },
          ],
        },
      })
    );
    expect(badOverrideRes.status).toBe(400);

    // Commit 2 items across instagram & youtube
    const commitRes = await importCommitPost(
      makeRequest("/api/import/commit", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platforms: ["instagram", "youtube"],
          items: [
            {
              sourceKey: "drv_1",
              filename: "reel_01_speed.mp4",
              bytesSize: 1000,
              mimeType: "video/mp4",
              title: "Speed Test",
              featuredSubjects: "Supra",
              category: "Cars",
            },
            {
              sourceKey: "drv_2",
              filename: "reel_02_jump.mp4",
              bytesSize: 2000,
              mimeType: "video/mp4",
              title: "Ramp Jump",
            },
          ],
        },
      })
    );
    expect(commitRes.status).toBe(201);
    const commitJson = (await commitRes.json()) as {
      assetsCreated: number;
      jobsCreated: number;
      skippedDuplicates: number;
      jobs: Array<{ id: string; platform: string; slotKey: string; scheduledAt: string }>;
    };
    expect(commitJson.assetsCreated).toBe(2);
    expect(commitJson.jobsCreated).toBe(4);
    expect(commitJson.skippedDuplicates).toBe(0);

    // Commit again with an explicit already-occupied slotKey -> skippedDuplicates = 1
    const firstIgJob = commitJson.jobs.find((j) => j.platform === "instagram")!;
    const dupCommitRes = await importCommitPost(
      makeRequest("/api/import/commit", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platforms: ["instagram"],
          items: [
            {
              sourceKey: "drv_dup",
              filename: "reel_dup.mp4",
              bytesSize: 500,
              slotKey: firstIgJob.slotKey,
              scheduledAt: firstIgJob.scheduledAt,
            },
          ],
        },
      })
    );
    expect(dupCommitRes.status).toBe(201);
    const dupCommitJson = (await dupCommitRes.json()) as {
      jobsCreated: number;
      skippedDuplicates: number;
    };
    expect(dupCommitJson.jobsCreated).toBe(0);
    expect(dupCommitJson.skippedDuplicates).toBe(1);

    // GET /api/jobs returns joined filename and logs
    await db.insert(publishLogs).values({
      jobId: firstIgJob.id,
      level: "INFO",
      step: "seo",
      message: "SEO generated",
    });

    const jobsListRes = await jobsGet(
      makeRequest(`/api/jobs?workspaceId=${workspaceId}`, {
        cookie: alice.cookieHeader,
      })
    );
    expect(jobsListRes.status).toBe(200);
    const jobsList = (await jobsListRes.json()) as {
      jobs: Array<{
        id: string;
        filename: string;
        logs: Array<{ message: string }>;
      }>;
    };
    expect(jobsList.jobs).toHaveLength(4);
    const listedFirst = jobsList.jobs.find((j) => j.id === firstIgJob.id)!;
    expect(listedFirst.filename).toBe("reel_01_speed.mp4");
    expect(listedFirst.logs[0]?.message).toBe("SEO generated");

    // Simulate failed job -> retry resets cleanly
    await db
      .update(publishJobs)
      .set({
        status: "FAILED",
        attempts: 3,
        lockedBy: "worker-1",
        lockedAt: new Date(),
        lastErrorCode: "RATE_LIMIT",
        lastErrorMessage: "Too many requests",
      })
      .where(eq(publishJobs.id, firstIgJob.id));

    const retryRes = await jobRetryPost(
      makeRequest(`/api/jobs/${firstIgJob.id}/retry`, {
        method: "POST",
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ id: firstIgJob.id }) }
    );
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as {
      job: {
        status: string;
        attempts: number;
        lockedBy: string | null;
        lockedAt: string | null;
        lastErrorCode: string | null;
        lastErrorMessage: string | null;
      };
    };
    expect(retryJson.job.status).toBe("QUEUED");
    expect(retryJson.job.attempts).toBe(0);
    expect(retryJson.job.lockedBy).toBeNull();
    expect(retryJson.job.lockedAt).toBeNull();
    expect(retryJson.job.lastErrorCode).toBeNull();
    expect(retryJson.job.lastErrorMessage).toBeNull();

    // POST /api/jobs/run-now advances future job's nextRunAt to now
    const ytJob = commitJson.jobs.find((j) => j.platform === "youtube")!;
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await db
      .update(publishJobs)
      .set({ nextRunAt: futureDate })
      .where(eq(publishJobs.id, ytJob.id));

    const beforeMs = Date.now();
    const runNowRes = await jobsRunNowPost(
      makeRequest("/api/jobs/run-now", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: { workspaceId, jobId: ytJob.id },
      })
    );
    expect(runNowRes.status).toBe(200);
    const runNowJson = (await runNowRes.json()) as { job: { id: string; nextRunAt: string } };
    expect(runNowJson.job.id).toBe(ytJob.id);
    const nextRunMs = new Date(runNowJson.job.nextRunAt).getTime();
    expect(nextRunMs).toBeGreaterThanOrEqual(beforeMs - 1000);
    expect(nextRunMs).toBeLessThanOrEqual(Date.now() + 5000);
  });

  it("guards retry against PUBLISHED/RUNNING jobs and wiped connections, validates empty rules, enforces BYOK isolation, token_uri allowlist, Drive OAuth refresh, Meta short-lived expiry, and atomic import/commit", async () => {
    const alice = await registerUser("alice@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    // 1. PUT /api/rules rejects empty update body with 400
    const emptyRulesRes = await rulesPut(
      makeRequest("/api/rules", {
        method: "PUT",
        cookie: alice.cookieHeader,
        body: { workspaceId },
      })
    );
    expect(emptyRulesRes.status).toBe(400);

    // 2. Reject non-Google serviceAccount.token_uri (SSRF guard)
    const evilSaRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "gdrive",
          authMode: "service_account",
          serviceAccount: {
            client_email: "drive@demo.iam.gserviceaccount.com",
            private_key: TEST_SA_PRIVATE_KEY,
            token_uri: "https://evil.example.com/token",
          },
        },
      })
    );
    expect(evilSaRes.status).toBe(400);

    // 3. Partial BYOK clientId without clientSecret never falls back to global env secret
    const partialByokRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientId: "tenant-only-client-id",
        },
      })
    );
    expect(partialByokRes.status).toBe(201);
    const partialStartRes = await oauthStartGet(
      makeRequest(`/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(partialStartRes.status).toBe(400);

    // 4. Partial BYOK update merges and preserves existing clientSecret
    await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientId: "tenant-client-1",
          clientSecret: "tenant-secret-preserve-me",
        },
      })
    );
    const mergeRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientId: "tenant-client-2",
        },
      })
    );
    expect(mergeRes.status).toBe(200);
    const [ytRow] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    const decryptedByok = vault.decryptJson<{ clientId: string; clientSecret: string }>(
      ytRow.byokAppConfigEncrypted!
    );
    expect(decryptedByok.clientId).toBe("tenant-client-2");
    expect(decryptedByok.clientSecret).toBe("tenant-secret-preserve-me");

    // 5. Meta OAuth callback falls back to ~3600s when short-lived exchange fails
    const mStartRes = await oauthStartGet(
      makeRequest(`/api/oauth/meta/start?workspaceId=${workspaceId}&platform=instagram`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "meta" }) }
    );
    const mState = new URL(mStartRes.headers.get("location")!).searchParams.get("state")!;
    const mCookie = extractCookieValue(mStartRes.headers.get("set-cookie"), "autoup_oauth_state");

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "meta_short_only" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "exchange_failed" }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));

    const beforeMetaMs = Date.now();
    const mCbRes = await oauthCallbackGet(
      makeRequest(`/api/oauth/meta/callback?code=mc&state=${encodeURIComponent(mState)}`, {
        cookie: `autoup_oauth_state=${mCookie}`,
      }),
      { params: Promise.resolve({ provider: "meta" }) }
    );
    expect(mCbRes.status).toBe(302);
    const allAfterMeta = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    const igConn = allAfterMeta.find((c) => c.platform === "instagram")!;
    const ttlSeconds = (igConn.tokenExpiresAt!.getTime() - beforeMetaMs) / 1000;
    expect(ttlSeconds).toBeGreaterThan(3500);
    expect(ttlSeconds).toBeLessThan(3700);

    // 6. Expired Google Drive OAuth token refreshes and persists updated credentials
    const expiredAt = new Date(Date.now() - 60_000);
    await db.insert(platformConnections).values({
      workspaceId,
      platform: "gdrive",
      authMode: "oauth",
      status: "CONNECTED",
      accountLabel: "My Drive",
      externalAccountId: "drive-oauth-1",
      credentialsEncrypted: vault.encryptJson({
        accessToken: "old_drive_tok",
        refreshToken: "drive_refresh_tok",
        tokenExpiresAt: expiredAt.toISOString(),
      }),
      tokenExpiresAt: expiredAt,
    });
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "fresh_drive_tok_999",
            refresh_token: "rotated_refresh_tok_888",
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: [{ id: "d1", name: "clip_1.mp4", size: "500", mimeType: "video/mp4" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );
    const gdriveRefreshRes = await importGdrivePost(
      makeRequest("/api/import/gdrive", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: { workspaceId, folderUrlOrId: "folder_refresh_1" },
      })
    );
    expect(gdriveRefreshRes.status).toBe(200);
    const authHeader = new Headers(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1]?.headers).get(
      "authorization"
    );
    expect(authHeader).toBe("Bearer fresh_drive_tok_999");
    const connsAfterRefresh = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    const refreshedDrive = connsAfterRefresh.find((c) => c.platform === "gdrive")!;
    const refreshedCreds = vault.decryptJson<{ accessToken: string; refreshToken: string }>(
      refreshedDrive.credentialsEncrypted
    );
    expect(refreshedCreds.accessToken).toBe("fresh_drive_tok_999");
    expect(refreshedCreds.refreshToken).toBe("rotated_refresh_tok_888");
    expect(refreshedDrive.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 3000 * 1000);

    // 7. POST /api/import/commit avoids explicit-vs-auto self-collision and orphan media_assets
    // Compute first auto slot matching rule (today/tomorrow) and pass that exact slot explicitly!
    const { computeSequentialSlots } = await import("@autoup/core/scheduler");
    const firstOpen = computeSequentialSlots({
      count: 1,
      dailyTimes: ["12:30", "20:30"],
      timeZone: "Asia/Kolkata",
    })[0];

    const mixedRes = await importCommitPost(
      makeRequest("/api/import/commit", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platforms: ["instagram"],
          items: [
            {
              sourceKey: "auto_sibling",
              filename: "auto.mp4",
              bytesSize: 100,
            },
            {
              sourceKey: "explicit_sibling",
              filename: "explicit.mp4",
              bytesSize: 100,
              slotKey: firstOpen.slotKey,
              scheduledAt: firstOpen.scheduledAt.toISOString(),
            },
          ],
        },
      })
    );
    expect(mixedRes.status).toBe(201);
    const mixedJson = (await mixedRes.json()) as {
      assetsCreated: number;
      jobsCreated: number;
      skippedDuplicates: number;
      jobs: Array<{ slotKey: string }>;
    };
    expect(mixedJson.assetsCreated).toBe(2);
    expect(mixedJson.jobsCreated).toBe(2);
    expect(mixedJson.skippedDuplicates).toBe(0);
    expect(new Set(mixedJson.jobs.map((j) => j.slotKey)).size).toBe(2);

    // Duplicate-only commit creates ZERO orphaned media_assets
    const assetsBeforeDup = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.workspaceId, workspaceId));
    const dupOnlyRes = await importCommitPost(
      makeRequest("/api/import/commit", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platforms: ["instagram"],
          items: [
            {
              sourceKey: "orphan_candidate",
              filename: "orphan.mp4",
              bytesSize: 100,
              slotKey: firstOpen.slotKey,
              scheduledAt: firstOpen.scheduledAt.toISOString(),
            },
          ],
        },
      })
    );
    expect(dupOnlyRes.status).toBe(201);
    const dupOnlyJson = (await dupOnlyRes.json()) as {
      assetsCreated: number;
      jobsCreated: number;
      skippedDuplicates: number;
    };
    expect(dupOnlyJson.assetsCreated).toBe(0);
    expect(dupOnlyJson.jobsCreated).toBe(0);
    expect(dupOnlyJson.skippedDuplicates).toBe(1);
    const assetsAfterDup = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.workspaceId, workspaceId));
    expect(assetsAfterDup).toHaveLength(assetsBeforeDup.length);

    // 8. Retry rejects PUBLISHED and RUNNING with 409, and guards wiped-connection reconnect
    const [targetJob] = await db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.workspaceId, workspaceId));

    for (const blockedStatus of ["PUBLISHED", "RUNNING"] as const) {
      await db
        .update(publishJobs)
        .set({ status: blockedStatus })
        .where(eq(publishJobs.id, targetJob.id));
      const blockedRes = await jobRetryPost(
        makeRequest(`/api/jobs/${targetJob.id}/retry`, {
          method: "POST",
          cookie: alice.cookieHeader,
        }),
        { params: Promise.resolve({ id: targetJob.id }) }
      );
      expect(blockedRes.status).toBe(409);
    }

    // Soft-disconnected empty-credential connection stays DISCONNECTED on reconnect: true
    await db
      .update(platformConnections)
      .set({ status: "DISCONNECTED", credentialsEncrypted: "" })
      .where(eq(platformConnections.id, igConn.id));
    await db
      .update(publishJobs)
      .set({ status: "NEEDS_ACTION" })
      .where(eq(publishJobs.id, targetJob.id));

    const wipedRetryRes = await jobRetryPost(
      makeRequest(`/api/jobs/${targetJob.id}/retry`, {
        method: "POST",
        cookie: alice.cookieHeader,
        body: { reconnect: true },
      }),
      { params: Promise.resolve({ id: targetJob.id }) }
    );
    expect(wipedRetryRes.status).toBe(200);
    const [stillDisconnected] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, igConn.id));
    expect(stillDisconnected.status).toBe("DISCONNECTED");

    // NEEDS_ACTION connection with non-empty credentials reconnects cleanly
    await db
      .update(platformConnections)
      .set({
        status: "NEEDS_ACTION",
        credentialsEncrypted: vault.encryptJson({ accessToken: "valid_again" }),
        lastError: "Token check needed",
      })
      .where(eq(platformConnections.id, igConn.id));
    await db
      .update(publishJobs)
      .set({ status: "NEEDS_ACTION" })
      .where(eq(publishJobs.id, targetJob.id));

    const reconnectRes = await jobRetryPost(
      makeRequest(`/api/jobs/${targetJob.id}/retry`, {
        method: "POST",
        cookie: alice.cookieHeader,
        body: { reconnect: true },
      }),
      { params: Promise.resolve({ id: targetJob.id }) }
    );
    expect(reconnectRes.status).toBe(200);
    const [reconnected] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, igConn.id));
    expect(reconnected.status).toBe("CONNECTED");
    expect(reconnected.lastError).toBeNull();

    // QUEUED job with reconnect: true returns 409 and leaves NEEDS_ACTION connection untouched
    await db
      .update(platformConnections)
      .set({
        status: "NEEDS_ACTION",
        credentialsEncrypted: vault.encryptJson({ accessToken: "needs_reauth" }),
        lastError: "Reauth required",
      })
      .where(eq(platformConnections.id, igConn.id));
    await db
      .update(publishJobs)
      .set({ status: "QUEUED" })
      .where(eq(publishJobs.id, targetJob.id));

    const queuedRetryRes = await jobRetryPost(
      makeRequest(`/api/jobs/${targetJob.id}/retry`, {
        method: "POST",
        cookie: alice.cookieHeader,
        body: { reconnect: true },
      }),
      { params: Promise.resolve({ id: targetJob.id }) }
    );
    expect(queuedRetryRes.status).toBe(409);
    const [stillNeedsAction] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, igConn.id));
    expect(stillNeedsAction.status).toBe("NEEDS_ACTION");
    expect(stillNeedsAction.lastError).toBe("Reauth required");
  });

  it("rejects unauthenticated requests and invalid OAuth callbacks before opening a database connection", async () => {
    const dbRunnerSpy = vi.fn(async () => {
      throw new Error("DB runner must not be called for invalid HMAC cookies or state");
    });

    const prevSessionSecret = process.env.AUTOUP_SESSION_SECRET;
    const prevMasterKey = process.env.AUTOUP_MASTER_KEY;
    const prevTursoUrl = process.env.TURSO_DATABASE_URL;
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.AUTOUP_SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.AUTOUP_MASTER_KEY = TEST_MASTER_KEY;
    process.env.TURSO_DATABASE_URL = "libsql://unused.turso.io";
    delete process.env.DATABASE_URL;

    setAppContextForTests(null);
    setRequestDbRunnerForTests(dbRunnerSpy);

    try {
      const missingRes = await authMeGet(makeRequest("/api/auth/me"));
      expect(missingRes.status).toBe(401);

      const tamperedRes = await authMeGet(
        makeRequest("/api/auth/me", { cookie: "autoup_session=bad.signature" })
      );
      expect(tamperedRes.status).toBe(401);

      const badOAuthRes = await oauthCallbackGet(
        makeRequest("/api/oauth/google/callback?code=abc&state=forged", {
          cookie: "autoup_oauth_state=different",
        }),
        { params: Promise.resolve({ provider: "google" }) }
      );
      expect(badOAuthRes.status).toBe(400);

      expect(dbRunnerSpy).not.toHaveBeenCalled();
    } finally {
      setRequestDbRunnerForTests(null);
      if (prevSessionSecret === undefined) delete process.env.AUTOUP_SESSION_SECRET;
      else process.env.AUTOUP_SESSION_SECRET = prevSessionSecret;
      if (prevMasterKey === undefined) delete process.env.AUTOUP_MASTER_KEY;
      else process.env.AUTOUP_MASTER_KEY = prevMasterKey;
      if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
      else process.env.TURSO_DATABASE_URL = prevTursoUrl;
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });

  it("caps password length at 256 characters on register and login and rejects unknown emails cleanly", async () => {
    const exactMax = "a".repeat(256);
    const tooLong = "a".repeat(257);

    const overRegister = await registerPost(
      makeRequest("/api/auth/register", {
        method: "POST",
        body: { email: "toolong@autoup.dev", password: tooLong, name: "Too Long" },
      })
    );
    expect(overRegister.status).toBe(400);

    const okRegister = await registerUser("exact256@autoup.dev", exactMax, "Exact");
    expect(okRegister.res.status).toBe(201);

    const okLogin = await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        body: { email: "exact256@autoup.dev", password: exactMax },
      })
    );
    expect(okLogin.status).toBe(200);

    const overLogin = await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        body: { email: "exact256@autoup.dev", password: tooLong },
      })
    );
    expect(overLogin.status).toBe(401);

    const unknownLogin = await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        body: { email: "nobody@autoup.dev", password: "somepassword123" },
      })
    );
    expect(unknownLogin.status).toBe(401);
  });

  it("fails closed on corrupt BYOK decryption and secret-only partial BYOK credentials", async () => {
    const alice = await registerUser("byok@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    // Secret-only Google BYOK must never fall back to server env-google-client-id
    const secretOnlyRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientSecret: "tenant-only-secret",
        },
      })
    );
    expect(secretOnlyRes.status).toBe(201);

    const secretOnlyStart = await oauthStartGet(
      makeRequest(`/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(secretOnlyStart.status).toBe(400);

    // Secret-only Meta BYOK must never fall back to server env-meta-app-id
    const metaSecretOnlyRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "instagram",
          appSecret: "tenant-only-meta-secret",
        },
      })
    );
    expect(metaSecretOnlyRes.status).toBe(201);

    const metaSecretOnlyStart = await oauthStartGet(
      makeRequest(`/api/oauth/meta/start?workspaceId=${workspaceId}&platform=instagram`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "meta" }) }
    );
    expect(metaSecretOnlyStart.status).toBe(400);

    // Corrupt byokAppConfigEncrypted must fail closed (throw on OAuth start and return 500 on merge)
    const corruptValue = "v1:corrupt:corrupt:corrupt";
    const allConns = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId));
    const ytConn = allConns.find((c) => c.platform === "youtube")!;
    await db
      .update(platformConnections)
      .set({ byokAppConfigEncrypted: corruptValue })
      .where(eq(platformConnections.id, ytConn.id));

    await expect(
      oauthStartGet(
        makeRequest(`/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`, {
          cookie: alice.cookieHeader,
        }),
        { params: Promise.resolve({ provider: "google" }) }
      )
    ).rejects.toThrow(/decrypt/i);

    const corruptMergeRes = await connectionsPost(
      makeRequest("/api/connections", {
        method: "POST",
        cookie: alice.cookieHeader,
        body: {
          workspaceId,
          platform: "youtube",
          clientId: "should-not-overwrite",
        },
      })
    );
    expect(corruptMergeRes.status).toBe(500);

    const [ytAfter] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, ytConn.id));
    expect(ytAfter.byokAppConfigEncrypted).toBe(corruptValue);
  });

  it("exposes OAuth provider readiness & redirect URIs on GET /api/connections and redirects browser OAuth start when BYOK keys are missing", async () => {
    setAppContextForTests({
      db,
      vault,
      sessionSecret: TEST_SESSION_SECRET,
      appUrl: "https://app.autoupdev.workers.dev",
      sponsorUrl: TEST_SPONSOR_URL,
      oauthEnv: {},
      fetchImpl: fetchMock,
    });

    const alice = await registerUser("byok-ux@autoup.dev");
    const workspaceId = alice.json.workspace.id;

    const connsRes = await connectionsGet(
      makeRequest(`/api/connections?workspaceId=${workspaceId}`, {
        cookie: alice.cookieHeader,
      })
    );
    expect(connsRes.status).toBe(200);
    expect(connsRes.headers.get("cache-control")).toBe("no-store");
    const connsJson = (await connsRes.json()) as {
      connections: unknown[];
      oauthProviders: { google: boolean; meta: boolean };
      redirectUris: { google: string; meta: string };
    };
    expect(connsJson.oauthProviders).toEqual({ google: false, meta: false });
    expect(connsJson.redirectUris).toEqual({
      google: "https://app.autoupdev.workers.dev/api/oauth/google/callback",
      meta: "https://app.autoupdev.workers.dev/api/oauth/meta/callback",
    });

    // Browser navigation (Accept: text/html) redirects cleanly to /connections?setup=youtube instead of raw JSON.
    const htmlReq = new Request(
      `${TEST_APP_URL}/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`,
      {
        headers: {
          cookie: alice.cookieHeader!,
          accept: "text/html,application/xhtml+xml",
        },
      }
    );
    const htmlRes = await oauthStartGet(htmlReq, { params: Promise.resolve({ provider: "google" }) });
    expect(htmlRes.status).toBe(302);
    const loc = new URL(htmlRes.headers.get("location")!);
    expect(loc.origin).toBe("https://app.autoupdev.workers.dev");
    expect(loc.pathname).toBe("/connections");
    expect(loc.searchParams.get("workspaceId")).toBe(workspaceId);
    expect(loc.searchParams.get("setup")).toBe("youtube");
    expect(loc.searchParams.get("error")).toContain("BYOK");

    // Non-HTML API caller still receives 400 JSON.
    const apiRes = await oauthStartGet(
      makeRequest(`/api/oauth/google/start?workspaceId=${workspaceId}&platform=youtube`, {
        cookie: alice.cookieHeader,
      }),
      { params: Promise.resolve({ provider: "google" }) }
    );
    expect(apiRes.status).toBe(400);
  });
});
