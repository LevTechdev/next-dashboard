import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logSecurityEvent } from "@/lib/security-events";
import {
  authenticateScim,
  parseScimFilter,
  parseScimPagination,
  scimActiveFromBody,
  scimEmailFromBody,
  scimError,
  scimExternalIdFromBody,
  scimListResponse,
  scimNameFromBody,
  scimResponse,
  scimUnauthorized,
  toScimUser,
} from "@/lib/scim";

export const dynamic = "force-dynamic";

const userSelect = {
  id: true,
  name: true,
  email: true,
  isActive: true,
  scimExternalId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

/** GET /api/scim/v2/Users — list provisioned users in the token's workspace. */
export async function GET(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();

  const url = new URL(req.url);
  const { startIndex, count } = parseScimPagination(url);
  const rawFilter = url.searchParams.get("filter");
  let where: Prisma.UserWhereInput = { tenantId: conn.tenantId };
  if (rawFilter) {
    const filter = parseScimFilter(rawFilter);
    if (!filter) return scimError(400, "Malformed filter expression", "invalidFilter");
    const value = filter.value;
    const contains = {
      [filter.operator === "sw" ? "startsWith" : "contains"]: value.toLowerCase(),
      mode: "insensitive" as const,
    };
    if (filter.attribute === "id" && filter.operator === "eq") {
      where = { ...where, id: value };
    } else if (
      filter.attribute === "externalId" &&
      (filter.operator === "eq" || filter.operator === "co" || filter.operator === "sw")
    ) {
      where = {
        ...where,
        scimExternalId: filter.operator === "eq" ? value : contains,
      };
    } else if (
      (filter.attribute === "userName" || filter.attribute === "emails.value") &&
      (filter.operator === "eq" || filter.operator === "co" || filter.operator === "sw")
    ) {
      where = {
        ...where,
        email: filter.operator === "eq" ? value.toLowerCase() : contains,
      };
    } else if (filter.attribute === "active" && filter.operator === "eq") {
      where = { ...where, isActive: value === "true" };
    } else if (
      (filter.attribute === "name.formatted" || filter.attribute === "displayName") &&
      (filter.operator === "eq" || filter.operator === "co" || filter.operator === "sw")
    ) {
      where = { ...where, name: filter.operator === "eq" ? value : contains };
    } else {
      return scimError(400, `Unsupported filter: ${rawFilter}`, "invalidFilter");
    }
  }

  const [totalResults, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "asc" },
      skip: startIndex - 1,
      take: count,
      select: userSelect,
    }),
  ]);
  return scimResponse(
    scimListResponse(
      users.map((user) => toScimUser(user)),
      totalResults,
      startIndex,
    ),
  );
}

/** POST /api/scim/v2/Users — create a workspace user from a SCIM request. */
export async function POST(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();

  const body = await req.json().catch(() => null);
  const email = scimEmailFromBody(body);
  if (!email) {
    return scimError(400, "userName must be a valid email address", "invalidValue");
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    return scimError(409, "A user with this userName already exists", "uniqueness");
  }
  const externalId = scimExternalIdFromBody(body);
  if (externalId) {
    const externalConflict = await prisma.user.findFirst({
      where: { tenantId: conn.tenantId, scimExternalId: externalId },
      select: { id: true },
    });
    if (externalConflict) {
      return scimError(409, "A user with this externalId already exists", "uniqueness");
    }
  }

  const user = await prisma.user.create({
    data: {
      name: scimNameFromBody(body, email),
      email,
      password: "",
      role: "STAFF",
      isActive: scimActiveFromBody(body),
      emailVerified: new Date(),
      tenantId: conn.tenantId,
      scimExternalId: externalId,
    },
    select: userSelect,
  });
  await logSecurityEvent({
    userId: user.id,
    type: "SCIM_USER_PROVISIONED",
    req,
    metadata: { via: "scim", connectionId: conn.id, email, externalId },
    tenantId: conn.tenantId,
  });
  return scimResponse(toScimUser(user), 201, { Location: `/api/scim/v2/Users/${user.id}` });
}
