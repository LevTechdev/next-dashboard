import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma, mockRequirePermission, mockLogSecurityEvent } = vi.hoisted(() => ({
  mockPrisma: {
    ssoConnection: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    user: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    scimGroup: {
      count: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    session: { updateMany: vi.fn() },
    refreshToken: { updateMany: vi.fn() },
    tenant: { findFirst: vi.fn() },
  },
  mockRequirePermission: vi.fn(),
  mockLogSecurityEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/api-guard", () => ({ requirePermission: mockRequirePermission }));
vi.mock("@/lib/security-events", () => ({ logSecurityEvent: mockLogSecurityEvent }));
vi.mock("@/lib/tenancy", () => ({
  getTenantId: (session: { user?: { tenantId?: string | null } }) =>
    session?.user?.tenantId ?? null,
}));

const usersRoute = await import("@/app/api/scim/v2/Users/route");
const userByIdRoute = await import("@/app/api/scim/v2/Users/[id]/route");
const groupsRoute = await import("@/app/api/scim/v2/Groups/route");
const groupByIdRoute = await import("@/app/api/scim/v2/Groups/[id]/route");
const spcRoute = await import("@/app/api/scim/v2/ServiceProviderConfig/route");
const resourceTypesRoute = await import("@/app/api/scim/v2/ResourceTypes/route");
const tokenRoute = await import("@/app/api/auth/saml/scim/token/route");
const scim = await import("@/lib/scim");

const AUTH = { authorization: "Bearer scim_test_token" };

const ruff = {
  id: "u-1",
  name: "Ruff User",
  email: "ruff@acme.test",
  isActive: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
};

function req(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return new Request(`http://localhost${url}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.headers ?? {}),
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.ssoConnection.findFirst.mockResolvedValue({
    id: "sso-1",
    tenantId: "tenant-1",
    name: "Okta",
  });
  mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.user.count.mockResolvedValue(0);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.user.findFirst.mockResolvedValue(null);
  mockPrisma.user.update.mockResolvedValue({});
  mockPrisma.scimGroup.count.mockResolvedValue(0);
  mockPrisma.scimGroup.findMany.mockResolvedValue([]);
});

describe("SCIM authentication", () => {
  it("rejects requests without a bearer token", async () => {
    const res = await usersRoute.GET(req("/api/scim/v2/Users"));
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/scim+json");
    expect(mockPrisma.ssoConnection.findFirst).not.toHaveBeenCalled();
  });

  it("hashes the presented token before looking up the workspace connection", async () => {
    const res = await usersRoute.GET(req("/api/scim/v2/Users", { headers: AUTH }));
    expect(res.status).toBe(200);
    expect(mockPrisma.ssoConnection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          scimTokenHash: scim.hashScimToken("scim_test_token"),
          scimEnabled: true,
        },
      }),
    );
  });
});

describe("SCIM discovery", () => {
  it("serves the service provider configuration", async () => {
    const res = await spcRoute.GET(req("/api/scim/v2/ServiceProviderConfig", { headers: AUTH }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patch.supported).toBe(true);
    expect(body.authenticationSchemes[0].type).toBe("oauthbearertoken");
  });

  it("lists User and Group resource types", async () => {
    const res = await resourceTypesRoute.GET(req("/api/scim/v2/ResourceTypes", { headers: AUTH }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.Resources.map((r: { name: string }) => r.name)).toEqual(["User", "Group"]);
  });
});

describe("SCIM Users", () => {
  it("lists tenant users with userName filter and pagination", async () => {
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.user.findMany.mockResolvedValue([ruff]);
    const res = await usersRoute.GET(
      req("/api/scim/v2/Users?filter=userName%20eq%20%22ruff@acme.test%22&startIndex=2&count=5", {
        headers: AUTH,
      }),
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: "tenant-1",
          email: "ruff@acme.test",
        },
        skip: 1,
        take: 5,
      }),
    );
    const body = await res.json();
    expect(body.totalResults).toBe(1);
    expect(body.Resources[0]).toMatchObject({
      userName: "ruff@acme.test",
      active: true,
    });
  });

  it("supports stricter externalId/id/prefix filters", async () => {
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.user.findMany.mockResolvedValue([{ ...ruff, scimExternalId: "ext-9" }]);
    const byExternal = await usersRoute.GET(
      req("/api/scim/v2/Users?filter=externalId%20sw%20%22ext%22", { headers: AUTH }),
    );
    expect(byExternal.status).toBe(200);
    expect(mockPrisma.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          tenantId: "tenant-1",
          scimExternalId: { startsWith: "ext", mode: "insensitive" },
        },
      }),
    );
    expect((await byExternal.json()).Resources[0].externalId).toBe("ext-9");

    const byId = await usersRoute.GET(
      req("/api/scim/v2/Users?filter=id%20eq%20%22u-1%22", { headers: AUTH }),
    );
    expect(byId.status).toBe(200);
    expect(mockPrisma.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { tenantId: "tenant-1", id: "u-1" } }),
    );

    const unsupported = await usersRoute.GET(
      req("/api/scim/v2/Users?filter=unknown%20eq%20%22x%22", { headers: AUTH }),
    );
    expect(unsupported.status).toBe(400);
    expect((await unsupported.json()).scimType).toBe("invalidFilter");
  });

  it("creates a workspace user from SCIM", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      ...ruff,
      id: "u-new",
      name: "Bob Smith",
      email: "bob@acme.test",
    });
    const res = await usersRoute.POST(
      req("/api/scim/v2/Users", {
        method: "POST",
        headers: AUTH,
        body: {
          userName: "Bob@Acme.Test",
          externalId: "ext-bob",
          name: { givenName: "Bob", familyName: "Smith" },
          active: true,
        },
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe("/api/scim/v2/Users/u-new");
    expect(mockPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Bob Smith",
          email: "bob@acme.test",
          tenantId: "tenant-1",
          role: "STAFF",
          isActive: true,
          scimExternalId: "ext-bob",
        }),
      }),
    );
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SCIM_USER_PROVISIONED", tenantId: "tenant-1" }),
    );
  });

  it("rejects invalid and duplicate userNames", async () => {
    const invalid = await usersRoute.POST(
      req("/api/scim/v2/Users", { method: "POST", headers: AUTH, body: { userName: "nope" } }),
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).scimType).toBe("invalidValue");

    mockPrisma.user.findUnique.mockResolvedValue({ id: "existing" });
    const duplicate = await usersRoute.POST(
      req("/api/scim/v2/Users", {
        method: "POST",
        headers: AUTH,
        body: { userName: "ruff@acme.test" },
      }),
    );
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).scimType).toBe("uniqueness");
  });

  it("deactivates a user on PATCH and revokes their sessions", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(ruff);
    mockPrisma.user.update.mockResolvedValue({ ...ruff, isActive: false });
    const res = await userByIdRoute.PATCH(
      req("/api/scim/v2/Users/u-1", {
        method: "PATCH",
        headers: AUTH,
        body: {
          schemas: [scim.SCIM_SCHEMAS.patch],
          Operations: [{ op: "replace", path: "active", value: false }],
        },
      }),
      { params: Promise.resolve({ id: "u-1" }) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).active).toBe(false);
    expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
  });

  it("supports externalId and work-email PATCH paths", async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce(ruff).mockResolvedValueOnce(null);
    mockPrisma.user.update.mockResolvedValue({
      ...ruff,
      email: "new@acme.test",
      scimExternalId: "ext-updated",
    });
    const res = await userByIdRoute.PATCH(
      req("/api/scim/v2/Users/u-1", {
        method: "PATCH",
        headers: AUTH,
        body: {
          Operations: [
            { op: "replace", path: "externalId", value: "ext-updated" },
            { op: "replace", path: 'emails[type eq "work"].value', value: "new@acme.test" },
          ],
        },
      }),
      { params: Promise.resolve({ id: "u-1" }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.userName).toBe("new@acme.test");
    expect(body.externalId).toBe("ext-updated");
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SCIM_USER_UPDATED", userId: "u-1" }),
    );
  });

  it("soft-deletes a user and removes group memberships on DELETE", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ id: "u-1" });
    mockPrisma.user.update.mockResolvedValue({});
    mockPrisma.scimGroup.findMany.mockResolvedValue([{ id: "g-1", memberIds: ["u-1", "u-2"] }]);
    mockPrisma.scimGroup.update.mockResolvedValue({});
    const res = await userByIdRoute.DELETE(
      req("/api/scim/v2/Users/u-1", { method: "DELETE", headers: AUTH }),
      {
        params: Promise.resolve({ id: "u-1" }),
      },
    );
    expect(res.status).toBe(204);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "u-1" },
      data: { isActive: false },
    });
    expect(mockPrisma.scimGroup.update).toHaveBeenCalledWith({
      where: { id: "g-1" },
      data: { memberIds: ["u-2"] },
    });
  });
});

describe("SCIM Groups", () => {
  const group = {
    id: "g-1",
    tenantId: "tenant-1",
    displayName: "Engineering",
    externalId: "ext-1",
    memberIds: ["u-1"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-02T00:00:00Z"),
  };

  it("lists groups with resolved member displays", async () => {
    mockPrisma.scimGroup.count.mockResolvedValue(1);
    mockPrisma.scimGroup.findMany.mockResolvedValue([group]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u-1", name: "Ruff User", email: "ruff@acme.test" },
    ]);
    const res = await groupsRoute.GET(
      req("/api/scim/v2/Groups?filter=displayName%20eq%20%22Engineering%22", { headers: AUTH }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.Resources[0].displayName).toBe("Engineering");
    expect(body.Resources[0].members[0]).toMatchObject({ value: "u-1", display: "Ruff User" });
  });

  it("creates a group after validating members belong to the tenant", async () => {
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.scimGroup.findFirst.mockResolvedValue(null);
    mockPrisma.scimGroup.create.mockResolvedValue(group);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u-1", name: "Ruff User", email: "ruff@acme.test" },
    ]);
    const res = await groupsRoute.POST(
      req("/api/scim/v2/Groups", {
        method: "POST",
        headers: AUTH,
        body: {
          displayName: "Engineering",
          externalId: "ext-1",
          members: [{ value: "u-1" }],
        },
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe("/api/scim/v2/Groups/g-1");
    expect(mockPrisma.scimGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          tenantId: "tenant-1",
          displayName: "Engineering",
          externalId: "ext-1",
          memberIds: ["u-1"],
        },
      }),
    );

    mockPrisma.user.count.mockResolvedValue(0);
    const invalid = await groupsRoute.POST(
      req("/api/scim/v2/Groups", {
        method: "POST",
        headers: AUTH,
        body: { displayName: "Bad", members: [{ value: "other-tenant-user" }] },
      }),
    );
    expect(invalid.status).toBe(400);
  });

  it("maps role-named groups to member roles and logs group events", async () => {
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.scimGroup.findFirst.mockResolvedValue(null);
    mockPrisma.scimGroup.create.mockResolvedValue({
      ...group,
      id: "g-admin",
      displayName: "ADMIN",
      memberIds: ["u-1"],
    });
    mockPrisma.scimGroup.findMany.mockResolvedValue([{ displayName: "ADMIN", memberIds: ["u-1"] }]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u-1", name: "Ruff User", email: "ruff@acme.test" },
    ]);
    const res = await groupsRoute.POST(
      req("/api/scim/v2/Groups", {
        method: "POST",
        headers: AUTH,
        body: { displayName: "ADMIN", members: [{ value: "u-1" }] },
      }),
    );
    expect(res.status).toBe(201);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "u-1" },
      data: { role: "ADMIN" },
    });
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SCIM_GROUP_PROVISIONED", tenantId: "tenant-1" }),
    );
  });

  it("patches group membership and deletes groups", async () => {
    mockPrisma.scimGroup.findFirst.mockResolvedValue(group);
    mockPrisma.scimGroup.update.mockResolvedValue({ ...group, memberIds: ["u-2"] });
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u-2", name: "Second User", email: "second@acme.test" },
    ]);
    const patch = await groupByIdRoute.PATCH(
      req("/api/scim/v2/Groups/g-1", {
        method: "PATCH",
        headers: AUTH,
        body: {
          schemas: [scim.SCIM_SCHEMAS.patch],
          Operations: [{ op: "replace", path: "members", value: [{ value: "u-2" }] }],
        },
      }),
      { params: Promise.resolve({ id: "g-1" }) },
    );
    expect(patch.status).toBe(200);
    expect((await patch.json()).members[0].value).toBe("u-2");

    mockPrisma.scimGroup.delete.mockResolvedValue(group);
    const del = await groupByIdRoute.DELETE(
      req("/api/scim/v2/Groups/g-1", { method: "DELETE", headers: AUTH }),
      { params: Promise.resolve({ id: "g-1" }) },
    );
    expect(del.status).toBe(204);
    expect(mockPrisma.scimGroup.delete).toHaveBeenCalledWith({ where: { id: "g-1" } });
  });
});

describe("SCIM token management", () => {
  beforeEach(() => {
    mockRequirePermission.mockResolvedValue({
      session: { user: { id: "admin-1", tenantId: "tenant-1", role: "ADMIN" } },
      response: null,
    });
    mockPrisma.ssoConnection.findUnique.mockResolvedValue({ id: "sso-1" });
    mockPrisma.ssoConnection.update.mockResolvedValue({
      scimUpdatedAt: new Date("2026-09-26T10:00:00Z"),
    });
  });

  it("issues a token once and stores only its hash", async () => {
    const res = await tokenRoute.POST(req("/api/auth/saml/scim/token", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.token).toMatch(/^scim_/);
    expect(body.scimEnabled).toBe(true);
    expect(body.endpointPath).toBe("/api/scim/v2");
    const update = mockPrisma.ssoConnection.update.mock.calls[0][0].data;
    expect(update.scimEnabled).toBe(true);
    expect(update.scimTokenHash).toBe(scim.hashScimToken(body.token));
    expect(update.scimTokenHash).not.toBe(body.token);
    expect(update.scimTokenHint).toBeTruthy();
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SCIM_TOKEN_ROTATED", userId: "admin-1" }),
    );
  });

  it("disables SCIM and clears the hash on DELETE", async () => {
    const res = await tokenRoute.DELETE(req("/api/auth/saml/scim/token", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect((await res.json()).scimEnabled).toBe(false);
    expect(mockPrisma.ssoConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: "tenant-1" },
        data: expect.objectContaining({
          scimEnabled: false,
          scimTokenHash: null,
          scimTokenHint: null,
        }),
      }),
    );
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SCIM_TOKEN_REVOKED", userId: "admin-1" }),
    );
  });
});
