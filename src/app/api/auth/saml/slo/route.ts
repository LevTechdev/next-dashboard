import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { buildSaml, getOrigin } from "@/lib/saml";
import { logSecurityEvent } from "@/lib/security-events";

export const dynamic = "force-dynamic";

type SamlInstance = ReturnType<typeof buildSaml>;
type RedirectContainer = Parameters<SamlInstance["validateRedirectAsync"]>[0];
type SamlProfile = NonNullable<
  Awaited<ReturnType<SamlInstance["validateRedirectAsync"]>>["profile"]
>;
type LogoutResponseProfile = Parameters<SamlInstance["getLogoutResponseUrlAsync"]>[0];
type LogoutOptions = Parameters<SamlInstance["getLogoutResponseUrlAsync"]>[2];

async function resolveConnection(id: string | null) {
  if (id) {
    const conn = await prisma.ssoConnection.findUnique({ where: { id } });
    return conn && conn.enabled ? conn : null;
  }
  return prisma.ssoConnection.findFirst({
    where: { enabled: true, sloUrl: { not: null } },
    orderBy: { createdAt: "asc" },
  });
}

async function completeLogout(params: {
  conn: {
    id: string;
    name: string;
    tenantId: string;
    entryPoint: string;
    idpCert: string;
    spIssuer: string;
    sloUrl?: string | null;
  };
  profile: SamlProfile;
  req: Request;
  relayState: string;
}) {
  const email = params.profile?.nameID?.toLowerCase();
  if (email) {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, tenantId: true },
    });
    if (user) {
      const now = new Date();
      await prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await logSecurityEvent({
        userId: user.id,
        type: "SAML_LOGOUT",
        req: params.req,
        metadata: {
          connection: params.conn.name,
          sessionIndex: params.profile.sessionIndex ?? null,
        },
        tenantId: user.tenantId,
      });
    }
  }
  const saml = buildSaml(params.conn, params.req);
  return saml.getLogoutResponseUrlAsync(
    params.profile as unknown as LogoutResponseProfile,
    params.relayState,
    {} as LogoutOptions,
    true,
  );
}

/**
 * Single Logout Service (HTTP-Redirect binding).
 * Accepts a signed IdP LogoutRequest, revokes the user's local sessions and
 * returns a signed LogoutResponse redirect back to the IdP's SLO endpoint.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const relayState = url.searchParams.get("RelayState") ?? "";
  const connectionId = relayState || url.searchParams.get("connection");
  const conn = await resolveConnection(connectionId);
  if (!conn) {
    return NextResponse.json({ error: "Unknown SSO connection" }, { status: 400 });
  }

  let result;
  try {
    const saml = buildSaml(conn, req);
    const container = Object.fromEntries(
      url.searchParams.entries(),
    ) as unknown as RedirectContainer;
    result = await saml.validateRedirectAsync(container, url.search.slice(1));
  } catch (err) {
    console.error("SAML SLO redirect validation error:", err);
    return NextResponse.json({ error: "SAML logout validation failed" }, { status: 401 });
  }

  if (!result.profile) {
    return NextResponse.redirect(`${getOrigin(req)}/en/login`, 302);
  }
  try {
    const target = await completeLogout({
      conn,
      profile: result.profile,
      req,
      relayState,
    });
    return NextResponse.redirect(target, 302);
  } catch (err) {
    console.error("SAML SLO response build error:", err);
    return NextResponse.json({ error: "SAML logout failed" }, { status: 500 });
  }
}

/** Single Logout Service (HTTP-POST binding). */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "Invalid SAML logout request" }, { status: 400 });
  }
  const SAMLRequest = form.get("SAMLRequest")?.toString();
  const relayState = form.get("RelayState")?.toString() ?? "";
  if (!SAMLRequest) {
    return NextResponse.json({ error: "Missing SAMLRequest" }, { status: 400 });
  }
  const conn = await resolveConnection(relayState || null);
  if (!conn) {
    return NextResponse.json({ error: "Unknown SSO connection" }, { status: 400 });
  }

  let result;
  try {
    const saml = buildSaml(conn, req);
    result = await saml.validatePostRequestAsync({ SAMLRequest });
  } catch (err) {
    console.error("SAML SLO POST validation error:", err);
    return NextResponse.json({ error: "SAML logout validation failed" }, { status: 401 });
  }
  if (!result.profile) {
    return NextResponse.redirect(`${getOrigin(req)}/en/login`, 302);
  }
  try {
    const target = await completeLogout({
      conn,
      profile: result.profile,
      req,
      relayState,
    });
    return NextResponse.redirect(target, 302);
  } catch (err) {
    console.error("SAML SLO response build error:", err);
    return NextResponse.json({ error: "SAML logout failed" }, { status: 500 });
  }
}
