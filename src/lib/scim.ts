import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { roleForGroupName, ROLE_RANK } from "@/lib/group-roles";

export const SCIM_CONTENT_TYPE = "application/scim+json; charset=utf-8";

export const SCIM_SCHEMAS = {
  user: "urn:ietf:params:scim:schemas:core:2.0:User",
  group: "urn:ietf:params:scim:schemas:core:2.0:Group",
  list: "urn:ietf:params:scim:api:messages:2.0:ListResponse",
  patch: "urn:ietf:params:scim:api:messages:2.0:PatchOp",
  error: "urn:ietf:params:scim:api:messages:2.0:Error",
  serviceProviderConfig: "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
  resourceType: "urn:ietf:params:scim:schemas:core:2.0:ResourceType",
  schema: "urn:ietf:params:scim:schemas:core:2.0:Schema",
} as const;

export function scimResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): NextResponse {
  return new NextResponse(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": SCIM_CONTENT_TYPE,
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function scimError(status: number, detail: string, scimType?: string): NextResponse {
  return scimResponse(
    {
      schemas: [SCIM_SCHEMAS.error],
      detail,
      status: String(status),
      ...(scimType ? { scimType } : {}),
    },
    status,
  );
}

export function scimUnauthorized(): NextResponse {
  return scimResponse(
    {
      schemas: [SCIM_SCHEMAS.error],
      detail: "Missing or invalid SCIM bearer token",
      status: "401",
    },
    401,
    { "WWW-Authenticate": 'Bearer realm="scim"' },
  );
}

export interface ScimConnection {
  id: string;
  tenantId: string;
  name: string;
}

/** The SCIM bearer token hash matches SsoConnection.scimTokenHash (SHA-256). */
export async function authenticateScim(req: Request): Promise<ScimConnection | null> {
  const header = req.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;
  const tokenHash = hashScimToken(token);
  const conn = await prisma.ssoConnection.findFirst({
    where: { scimTokenHash: tokenHash, scimEnabled: true },
    select: { id: true, tenantId: true, name: true },
  });
  return conn;
}

export function hashScimToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueScimToken(): { token: string; hash: string; hint: string } {
  const token = `scim_${randomBytes(24).toString("base64url")}`;
  return {
    token,
    hash: hashScimToken(token),
    hint: `${token.slice(0, 9)}…${token.slice(-4)}`,
  };
}

export function validScimEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function scimEmailFromBody(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (typeof record.userName === "string") {
    const direct = validScimEmail(record.userName);
    if (direct) return direct;
  }
  if (Array.isArray(record.emails)) {
    const emails = record.emails as Array<Record<string, unknown>>;
    const primary = emails.find((entry) => entry?.primary === true) ?? emails[0];
    if (primary && typeof primary.value === "string") {
      return validScimEmail(primary.value);
    }
  }
  return null;
}

export function scimNameFromBody(body: unknown, email: string): string {
  if (!body || typeof body !== "object") return email.split("@")[0];
  const record = body as Record<string, unknown>;
  if (record.name && typeof record.name === "object") {
    const name = record.name as Record<string, unknown>;
    if (typeof name.formatted === "string" && name.formatted.trim()) return name.formatted.trim();
    const parts = [name.givenName, name.familyName].filter(
      (part): part is string => typeof part === "string" && part.trim().length > 0,
    );
    if (parts.length > 0) return parts.join(" ").trim();
  }
  if (typeof record.displayName === "string" && record.displayName.trim()) {
    return record.displayName.trim();
  }
  return email.split("@")[0];
}

export function scimActiveFromBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return true;
  const active = (body as Record<string, unknown>).active;
  return active !== false;
}

export function scimExternalIdFromBody(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const raw = (body as Record<string, unknown>).externalId;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

interface ScimUserLike {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  scimExternalId?: string | null;
}

export function toScimUser(user: ScimUserLike) {
  const parts = user.name.trim().split(/\s+/).filter(Boolean);
  const givenName = parts[0] ?? "";
  const familyName = parts.slice(1).join(" ");
  return {
    schemas: [SCIM_SCHEMAS.user],
    id: user.id,
    ...(user.scimExternalId ? { externalId: user.scimExternalId } : {}),
    userName: user.email,
    displayName: user.name,
    name: {
      formatted: user.name,
      givenName,
      familyName,
    },
    emails: [{ value: user.email, type: "work", primary: true }],
    active: user.isActive,
    meta: {
      resourceType: "User",
      created: user.createdAt.toISOString(),
      lastModified: user.updatedAt.toISOString(),
      location: `/api/scim/v2/Users/${user.id}`,
    },
  };
}

/**
 * Recompute roles for the given users from the role-mapped SCIM groups they
 * belong to. Users in no mapped group fall back to the least-privileged STAFF
 * role. Returns the affected user ids for logging/tests.
 */
export async function syncScimRolesForUsers(
  tenantId: string,
  userIds: string[],
): Promise<string[]> {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (ids.length === 0) return [];
  const groups = await prisma.scimGroup.findMany({
    where: { tenantId, memberIds: { hasSome: ids } },
    select: { displayName: true, memberIds: true },
  });
  const mapped = groups
    .map((group) => ({ role: roleForGroupName(group.displayName), memberIds: group.memberIds }))
    .filter((group): group is { role: string; memberIds: string[] } => Boolean(group.role));
  for (const id of ids) {
    const roles = mapped.filter((group) => group.memberIds.includes(id)).map((group) => group.role);
    const role = roles.sort((a, b) => (ROLE_RANK[b] ?? 0) - (ROLE_RANK[a] ?? 0))[0] ?? "STAFF";
    await prisma.user.update({ where: { id }, data: { role } });
  }
  return ids;
}

export async function maybeSyncScimRolesForGroup(
  tenantId: string,
  groupNames: Array<string | null | undefined>,
  userIds: string[],
): Promise<string[]> {
  if (!groupNames.some((name) => (name ? roleForGroupName(name) : null))) return [];
  return syncScimRolesForUsers(tenantId, userIds);
}

export function toScimGroup(
  group: {
    id: string;
    displayName: string;
    externalId?: string | null;
    memberIds: string[];
    createdAt: Date;
    updatedAt: Date;
  },
  usersById: Map<string, { name: string; email: string }>,
) {
  return {
    schemas: [SCIM_SCHEMAS.group],
    id: group.id,
    displayName: group.displayName,
    ...(group.externalId ? { externalId: group.externalId } : {}),
    members: group.memberIds.map((id) => {
      const user = usersById.get(id);
      return {
        value: id,
        ...(user ? { display: user.name, $ref: `/api/scim/v2/Users/${id}` } : {}),
      };
    }),
    meta: {
      resourceType: "Group",
      created: group.createdAt.toISOString(),
      lastModified: group.updatedAt.toISOString(),
      location: `/api/scim/v2/Groups/${group.id}`,
    },
  };
}

export interface ScimFilter {
  attribute: string;
  operator: string;
  value: string;
}

export function parseScimFilter(raw: string | null): ScimFilter | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match =
    trimmed.match(/^([A-Za-z0-9_.]+)\s+(eq|co|sw)\s+"([^"]*)"$/i) ??
    trimmed.match(/^([A-Za-z0-9_.]+)\s+(eq|co|sw)\s+(true|false)$/i);
  if (!match) return null;
  return {
    attribute: match[1],
    operator: match[2].toLowerCase(),
    value: match[3],
  };
}

