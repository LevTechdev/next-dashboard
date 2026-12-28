import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/api-guard";
import { enqueueEmail } from "@/lib/email-outbox";
import { GET as downloadBillingInvoice } from "../download/route";

export const dynamic = "force-dynamic";

/**
 * POST /api/billing/invoices/[id]/email
 * Generates the billing invoice PDF and queues it (attached) through the
 * durable email outbox.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session, response } = await requireAuth(req);
    if (response) return response;

    const { id } = await params;
    const invoice = await prisma.invoice.findUnique({
      where: { id },
      select: {
        id: true,
        invoiceNumber: true,
        userId: true,
        amount: true,
        currency: true,
        createdAt: true,
        plan: { select: { name: true } },
        user: { select: { email: true } },
      },
    });
    if (!invoice || (invoice.userId && invoice.userId !== session.user.id)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    const to = invoice.user?.email?.trim() || session.user.email;
    if (!to) {
      return NextResponse.json({ error: "Invoice has no recipient email" }, { status: 400 });
    }

    const url = new URL(req.url);
    const currency = url.searchParams.get("currency") || invoice.currency || "USD";
    const invoiceHeaders = new Headers();
    const cookie = req.headers.get("cookie");
    const authorization = req.headers.get("authorization");
    if (cookie) invoiceHeaders.set("cookie", cookie);
    if (authorization) invoiceHeaders.set("authorization", authorization);
    const pdfRes = await downloadBillingInvoice(
      new Request(
        new URL(
          `/api/billing/invoices/${id}/download?currency=${encodeURIComponent(currency)}&format=pdf`,
          url.origin,
        ),
        { method: "GET", headers: invoiceHeaders },
      ),
      { params: Promise.resolve({ id }) },
    );
    if (!pdfRes.ok) return pdfRes;

    const pdfBase64 = Buffer.from(await pdfRes.arrayBuffer()).toString("base64");
    if (!pdfBase64) {
      return NextResponse.json({ error: "Unable to generate invoice PDF" }, { status: 500 });
    }
    const filename =
      pdfRes.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/)?.[1] ||
      `${invoice.invoiceNumber}.pdf`;
    const amount = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(Number(invoice.amount ?? 0));
    const date = new Date(invoice.createdAt).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const tenantId = (session as { user?: { tenantId?: string | null } })?.user?.tenantId ?? null;

    const queued = await enqueueEmail({
      to,
      template: "invoice",
      params: {
        invoiceNumber: invoice.invoiceNumber,
        amount,
        date,
        url: `${url.origin}/en/billing`,
        planName: invoice.plan?.name || "Subscription",
        attachmentBase64: pdfBase64,
        attachmentFilename: filename,
        attachmentContentType: "application/pdf",
      },
      userId: session.user.id,
      tenantId,
    });

    return NextResponse.json({
      success: true,
      queued: true,
      emailId: queued.id,
      to,
      filename,
    });
  } catch (error) {
    console.error("[invoice-email] billing invoice email failed:", error);
    return NextResponse.json({ error: "Unable to queue invoice email" }, { status: 500 });
  }
}
