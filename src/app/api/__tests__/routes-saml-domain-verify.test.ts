import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma, mockRequirePermission, mockVerifyOwnership, mockLogSecurityEvent } = vi.hoisted(
  () => ({
    mockPrisma: {
      ssoConnection: { findUnique: vi.fn(), update: vi.fn() },
      tenant: { findFirst: vi.fn() },
    },
    mockRequirePermission: vi.fn(),
    mockVerifyOwnership: vi.fn(),
    mockLogSecurityEvent: vi.fn(),
  }),
);

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/api-guard", () => ({ requirePermission: mockRequirePermission }));
vi.mock("@/lib/tenancy", () => ({ getTenantId: (s: any) => s?.user?.tenantId ?? null }));
vi.mock("@/lib/sso-domain-verification", () => ({
  verifySsoDomainOwnership: mockVerifyOwnership,
}));
vi.mock("@/lib/security-events", () => ({ logSecurityEvent: mockLogSecurityEvent }));

import * as verifyRoute from "../auth/saml/domains/verify/route";

function req(body?: unknown): Request {
  return {
    url: "http://localhost:3010/api/auth/saml/domains/verify",
    headers: { get: () => null },
    json: () => Promise.resolve(body),
  } as unknown as Request;
}

const connection = {
  id: "conn-1",
  tenantId: "tenant-1",
  emailDomains: ["acme.com", "acme.co.uk"],
  verifiedEmailDomains: ["acme.com"],
};

describe("POST /api/auth/saml/domains/verify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequirePermission.mockResolvedValue({
      session: { user: { id: "user-1", tenantId: "tenant-1" } },
      response: null,
    });
    mockPrisma.ssoConnection.findUnique.mockResolvedValue(connection);
    mockPrisma.ssoConnection.update.mockResolvedValue(connection);
    mockPrisma.tenant.findFirst.mockResolvedValue({ id: "tenant-1" });
  });

  it("returns the permission response when unauthorized", async () => {
    mockRequirePermission.mockResolvedValueOnce({
      session: null,
      response: new Response("Forbidden", { status: 403 }),
    });
    const res = await verifyRoute.POST(req({ domain: "acme.co.uk" }));
    expect(res.status).toBe(403);
  });

  it("rejects an invalid domain", async () => {
    const res = await verifyRoute.POST(req({ domain: "not a domain" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_EMAIL_DOMAIN");
  });

  it("returns 404 without an SSO connection", async () => {
    mockPrisma.ssoConnection.findUnique.mockResolvedValueOnce(null);
    const res = await verifyRoute.POST(req({ domain: "acme.co.uk" }));
    expect(res.status).toBe(404);
  });

  it("rejects a domain not configured on the connection", async () => {
    const res = await verifyRoute.POST(req({ domain: "other.example" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("DOMAIN_NOT_CONFIGURED");
    expect(mockVerifyOwnership).not.toHaveBeenCalled();
  });

  it("short-circuits without DNS when the domain is already verified", async () => {
    const res = await verifyRoute.POST(req({ domain: "acme.com" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ domain: "acme.com", verified: true });
    expect(mockVerifyOwnership).not.toHaveBeenCalled();
    expect(mockPrisma.ssoConnection.update).not.toHaveBeenCalled();
  });

  it("returns DNS_TXT_NOT_FOUND when the record is missing", async () => {
    mockVerifyOwnership.mockResolvedValueOnce({
      verified: false,
      record: {
        domain: "acme.co.uk",
        recordName: "_nextdashboard-sso.acme.co.uk",
        recordValue: "nextdashboard-sso-verify=token",
      },
    });
    const res = await verifyRoute.POST(req({ domain: "acme.co.uk" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("DNS_TXT_NOT_FOUND");
    expect(body.recordName).toBe("_nextdashboard-sso.acme.co.uk");
    expect(mockPrisma.ssoConnection.update).not.toHaveBeenCalled();
  });

  it("persists the verified domain when the TXT value matches", async () => {
    mockVerifyOwnership.mockResolvedValueOnce({
      verified: true,
      record: {
        domain: "acme.co.uk",
        recordName: "_nextdashboard-sso.acme.co.uk",
        recordValue: "nextdashboard-sso-verify=token",
      },
    });
    const res = await verifyRoute.POST(req({ domain: "ACME.co.uk" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ domain: "acme.co.uk", verified: true });
    expect(mockPrisma.ssoConnection.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: { verifiedEmailDomains: ["acme.com", "acme.co.uk"] },
    });
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "SSO_DOMAIN_VERIFIED",
        metadata: { domain: "acme.co.uk", connectionId: "conn-1" },
        tenantId: "tenant-1",
      }),
    );
  });

  it("maps unexpected DNS errors to 502", async () => {
    mockVerifyOwnership.mockRejectedValueOnce(new Error("dns down"));
    const res = await verifyRoute.POST(req({ domain: "acme.co.uk" }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("DNS_LOOKUP_FAILED");
  });
});
