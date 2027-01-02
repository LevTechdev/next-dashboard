import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockPrisma,
  mockValidateRedirect,
  mockValidatePost,
  mockGetLogoutResponseUrl,
  mockLogSecurityEvent,
} = vi.hoisted(() => ({
  mockPrisma: {
    ssoConnection: { findUnique: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    session: { updateMany: vi.fn() },
    refreshToken: { updateMany: vi.fn() },
  },
  mockValidateRedirect: vi.fn(),
  mockValidatePost: vi.fn(),
  mockGetLogoutResponseUrl: vi.fn(),
  mockLogSecurityEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/security-events", () => ({ logSecurityEvent: mockLogSecurityEvent }));
vi.mock("@/lib/saml", () => ({
  buildSaml: () => ({
    validateRedirectAsync: mockValidateRedirect,
    validatePostRequestAsync: mockValidatePost,
    getLogoutResponseUrlAsync: mockGetLogoutResponseUrl,
  }),
  getOrigin: () => "https://app.test",
}));

const sloRoute = await import("@/app/api/auth/saml/slo/route");

const CONN = {
  id: "sso-1",
  name: "Okta",
  tenantId: "tenant-1",
  enabled: true,
  entryPoint: "https://idp.test/sso",
  idpCert: "cert",
  spIssuer: "next-dashboard",
  sloUrl: "https://idp.test/slo",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.ssoConnection.findUnique.mockResolvedValue(CONN);
  mockPrisma.ssoConnection.findFirst.mockResolvedValue(CONN);
  mockPrisma.user.findUnique.mockResolvedValue({ id: "u-1", tenantId: "tenant-1" });
  mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
  mockValidateRedirect.mockResolvedValue({
    profile: { nameID: "user@acme.test", sessionIndex: "sess-1", ID: "_req-1" },
    loggedOut: true,
  });
  mockValidatePost.mockResolvedValue({
    profile: { nameID: "user@acme.test", sessionIndex: "sess-1", ID: "_req-2" },
    loggedOut: true,
  });
  mockGetLogoutResponseUrl.mockResolvedValue("https://idp.test/slo?SAMLResponse=ok");
});

describe("SAML Single Logout (SLO)", () => {
  it("validates a redirect LogoutRequest, revokes sessions, and answers the IdP", async () => {
    const res = await sloRoute.GET(
      new Request(
        "https://app.test/api/auth/saml/slo?SAMLRequest=abc&RelayState=sso-1&SigAlg=sha256&Signature=xyz",
      ),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://idp.test/slo?SAMLResponse=ok");
    expect(mockValidateRedirect).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: "user@acme.test" },
      select: { id: true, tenantId: true },
    });
    expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u-1", revokedAt: null } }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SAML_LOGOUT", userId: "u-1" }),
    );
    expect(mockGetLogoutResponseUrl).toHaveBeenCalledWith(
      expect.objectContaining({ nameID: "user@acme.test", ID: "_req-1" }),
      "sso-1",
      expect.anything(),
      true,
    );
  });

  it("rejects a redirect LogoutRequest with an invalid signature", async () => {
    mockValidateRedirect.mockRejectedValueOnce(new Error("Invalid query signature"));
    const res = await sloRoute.GET(
      new Request("https://app.test/api/auth/saml/slo?SAMLRequest=abc&RelayState=sso-1"),
    );
    expect(res.status).toBe(401);
    expect(mockPrisma.session.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an unknown connection", async () => {
    mockPrisma.ssoConnection.findUnique.mockResolvedValueOnce(null);
    const res = await sloRoute.GET(
      new Request("https://app.test/api/auth/saml/slo?SAMLRequest=abc&RelayState=missing"),
    );
    expect(res.status).toBe(400);
    expect(mockValidateRedirect).not.toHaveBeenCalled();
  });

  it("validates a POST LogoutRequest and revokes sessions", async () => {
    const form = new FormData();
    form.append("SAMLRequest", "posted-request");
    form.append("RelayState", "sso-1");
    const res = await sloRoute.POST(
      new Request("https://app.test/api/auth/saml/slo", { method: "POST", body: form }),
    );
    expect(res.status).toBe(302);
    expect(mockValidatePost).toHaveBeenCalledWith({ SAMLRequest: "posted-request" });
    expect(mockPrisma.session.updateMany).toHaveBeenCalled();
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SAML_LOGOUT" }),
    );
  });

  it("rejects a POST without SAMLRequest", async () => {
    const res = await sloRoute.POST(
      new Request("https://app.test/api/auth/saml/slo", { method: "POST" }),
    );
    expect(res.status).toBe(400);
  });
});