export interface ScimPagination {
  startIndex: number;
  count: number;
}

export function parseScimPagination(url: URL): ScimPagination {
  const rawStart = Number(url.searchParams.get("startIndex") ?? "1");
  const rawCount = Number(url.searchParams.get("count") ?? "100");
  const startIndex = Number.isFinite(rawStart) && rawStart >= 1 ? Math.floor(rawStart) : 1;
  const count =
    Number.isFinite(rawCount) && rawCount >= 0 ? Math.min(500, Math.floor(rawCount)) : 100;
  return { startIndex, count };
}

export function scimListResponse(resources: unknown[], totalResults: number, startIndex: number) {
  return {
    schemas: [SCIM_SCHEMAS.list],
    totalResults,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  };
}

export function parseMemberIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      if (entry && typeof entry === "object") {
        const member = (entry as Record<string, unknown>).value;
        return typeof member === "string" ? member.trim() : "";
      }
      return "";
    })
    .filter((id) => id.length > 0);
  return [...new Set(ids)];
}

export function applyUserPatchOps(
  body: unknown,
  current: {
    name: string;
    email: string;
    isActive: boolean;
    scimExternalId?: string | null;
  },
): {
  data?: { name: string; email: string; isActive: boolean; scimExternalId: string | null };
  error?: string;
} {
  if (!body || typeof body !== "object") return { error: "Invalid PATCH body" };
  const record = body as Record<string, unknown>;
  const rawOps = Array.isArray(record.Operations)
    ? record.Operations
    : Array.isArray(record.operations)
      ? record.operations
      : [];
  if (rawOps.length === 0) return { error: "No PATCH operations supplied" };

  const currentParts = current.name.trim().split(/\s+/).filter(Boolean);
  let givenName = currentParts[0] ?? "";
  let familyName = currentParts.slice(1).join(" ");
  let formattedName = current.name;
  let email = current.email;
  let isActive = current.isActive;
  let externalId = current.scimExternalId ?? null;

  const setEmailValue = (raw: unknown): string | null | undefined => {
    if (raw === undefined) return undefined;
    const next = typeof raw === "string" ? validScimEmail(raw) : null;
    if (!next) return null;
    email = next;
    return next;
  };

  const applyNameObject = (value: unknown) => {
    if (!value || typeof value !== "object") return false;
    const name = value as Record<string, unknown>;
    if (typeof name.formatted === "string") formattedName = name.formatted.trim();
    if (typeof name.givenName === "string") givenName = name.givenName.trim();
    if (typeof name.familyName === "string") familyName = name.familyName.trim();
    if (typeof name.formatted !== "string") {
      formattedName = [givenName, familyName].filter(Boolean).join(" ").trim() || formattedName;
    }
    return true;
  };

  const applyNestedPatch = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return "operation value must be an object";
    const nested = value as Record<string, unknown>;
    if ("active" in nested) {
      if (typeof nested.active !== "boolean") return "active must be a boolean";
      isActive = nested.active;
    }
    if ("userName" in nested) {
      const next = setEmailValue(nested.userName);
      if (next === null) return "userName must be a valid email address";
    }
    if ("name" in nested) {
      if (!applyNameObject(nested.name)) return "name must be an object";
    }
    if (typeof nested.displayName === "string" && nested.displayName.trim()) {
      formattedName = nested.displayName.trim();
    }
    if ("externalId" in nested) {
      externalId =
        typeof nested.externalId === "string" && nested.externalId.trim()
          ? nested.externalId.trim()
          : null;
    }
    return null;
  };

  for (const rawOp of rawOps) {
    if (!rawOp || typeof rawOp !== "object") return { error: "Invalid PATCH operation" };
    const op = rawOp as Record<string, unknown>;
    const opName = String(op.op ?? "").toLowerCase();
    if (!["replace", "add", "remove"].includes(opName)) {
      return { error: `Unsupported PATCH op: ${String(op.op)}` };
    }
    const rawPath = typeof op.path === "string" ? op.path.trim() : "";
    const path = rawPath.replace(/^urn:ietf:params:scim:schemas:core:2\.0:User:/i, "");
    const value = op.value;

    if (!path) {
      if (opName === "replace" && value && typeof value === "object") {
        const error = applyNestedPatch(value);
        if (error) return { error };
        continue;
      }
      if (value && typeof value === "object") {
        const error = applyNestedPatch(value);
        if (error) return { error };
        continue;
      }
      return { error: "PATCH operation requires path or value" };
    }

    if (path === "active") {
      if (opName === "remove") {
        return { error: "active cannot be removed" };
      }
      if (typeof value !== "boolean") return { error: "active must be a boolean" };
      isActive = value;
    } else if (path === "name.givenName") {
      if (typeof value !== "string") return { error: "name.givenName must be a string" };
      givenName = value.trim();
      formattedName = [givenName, familyName].filter(Boolean).join(" ").trim() || formattedName;
    } else if (path === "name.familyName") {
      if (typeof value !== "string") return { error: "name.familyName must be a string" };
      familyName = value.trim();
      formattedName = [givenName, familyName].filter(Boolean).join(" ").trim() || formattedName;
    } else if (path === "displayName" || path === "name.formatted") {
      if (typeof value !== "string") return { error: `${path} must be a string` };
      formattedName = value.trim() || formattedName;
    } else if (path === "externalId") {
      if (opName === "remove") externalId = null;
      else if (typeof value === "string") externalId = value.trim() || null;
      else return { error: "externalId must be a string" };
    } else if (path === "name") {
      if (!applyNameObject(value)) return { error: "name must be an object" };
    } else if (path === "userName") {
      if (opName === "remove") return { error: "userName cannot be removed" };
      const next = setEmailValue(value);
      if (next === null) return { error: "userName must be a valid email address" };
    } else if (/^emails(?:\[[^\]]+\])?\.value$/i.test(path)) {
      if (opName === "remove") return { error: "emails cannot be removed" };
      const next = setEmailValue(value);
      if (next === null) return { error: "email must be a valid address" };
    } else if (path === "emails") {
      if (opName === "remove") return { error: "emails cannot be removed" };
      if (Array.isArray(value)) {
        const primary = (value as Array<Record<string, unknown>>).find(
          (entry) => entry?.primary === true,
        );
        const chosen = primary ?? (value[0] as Record<string, unknown> | undefined);
        const next = setEmailValue(chosen?.value);
        if (next === null) return { error: "email must be a valid address" };
      } else if (value && typeof value === "object") {
        const next = setEmailValue((value as Record<string, unknown>).value);
        if (next === null) return { error: "email must be a valid address" };
      } else {
        return { error: "emails must be an array or object" };
      }
    } else {
      return { error: `Unsupported PATCH path: ${rawPath}` };
    }
  }

  return { data: { name: formattedName, email, isActive, scimExternalId: externalId } };
}

