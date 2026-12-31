import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth";
import { resolveEnforcedSsoForEmail } from "@/lib/saml";
import { logSecurityEvent } from "@/lib/security-events";

/**
 * POST /api/auth/reset-password
 * Accepts { token, password }, validates the token and expiry, then updates
 * the user's password and clears the token.
 */
export async function POST(req: Request) {
  try {
    const { token, password } = await req.json();

    if (!token || typeof token !== "string") {
      return NextResponse.json({ error: "Invalid or expired token" }, { status: 400 });
    }
    if (!password || typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters" },
        { status: 400 },
      );
    }

    const user = await prisma.user.findFirst({
      where: {
        verificationToken: token,
        verificationTokenExpires: { gt: new Date() },
      },
    });

    if (!user) {
      return NextResponse.json({ error: "Invalid or expired token" }, { status: 400 });
    }

    const enforcedSso = await resolveEnforcedSsoForEmail(user.email);
    if (enforcedSso) {
      await logSecurityEvent({
        userId: user.id,
        type: "SSO_REQUIRED",
        req,
        metadata: { via: "reset_password", provider: enforcedSso.name },
        tenantId: user.tenantId,
      });
      return NextResponse.json(
        { error: "SSO_REQUIRED", code: "SSO_REQUIRED", providerName: enforcedSso.name },
        { status: 403 },
      );
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: await hashPassword(password),
        verificationToken: null,
        verificationTokenExpires: null,
        // Clears the lockdown a "this wasn't me" revoke set: the password is
        // new, so the credential whoever else had is now worthless and sign-in
        // can reopen.
        passwordResetRequired: false,
        passwordChangedAt: new Date(),
      },
    });

    await prisma.activityLog.create({
      data: {
        action: "RESET_PASSWORD",
        entity: "User",
        entityId: user.id,
        details: `Password reset for ${user.email}`,
        userId: user.id,
        tenantId: user.tenantId,
      },
    });

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
