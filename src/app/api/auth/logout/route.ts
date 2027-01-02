import { NextResponse } from "next/server";
import { REFRESH_COOKIE, getTokenFromCookie, verifyToken } from "@/lib/auth";
import { getFamilyForToken, revokeFamily } from "@/lib/refresh-tokens";
import { clearAuthCookies } from "@/lib/auth-cookies";
import { logSecurityEvent } from "@/lib/security-events";
import { prisma } from "@/lib/db";
import { buildSsoLogoutUrl } from "@/lib/saml";

export const dynamic = "force-dynamic";

function readRefreshCookie(req: Request): string | undefined {
  const cookie = req.headers.get("cookie");
  if (!cookie) return undefined;
  for (const c of cookie.split(";").map((s) => s.trim())) {
    if (c.startsWith(`${REFRESH_COOKIE}=`)) return c.slice(REFRESH_COOKIE.length + 1);
  }
  return undefined;
}

export async function POST(req: Request) {
  // Revoke the refresh-token family (and its session) so the tokens can't be reused.
  const raw = readRefreshCookie(req);
  const familyId = await getFamilyForToken(raw);
  if (familyId) await revokeFamily(familyId);

  // Best-effort actor for the audit log.
  const access = getTokenFromCookie(req);
  const decoded = access ? verifyToken(access) : null;
  if (decoded)
    await logSecurityEvent({ userId: decoded.id, type: "LOGOUT", req, tenantId: decoded.tenantId });

  let ssoLogoutUrl: string | undefined;
  if (decoded) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: decoded.id },
        select: { email: true, tenantId: true },
      });
      const tenantId = user?.tenantId ?? decoded.tenantId ?? null;
      if (user && tenantId) {
        const conn = await prisma.ssoConnection.findFirst({
          where: { tenantId, enabled: true, sloUrl: { not: null } },
        });
        if (conn?.sloUrl) {
          ssoLogoutUrl = await buildSsoLogoutUrl(conn, user.email, req, conn.id);
        }
      }
    } catch (err) {
      console.error("[logout] SSO SLO URL lookup failed:", err);
    }
  }

  const response = NextResponse.json({
    success: true,
    message: "Logged out successfully",
    ...(ssoLogoutUrl ? { ssoLogoutUrl } : {}),
  });
  clearAuthCookies(response);
  // The stay-login grant is family-scoped, so family revocation above already
  // killed it server-side; this clears the client-readable hint cookie.
  response.cookies.set("stay_login", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
