import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/api-guard";
import { enqueueEmail } from "@/lib/email-outbox";
import { sameTenant } from "@/lib/tenancy";
import { GET as getOrderInvoice } from "../route";

export const dynamic = "force-dynamic";

/**
 * POST /api/orders/[id]/invoice/email
 * Generates the order's PDF invoice and queues it to the customer through the
 * durable email outbox (with the PDF attached).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session, response } = await requireAuth(req);
    if (response) return response;

    const { id } = await params;
    const tenantId = (session as { user?: { tenantId?: string | null } })?.user?.tenantId ?? null;
    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        orderNumber: true,
        tenantId: true,
        grandTotal: true,
        createdAt: true,
        customer: { select: { email: true } },
      },
    });
    if (!order || !sameTenant(tenantId, order)) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const to = order.customer?.email?.trim() || session.user.email;
    if (!to) {
      return NextResponse.json({ error: "Order has no customer email" }, { status: 400 });
    }

    const url = new URL(req.url);
    const currency = url.searchParams.get("currency") || "USD";
    const invoiceHeaders = new Headers();
    const cookie = req.headers.get("cookie");
    const authorization = req.headers.get("authorization");
    if (cookie) invoiceHeaders.set("cookie", cookie);
    if (authorization) invoiceHeaders.set("authorization", authorization);
    const pdfRes = await getOrderInvoice(
      new Request(
        new URL(
          `/api/orders/${id}/invoice?currency=${encodeURIComponent(currency)}&format=pdf`,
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
    const invoiceNumber = order.orderNumber || `ORD-${id.slice(0, 8)}`;
    const filename =
      pdfRes.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/)?.[1] ||
      `${invoiceNumber}.pdf`;
    const amount = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(Number(order.grandTotal ?? 0));
    const date = new Date(order.createdAt).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    const queued = await enqueueEmail({
      to,
      template: "invoice",
      params: {
        invoiceNumber,
        amount,
        date,
        url: `${url.origin}/en/orders/${order.id}`,
        planName: "Order invoice",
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
    console.error("[invoice-email] order invoice email failed:", error);
    return NextResponse.json({ error: "Unable to queue invoice email" }, { status: 500 });
  }
}
