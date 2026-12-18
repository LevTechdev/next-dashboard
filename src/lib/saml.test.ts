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

import { resolveConnectionByEmail } from "./saml";

describe("resolveConnectionByEmail", () => {
  beforeEach(() => {
    mockFindFirst.mockReset();
  });

  it("queries enabled connections by normalized email domain", async () => {
    mockFindFirst.mockResolvedValueOnce({ id: "conn-1", name: "Okta" });

    const conn = await resolveConnectionByEmail("Ada@Acme.COM");

    expect(conn).toEqual({ id: "conn-1", name: "Okta" });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { emailDomains: { has: "acme.com" }, enabled: true },
    });
  });

  it("returns null without querying for malformed emails", async () => {
    expect(await resolveConnectionByEmail("not-an-email")).toBeNull();
    expect(await resolveConnectionByEmail("user@")).toBeNull();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });
});
