import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * /api/admin/mail-health — the live mail-delivery report + one-click resend.
 *
 * GET resolves the transport with the REAL describeMailConfiguration (the
 * send path's own resolver), folds in the outbox depths, and lists recent
 * FAILED rows with their reasons. POST re-queues the most recent failure
 * with a fresh attempt budget and drains it now. ADMIN-only on both.
 */
const mockRequireAuth = vi.fn();
const mockEmailOutboxHealth = vi.fn();
const mockResendLatest = vi.fn();
const mockRequeueEmail = vi.fn();
const mockOutboxFindMany = vi.fn();

vi.mock("@/lib/api-guard", () => ({ requireAuth: mockRequireAuth }));
vi.mock("@/lib/email", () => ({
  describeMailConfiguration: vi.fn(() => ({
    transport: "smtp",
    from: "billing@your-domain.com",
    warnings: [],
  })),
}));
vi.mock("@/lib/email-outbox", () => ({
  emailOutboxHealth: mockEmailOutboxHealth,
  resendLatestFailedOutboxEmail: mockResendLatest,
  requeueOutboxEmailById: mockRequeueEmail,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    emailOutbox: {
      findMany: mockOutboxFindMany,
    },
  },
}));

const route = await import("@/app/api/admin/mail-health/route");

function req(method: "GET" | "POST", body?: unknown): Request {
  return new Request("http://localhost/api/admin/mail-health", {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
}

const HEALTH = {
  pending: 1,
  sending: 0,
  sent: 10,
  failed: 2,
  stuck: 2,
  oldestPendingAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockEmailOutboxHealth.mockResolvedValue(HEALTH);
  mockOutboxFindMany.mockImplementation(
    async (args: { where?: { template?: string; status?: string } }) => {
      if (args?.where?.template === "invoice") {
        return [
          {
            id: "inv-row-1",
            to: "billing@example.com",
            status: "SENT",
            attempts: 1,
            maxAttempts: 5,
            lastError: null,
            transport: "smtp",
            params: { attachmentFilename: "INV-2026-001.pdf", attachmentBase64: "JVBERi0=" },
            createdAt: new Date("2026-09-25T12:00:00Z"),
            sentAt: new Date("2026-09-25T12:01:00Z"),
          },
        ];
      }
      return [
        {
          id: "row-1",
          to: "user@example.com",
          template: "verify_email",
          attempts: 5,
          maxAttempts: 5,
          lastError: "SMTP 550: recipient rejected",
          transport: "smtp",
          params: { attachmentFilename: "receipt.pdf" },
          updatedAt: new Date("2026-09-25T00:00:00Z"),
        },
      ];
    },
  );
  mockRequireAuth.mockResolvedValue({
    session: { user: { id: "admin-1", role: "ADMIN", tenantId: "t1" } },
    response: null,
  });
});

describe("GET /api/admin/mail-health", () => {
  it("returns 403 for non-admin sessions", async () => {
    mockRequireAuth.mockResolvedValue({
      session: { user: { id: "u", role: "CLIENT", tenantId: "t1" } },
      response: null,
    });
    const res = await route.GET(req("GET"));
    expect(res.status).toBe(403);
  });

  it("reports resolved transport, from sanity, queue depths, and failures", async () => {
    const res = await route.GET(req("GET"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.config).toEqual({
      transport: "smtp",
      from: "billing@your-domain.com",
      warnings: [],
      sandboxSender: false,
    });
    expect(body.outbox).toEqual(HEALTH);
    expect(body.recentFailed).toHaveLength(1);
    expect(body.recentFailed[0]).toMatchObject({
      to: "user@example.com",
      template: "verify_email",
      lastError: "SMTP 550: recipient rejected",
      attachmentFilename: "receipt.pdf",
    });
    expect(body.recentInvoiceEmails).toHaveLength(1);
    expect(body.recentInvoiceEmails[0]).toMatchObject({
      id: "inv-row-1",
      to: "billing@example.com",
      status: "SENT",
      attachmentFilename: "INV-2026-001.pdf",
      hasAttachment: true,
      transport: "smtp",
    });
    expect(mockOutboxFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { template: "invoice" }, take: 10 }),
    );
  });

  it("flags a sandbox from-address as insane", async () => {
    const { describeMailConfiguration } = await import("@/lib/email");
    (describeMailConfiguration as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      transport: "resend",
      from: "onboarding@resend.dev",
      warnings: ["sandbox"],
    });

    const res = await route.GET(req("GET"));
    const body = await res.json();
    expect(body.config.sandboxSender).toBe(true);
  });
});

describe("POST /api/admin/mail-health (one-click resend)", () => {
  it("returns 403 for non-admin sessions", async () => {
    mockRequireAuth.mockResolvedValue({
      session: { user: { id: "u", role: "CLIENT", tenantId: "t1" } },
      response: null,
    });
    const res = await route.POST(req("POST"));
    expect(res.status).toBe(403);
    expect(mockResendLatest).not.toHaveBeenCalled();
  });

  it("resends the latest failure and reports the outcome", async () => {
    mockResendLatest.mockResolvedValueOnce({
      status: "sent",
      id: "row-1",
      to: "user@example.com",
      template: "verify_email",
      transport: "smtp",
    });
    const res = await route.POST(req("POST"));
    const body = await res.json();
    expect(body.status).toBe("sent");
    expect(body.to).toBe("user@example.com");
  });

  it("answers 'none' when nothing has failed", async () => {
    mockResendLatest.mockResolvedValueOnce({ status: "none" });
    const res = await route.POST(req("POST"));
    const body = await res.json();
    expect(body.status).toBe("none");
  });

  it("requeues a specific invoice email from the history list", async () => {
    mockRequeueEmail.mockResolvedValueOnce({
      status: "queued",
      id: "new-row",
      to: "billing@example.com",
      template: "invoice",
    });
    const res = await route.POST(req("POST", { outboxId: "inv-row-1" }));
    expect(res.status).toBe(200);
    expect(mockRequeueEmail).toHaveBeenCalledWith("inv-row-1");
    expect(mockResendLatest).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({
      status: "queued",
      id: "new-row",
      template: "invoice",
    });
  });

  it("returns 404 when a requested invoice row no longer exists", async () => {
    mockRequeueEmail.mockResolvedValueOnce({ status: "none" });
    const res = await route.POST(req("POST", { outboxId: "gone" }));
    expect(res.status).toBe(404);
  });
});
