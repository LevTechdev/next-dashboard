import "server-only";

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isMfaVerificationStale } from "@/lib/mfa-policy";
import { normalizeRole } from "@/lib/permissions";

/**
 * Admin MFA policy. Enabled by default in production (and forceable with
 * ADMIN_MFA_ENFORCEMENT=on for staging/tests; ADMIN_MFA_ENFORCEMENT=off opts out).
 *
 * Mutating admin operations are blocked until the admin enrolls a second
 * factor, and an enrolled admin whose last MFA proof is older than the 30-day
 * freshness window must step up via `/api/auth/step-up` (428 totpRequired)
 * before continuing.
 */
export function isAdminMfaEnforced(): boolean {
  const raw = (process.env.ADMIN_MFA_ENFORCEMENT ?? "").trim().toLowerCase();
  if (["on", "true", "1", "enforce", "required"].includes(raw)) return true;
  if (["off", "false", "0", "disabled"].includes(raw)) return false;
  return process.env.NODE_ENV === "production";
}

export async function checkAdminMfa(session: {
  user: { id: string; role: string };
}): Promise<NextResponse | null> {
  if (!isAdminMfaEnforced()) return null;
  if (normalizeRole(session.user.role) !== "ADMIN") return null;

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { totpEnabled: true },
  });
  if (!user?.totpEnabled) {
    return NextResponse.json(
      {
        error: "ADMIN_MFA_REQUIRED",
        code: "ADMIN_MFA_REQUIRED",
        message: "Administrators must enable two-factor authentication before changing settings.",
      },
      { status: 403 },
    );
  }
  if (await isMfaVerificationStale(session.user.id)) {
    return NextResponse.json(
      {
        error: "MFA_REVERIFY_REQUIRED",
        code: "MFA_REVERIFY_REQUIRED",
        totpRequired: true,
        message: "Re-verify your authenticator code before continuing.",
      },
      { status: 428 },
    );
  }
  return null;
}
