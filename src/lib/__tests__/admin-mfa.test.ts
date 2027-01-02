import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockUserFindUnique, mockIsMfaStale } = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockIsMfaStale: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: mockUserFindUnique } },
}));
vi.mock("@/lib/mfa-policy", () => ({ isMfaVerificationStale: mockIsMfaStale }));
vi.mock("@/lib/permissions", () => ({
  normalizeRole: (role: string) => role.toUpperCase(),
}));

const mod = await import("@/lib/admin-mfa");

const ADMIN = { user: { id: "admin-1", role: "ADMIN" } };
const originalEnv = process.env.ADMIN_MFA_ENFORCEMENT;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ADMIN_MFA_ENFORCEMENT = "on";
});

afterEach(() => {
  if (originalEnv === undefined) delete process.env.ADMIN_MFA_ENFORCEMENT;
  else process.env.ADMIN_MFA_ENFORCEMENT = originalEnv;
});

describe("admin MFA enforcement", () => {
  it("does nothing when enforcement is off", async () => {
    process.env.ADMIN_MFA_ENFORCEMENT = "off";
    expect(mod.isAdminMfaEnforced()).toBe(false);
    expect(await mod.checkAdminMfa(ADMIN)).toBeNull();
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it("requires enrollment when an admin has no TOTP factor", async () => {
    mockUserFindUnique.mockResolvedValue({ totpEnabled: false });
    const res = await mod.checkAdminMfa(ADMIN);
    expect(res?.status).toBe(403);
    expect(await res?.json()).toMatchObject({ code: "ADMIN_MFA_REQUIRED" });
  });

  it("requires step-up when an admin's MFA proof is stale", async () => {
    mockUserFindUnique.mockResolvedValue({ totpEnabled: true });
    mockIsMfaStale.mockResolvedValue(true);
    const res = await mod.checkAdminMfa(ADMIN);
    expect(res?.status).toBe(428);
    expect(await res?.json()).toMatchObject({ code: "MFA_REVERIFY_REQUIRED", totpRequired: true });
  });

  it("allows fresh MFA admins and ignores non-admins", async () => {
    mockUserFindUnique.mockResolvedValue({ totpEnabled: true });
    mockIsMfaStale.mockResolvedValue(false);
    expect(await mod.checkAdminMfa(ADMIN)).toBeNull();

    mockUserFindUnique.mockClear();
    expect(await mod.checkAdminMfa({ user: { id: "u-1", role: "STAFF" } })).toBeNull();
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
});
