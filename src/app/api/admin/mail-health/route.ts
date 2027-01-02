import { requireAuth } from "@/lib/api-guard";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { normalizeRole } from "@/lib/permissions";
import { checkAdminMfa } from "@/lib/admin-mfa";
import { describeMailConfiguration } from "@/lib/email";
import {
  emailOutboxHealth,
  requeueOutboxEmailById,
  resendLatestFailedOutboxEmail,
} from "@/lib/email-outbox";

export const dynamic = "force-dynamic";

/**
 * Admin live mail-delivery health.
 *
 * Resolved transport + from-address sanity (describeMailConfiguration — the
 * same resolver the send path uses, so the panel can never disagree with what
 * a send would actually do), the durable outbox queue depths, and the most
 * recent FAILED rows with their provider/SMTP error reasons — the evidence a
 * platform admin needs to answer "users say they get no email".
 *
 * POST /api/admin/mail-health/resend re-queues the most recent failed row
 * (resetting its attempt budget) and drains it immediately, so a fixed
 * configuration can be verified end-to-end with one click.
 */

const RECENT_FAILED_LIMIT = 8;
const RECENT_INVOICES_LIMIT = 10;

function attachmentFilenameFromParams(params: unknown): string | null {
  if (!params || typeof params !== "object") return null;
  const raw = (params as Record<string, unknown>).attachmentFilename;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function hasAttachmentFromParams(params: unknown): boolean {
  if (!params || typeof params !== "object") return false;
  const raw = (params as Record<string, unknown>).attachmentBase64;
  return typeof raw === "string" && raw.length > 0;
}

/**
 * POST: one-click resend of the most recent FAILED email (attempt budget
 * reset, drained immediately). ADMIN-only like the report itself.
 */
export async function POST(req: Request) {
  const { session, response } = await requireAuth(req);
  if (response) return response;

  if (normalizeRole(session.user.role) !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const mfaResponse = await checkAdminMfa(session);
  if (mfaResponse) return mfaResponse;

  try {
    const body = (await req.json().catch(() => ({}))) as { outboxId?: unknown };
    const outboxId =
      typeof body?.outboxId === "string" && body.outboxId.trim() ? body.outboxId.trim() : null;
    if (outboxId) {
      const result = await requeueOutboxEmailById(outboxId);
      if (result.status === "none") {
        return NextResponse.json({ error: "Email not found" }, { status: 404 });
      }
      return NextResponse.json(result);
    }
    const result = await resendLatestFailedOutboxEmail();
    if (result.status === "none") {
      return NextResponse.json({ status: "none", message: "No failed email to resend." });
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("Error resending failed email:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const { session, response } = await requireAuth(req);
  if (response) return response;

  if (normalizeRole(session.user.role) !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  try {
    const [config, health, recentFailed, recentInvoiceEmails] = await Promise.all([
      Promise.resolve(describeMailConfiguration()),
      emailOutboxHealth(),
      prisma.emailOutbox.findMany({
        where: { status: "FAILED" },
        orderBy: { updatedAt: "desc" },
        take: RECENT_FAILED_LIMIT,
        select: {
          id: true,
          to: true,
          template: true,
          attempts: true,
          maxAttempts: true,
          lastError: true,
          transport: true,
          params: true,
          updatedAt: true,
        },
      }),
      prisma.emailOutbox.findMany({
        where: { template: "invoice" },
        orderBy: { createdAt: "desc" },
        take: RECENT_INVOICES_LIMIT,
        select: {
          id: true,
          to: true,
          status: true,
          attempts: true,
          maxAttempts: true,
          lastError: true,
          transport: true,
          params: true,
          createdAt: true,
          sentAt: true,
        },
      }),
    ]);

    return NextResponse.json({
      config: {
        transport: config.transport,
        from: config.from ?? null,
        warnings: config.warnings,
        // From-address sanity at a glance: the classic failure is a sender
        // the provider will not deliver for (Resend's sandbox, or a From on
        // a domain nobody verified).
        sandboxSender: config.from != null && /@resend\.dev$/i.test(config.from),
      },
      outbox: health,
      recentFailed: recentFailed.map((r) => ({
        id: r.id,
        to: r.to,
        template: r.template,
        attempts: r.attempts,
        maxAttempts: r.maxAttempts,
        lastError: r.lastError,
        transport: r.transport,
        attachmentFilename: attachmentFilenameFromParams(r.params),
        at: r.updatedAt.toISOString(),
      })),
      recentInvoiceEmails: recentInvoiceEmails.map((r) => ({
        id: r.id,
        to: r.to,
        status: r.status,
        attempts: r.attempts,
        maxAttempts: r.maxAttempts,
        lastError: r.lastError,
        transport: r.transport,
        attachmentFilename: attachmentFilenameFromParams(r.params),
        hasAttachment: hasAttachmentFromParams(r.params),
        at: r.createdAt.toISOString(),
        sentAt: r.sentAt ? r.sentAt.toISOString() : null,
      })),
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Error building mail-health report:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
