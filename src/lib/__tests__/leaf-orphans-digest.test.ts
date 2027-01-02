import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";

/**
 * Scheduled ops digest for the leaf-sync orphan report.
 *
 * Pinned here:
 *   • fires only for the "Needs reconciliation" verdict — named rows nobody
 *     has retired (warn/ok stay quiet),
 *   • deduped per UTC day via the gitignored marker file,
 *   • recipients are every active admin, queued through the durable outbox
 *     (enqueueEmail) — never an inline transport call.
 */
vi.mock("@/lib/db", () => ({
  prisma: { user: { findMany: vi.fn() } },
}));
vi.mock("@/lib/email-outbox", () => ({
  enqueueEmail: vi.fn(async () => ({ id: "ob-1" })),
}));

const { enqueueEmail } = await import("@/lib/email-outbox");
const { prisma } = await import("@/lib/db");
const mod = await import("@/lib/leaf-orphans-digest");

let root = "";

function seedWatermark(report: unknown) {
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "data", "leaf-sync-watermark.json"),
    JSON.stringify({ orphanReport: report }, null, 2),
  );
}

function stubAdmins(
  admins: Array<Partial<{ id: string; email: string | null; tenantId: string | null }>>,
) {
  vi.mocked(prisma.user.findMany).mockResolvedValue(admins as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.LEAF_ORPHANS_WEBHOOK_URL;
  root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-orphan-digest-"));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  stubAdmins([{ id: "admin-1", email: "ops@example.com", tenantId: "tenant-1" }]);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const NAMED = {
  Session: { count: 97, samples: ["cmuS1 [userId=cmuU1]", "cmuS2 [userId=cmuU2]"] },
  SecurityEvent: { count: 2850, samples: ["cmuE1 [tenantId=cmuT1]"] },
};

describe("runLeafOrphansDigest", () => {
  it("queues one digest per admin when the report names unacknowledged rows", async () => {
    seedWatermark(NAMED);
    const result = await mod.runLeafOrphansDigest({ force: true });

    expect(result).toMatchObject({ queued: 1, namedRows: 3 });
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    const call = vi.mocked(enqueueEmail).mock.calls[0][0];
    expect(call.to).toBe("ops@example.com");
    expect(call.template).toBe("leaf_orphans_digest");
    expect(call.params).toMatchObject({ total: 2947 });
    expect(call.params!.tables).toEqual([
      "SecurityEvent: 2850 rows cannot sync",
      "Session: 97 rows cannot sync",
    ]);
    expect(call.params!.samples).toContain("cmuE1 [tenantId=cmuT1]");
  });

  it("stays silent for the warn verdict (counts remain, nothing named)", async () => {
    seedWatermark({ Session: { count: 3 } });
    const result = await mod.runLeafOrphansDigest({ force: true });

    expect(result).toMatchObject({ queued: 0, skipped: true, namedRows: 0 });
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it("stays silent when the report is clean", async () => {
    const result = await mod.runLeafOrphansDigest({ force: true });

    expect(result).toMatchObject({ queued: 0, skipped: true });
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it("dedupes per UTC day via the marker file", async () => {
    seedWatermark(NAMED);
    const now = new Date("2026-09-26T10:00:00Z");

    const first = await mod.runLeafOrphansDigest({ now, force: true });
    expect(first.queued).toBe(1);

    // Same day, no force: the marker file now holds 2026-09-26.
    const second = await mod.runLeafOrphansDigest({ now });
    expect(second).toMatchObject({ queued: 0, skipped: true });
    expect(enqueueEmail).toHaveBeenCalledTimes(1); // still just the first send

    // A new UTC day fires again.
    const nextDay = await mod.runLeafOrphansDigest({ now: new Date("2026-09-27T10:00:00Z") });
    expect(nextDay.queued).toBe(1);
    expect(enqueueEmail).toHaveBeenCalledTimes(2);
  });

  it("skips without a marker when the last send was a previous day", async () => {
    seedWatermark(NAMED);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "data", "leaf-orphans-digest-sent.json"),
      JSON.stringify({ day: "2026-09-25", at: "2026-09-25T02:00:00.000Z" }),
    );

    const result = await mod.runLeafOrphansDigest({ now: new Date("2026-09-26T02:00:00Z") });
    expect(result.queued).toBe(1);
  });

  it("has nothing to send when no admin has an email address", async () => {
    seedWatermark(NAMED);
    stubAdmins([{ id: "admin-1", email: null, tenantId: null }]);

    const result = await mod.runLeafOrphansDigest({ force: true });
    expect(result).toMatchObject({ queued: 0, skipped: true, reason: expect.any(String) });
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it("posts the digest to the configured webhook/Slack channel", async () => {
    seedWatermark(NAMED);
    const previousUrl = process.env.LEAF_ORPHANS_WEBHOOK_URL;
    const previousFetch = global.fetch;
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    process.env.LEAF_ORPHANS_WEBHOOK_URL = "https://hooks.example.test/slack";
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      const result = await mod.runLeafOrphansDigest({ force: true });
      expect(result.webhook).toEqual({ sent: true });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://hooks.example.test/slack");
      expect(init.method).toBe("POST");
      const payload = JSON.parse(String(init.body));
      expect(payload.text).toContain("Leaf-sync orphans need reconciliation");
      expect(payload.tables).toEqual([
        "SecurityEvent: 2850 rows cannot sync",
        "Session: 97 rows cannot sync",
      ]);
    } finally {
      global.fetch = previousFetch;
      if (previousUrl === undefined) delete process.env.LEAF_ORPHANS_WEBHOOK_URL;
      else process.env.LEAF_ORPHANS_WEBHOOK_URL = previousUrl;
    }
  });

  it("records send history and supports an operator resend", async () => {
    seedWatermark(NAMED);
    const now = new Date("2026-09-26T10:00:00Z");
    await mod.runLeafOrphansDigest({ now });
    await mod.resendLeafOrphansDigest({ now });

    expect(enqueueEmail).toHaveBeenCalledTimes(2);
    const history = await mod.readLeafOrphansDigestHistory();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ kind: "resend", recipients: 1, namedRows: 3 });
    expect(history[1]).toMatchObject({ kind: "scheduled", recipients: 1, namedRows: 3 });
  });

  it("retries transient webhook failures, signs payloads, and sends Slack blocks", async () => {
    const { createHmac } = await import("node:crypto");
    seedWatermark(NAMED);
    const previous = {
      url: process.env.LEAF_ORPHANS_WEBHOOK_URL,
      secret: process.env.LEAF_ORPHANS_WEBHOOK_SECRET,
      attempts: process.env.LEAF_ORPHANS_WEBHOOK_ATTEMPTS,
      base: process.env.LEAF_ORPHANS_WEBHOOK_RETRY_BASE_MS,
      fetch: global.fetch,
    };
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    process.env.LEAF_ORPHANS_WEBHOOK_URL = "https://hooks.example.test/slack";
    process.env.LEAF_ORPHANS_WEBHOOK_SECRET = "signing-secret";
    process.env.LEAF_ORPHANS_WEBHOOK_ATTEMPTS = "2";
    process.env.LEAF_ORPHANS_WEBHOOK_RETRY_BASE_MS = "0";
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      const result = await mod.runLeafOrphansDigest({ force: true });
      expect(result.webhook).toEqual({ sent: true });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const init = mockFetch.mock.calls[0][1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      const timestamp = headers["X-NextDashboard-Timestamp"];
      expect(timestamp).toMatch(/^\d+$/);
      const expected = createHmac("sha256", "signing-secret")
        .update(`${timestamp}.${init.body}`)
        .digest("hex");
      expect(headers["X-NextDashboard-Signature"]).toBe(`sha256=${expected}`);
      const payload = JSON.parse(String(init.body));
      expect(payload.blocks[0]).toMatchObject({
        type: "header",
        text: { text: "Leaf-sync orphans need reconciliation" },
      });
      expect(payload.blocks[1].type).toBe("section");
      const history = await mod.readLeafOrphansDigestHistory();
      expect(history[0].webhookAttempts).toBe(2);
      expect(history[0].channels.webhook).toBe(true);
    } finally {
      global.fetch = previous.fetch;
      if (previous.url === undefined) delete process.env.LEAF_ORPHANS_WEBHOOK_URL;
      else process.env.LEAF_ORPHANS_WEBHOOK_URL = previous.url;
      if (previous.secret === undefined) delete process.env.LEAF_ORPHANS_WEBHOOK_SECRET;
      else process.env.LEAF_ORPHANS_WEBHOOK_SECRET = previous.secret;
      if (previous.attempts === undefined) delete process.env.LEAF_ORPHANS_WEBHOOK_ATTEMPTS;
      else process.env.LEAF_ORPHANS_WEBHOOK_ATTEMPTS = previous.attempts;
      if (previous.base === undefined) delete process.env.LEAF_ORPHANS_WEBHOOK_RETRY_BASE_MS;
      else process.env.LEAF_ORPHANS_WEBHOOK_RETRY_BASE_MS = previous.base;
    }
  });

  it("paginates digest history newest first", async () => {
    const entries = [1, 2, 3].map((n) => ({
      at: `2026-09-2${n}T10:00:00.000Z`,
      day: `2026-09-2${n}`,
      kind: "scheduled" as const,
      recipients: 1,
      namedRows: n,
      channels: { email: 1, webhook: false },
    }));
    fs.mkdirSync(path.join(root, "data"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "data", "leaf-orphans-digest-sent.json"),
      JSON.stringify({ history: entries }),
    );
    const first = await mod.readLeafOrphansDigestHistoryPage({ limit: 2, offset: 0 });
    expect(first.total).toBe(3);
    expect(first.entries.map((e) => e.day)).toEqual(["2026-09-23", "2026-09-22"]);
    const second = await mod.readLeafOrphansDigestHistoryPage({ limit: 2, offset: 2 });
    expect(second.entries.map((e) => e.day)).toEqual(["2026-09-21"]);
  });
});

describe("digest helpers", () => {
  it("caps the sample list so one mega-report stays readable", async () => {
    const tables = {
      Session: { count: 20, samples: Array.from({ length: 20 }, (_, i) => `cmu${i} [userId=u]`) },
    };
    expect(mod.digestSamples(tables)).toHaveLength(12);
  });
});
