import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockFindFirst } = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    ssoConnection: {
      findFirst: mockFindFirst,
    },
  },
}));

import { resolveEnforcedSsoForEmail, resolveConnectionByEmail, profileToIdentity } from "./saml";

describe("resolveConnectionByEmail", () => {
  beforeEach(() => {
    mockFindFirst.mockReset();
  });

  it("queries enabled connections by verified email domain", async () => {
    mockFindFirst.mockResolvedValueOnce({ id: "conn-1", name: "Okta" });

    const conn = await resolveConnectionByEmail("Ada@Acme.COM");

    expect(conn).toEqual({ id: "conn-1", name: "Okta" });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { verifiedEmailDomains: { has: "acme.com" }, enabled: true },
    });
  });

  it("returns null without querying for malformed emails", async () => {
    expect(await resolveConnectionByEmail("not-an-email")).toBeNull();
    expect(await resolveConnectionByEmail("user@")).toBeNull();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });
});

describe("resolveEnforcedSsoForEmail", () => {
  beforeEach(() => {
    mockFindFirst.mockReset();
  });

  it("only matches verified, enabled connections that enforce SSO", async () => {
    mockFindFirst.mockResolvedValueOnce({ id: "conn-1", name: "Okta", enforceSso: true });

    const conn = await resolveEnforcedSsoForEmail("ada@acme.com");

    expect(conn).toEqual({ id: "conn-1", name: "Okta", enforceSso: true });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { verifiedEmailDomains: { has: "acme.com" }, enabled: true, enforceSso: true },
    });
  });

  it("returns null for malformed emails without querying", async () => {
    expect(await resolveEnforcedSsoForEmail("not-an-email")).toBeNull();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });
});

describe("profileToIdentity group/role claims", () => {
  it("maps SAML groups/roles claims to the highest app role", () => {
    const identity = profileToIdentity({
      nameID: "Ada@Acme.com",
      attributes: {
        displayName: "Ada Lovelace",
        groups: ["Engineering", "role:manager"],
        "http://schemas.microsoft.com/ws/2008/06/identity/claims/role": "ADMIN",
      },
    });
    expect(identity).toMatchObject({
      email: "ada@acme.com",
      name: "Ada Lovelace",
      role: "ADMIN",
    });
    expect(identity.groups).toEqual(["Engineering", "role:manager", "ADMIN"]);
  });

  it("returns null role when no group claim maps", () => {
    const identity = profileToIdentity({
      email: "user@acme.com",
      attributes: { groups: "Engineering, Finance" },
    });
    expect(identity.role).toBeNull();
    expect(identity.groups).toEqual(["Engineering", "Finance"]);
  });
});