export function applyGroupPatchOps(
  body: unknown,
  current: { displayName: string; externalId: string | null; memberIds: string[] },
): {
  data?: { displayName: string; externalId: string | null; memberIds: string[] };
  error?: string;
} {
  if (!body || typeof body !== "object") return { error: "Invalid PATCH body" };
  const record = body as Record<string, unknown>;
  const rawOps = Array.isArray(record.Operations)
    ? record.Operations
    : Array.isArray(record.operations)
      ? record.operations
      : [];
  if (rawOps.length === 0) return { error: "No PATCH operations supplied" };

  let displayName = current.displayName;
  let externalId = current.externalId;
  let memberIds = [...current.memberIds];

  const applyNested = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return "operation value must be an object";
    const nested = value as Record<string, unknown>;
    if (typeof nested.displayName === "string" && nested.displayName.trim()) {
      displayName = nested.displayName.trim();
    }
    if (typeof nested.externalId === "string") externalId = nested.externalId.trim() || null;
    if (nested.members !== undefined) {
      memberIds = parseMemberIds(nested.members);
    }
    return null;
  };

  for (const rawOp of rawOps) {
    if (!rawOp || typeof rawOp !== "object") return { error: "Invalid PATCH operation" };
    const op = rawOp as Record<string, unknown>;
    const opName = String(op.op ?? "").toLowerCase();
    if (!["replace", "add", "remove"].includes(opName)) {
      return { error: `Unsupported PATCH op: ${String(op.op)}` };
    }
    const rawPath = typeof op.path === "string" ? op.path.trim() : "";
    const path = rawPath.replace(/^urn:ietf:params:scim:schemas:core:2\.0:Group:/i, "");
    const value = op.value;

    if (!path) {
      if (value && typeof value === "object") {
        const error = applyNested(value);
        if (error) return { error };
        continue;
      }
      return { error: "PATCH operation requires path or value" };
    }
    if (path === "displayName") {
      if (typeof value !== "string" || !value.trim())
        return { error: "displayName must be a string" };
      displayName = value.trim();
    } else if (path === "externalId") {
      if (opName === "remove") externalId = null;
      else if (typeof value === "string") externalId = value.trim() || null;
      else return { error: "externalId must be a string" };
    } else if (path === "members") {
      if (opName === "replace") {
        if (!Array.isArray(value)) return { error: "members must be an array" };
        memberIds = parseMemberIds(value);
      } else if (opName === "add") {
        const additions = parseMemberIds(Array.isArray(value) ? value : [value]);
        memberIds = [...new Set([...memberIds, ...additions])];
      } else {
        const removals = new Set(parseMemberIds(Array.isArray(value) ? value : [value]));
        memberIds = memberIds.filter((id) => !removals.has(id));
      }
    } else if (opName === "add" || opName === "remove") {
      const match = path.match(/^members\[value\s+eq\s+"([^"]+)"\]$/i);
      if (match && opName === "remove") {
        memberIds = memberIds.filter((id) => id !== match[1]);
      } else if (match && opName === "add") {
        memberIds = [...new Set([...memberIds, match[1]])];
      } else {
        return { error: `Unsupported PATCH path: ${rawPath}` };
      }
    } else {
      return { error: `Unsupported PATCH path: ${rawPath}` };
    }
  }

  return { data: { displayName, externalId, memberIds } };
}

/** Revoke all live sessions and refresh tokens for a deprovisioned user. */
export async function revokeScimSessions(userId: string): Promise<void> {
  const now = new Date();
  await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
}

/** Revoke all live sessions and refresh tokens for a deprovisioned user. */
export async function deactivateScimUser(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
  await revokeScimSessions(userId);
}

/** Confirm every member id belongs to the SCIM token's workspace. */
export async function validGroupMembers(tenantId: string, memberIds: string[]): Promise<boolean> {
  if (memberIds.length === 0) return true;
  const count = await prisma.user.count({
    where: { tenantId, id: { in: memberIds } },
  });
  return count === memberIds.length;
}
