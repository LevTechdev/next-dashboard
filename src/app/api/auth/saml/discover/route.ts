import { NextResponse } from "next/server";
import { resolveConnectionByEmail } from "@/lib/saml";
import { emailDomainOf } from "@/lib/sso";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/saml/discover?email=<addr>
 * Public IdP-discovery probe used by the login form: tells the visitor whether
 * their email domain is routed to an enterprise SSO connection and which
 * provider to name, without exposing connection secrets.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const email = url.searchParams.get("email") ?? "";
  const domain = emailDomainOf(email);
  const headers = { "Cache-Control": "no-store" };

  if (!domain) {
    return NextResponse.json({ domain: null, sso: false, enforced: false }, { headers });
  }

  const conn = await resolveConnectionByEmail(email);
  if (!conn) {
    return NextResponse.json({ domain, sso: false, enforced: false }, { headers });
  }

  return NextResponse.json(
    { domain, sso: true, providerName: conn.name || "SSO", enforced: Boolean(conn.enforceSso) },
    { headers },
  );
}
