import "server-only";

import QRCode from "qrcode";
import { prisma } from "@/lib/db";
import { enqueueEmail } from "@/lib/email-outbox";
import { CURRENCIES, type SupportedCurrencyCode } from "@/lib/currency";
import { parseInvoiceSnapshot } from "@/lib/invoice-snapshot";
import { getTenantBranding } from "@/lib/tenant-branding";
import type { InvoicePdfData } from "@/lib/invoice-pdf";
import { invoicePdfFilename } from "@/lib/invoice-pdf-request";

export interface InvoiceEmailQueueResult {
  queued: boolean;
  emailId?: string;
  to?: string;
  filename?: string;
  reason?: string;
}

/**
 * Render a billing invoice PDF and queue it through the durable outbox.
 * Used by payment-success webhooks so receipts leave automatically without
 * blocking the gateway response on SMTP / Resend. Best-effort: never throws.
 */
export async function queueBillingInvoiceEmail(
  invoiceId: string,
  opts: { source?: string; to?: string } = {},
): Promise<InvoiceEmailQueueResult> {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        plan: { select: { name: true, interval: true } },
        user: { select: { name: true, email: true, tenantId: true } },
      },
    });
    if (!invoice) return { queued: false, reason: "invoice not found" };
    const to = opts.to?.trim() || invoice.user?.email?.trim();
    if (!to) return { queued: false, reason: "invoice has no recipient email" };

    const snapshot = parseInvoiceSnapshot(invoice.snapshotJson);
    const requested = (snapshot?.currency || invoice.currency || "USD").toUpperCase();
    const displayCode: SupportedCurrencyCode = (
      requested in CURRENCIES ? requested : "USD"
    ) as SupportedCurrencyCode;
    const displayCfg = CURRENCIES[displayCode];
    const issueAmount = snapshot?.amount ?? invoice.amount;
    const issueCurrency = (snapshot?.currency || invoice.currency || "USD").toUpperCase();
    const amountInDisplay =
      displayCode === issueCurrency
        ? issueAmount
        : issueCurrency === "USD"
          ? issueAmount * displayCfg.rate
          : issueAmount;
    const fmtMoney = (n: number) => {
      const formatted =
        displayCfg.decimals === 0
          ? Math.round(n).toLocaleString("en-US")
          : n.toLocaleString("en-US", {
              minimumFractionDigits: displayCfg.decimals,
              maximumFractionDigits: displayCfg.decimals,
            });
      return `${displayCfg.symbol}${formatted}`;
    };
    const fmtDate = (d: Date | string | null) =>
      d
        ? new Date(d).toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
          })
        : "—";
    const isPaid = invoice.status === "PAID";
    const subtotal = amountInDisplay * 0.89;
    const tax = amountInDisplay - subtotal;
    const planName = snapshot?.plan.name || invoice.plan?.name || "Professional Plan";
    const planInterval = (
      snapshot?.plan.interval ||
      invoice.plan?.interval ||
      "MONTHLY"
    ).toUpperCase();
    const paymentMethod = invoice.paymentMethod
      ? invoice.paymentMethod.replace(/_/g, " ")
      : "Stripe Recurring Billing";
    const tenantId = invoice.user?.tenantId || "default";
    const branding = getTenantBranding(tenantId);
    const appUrl =
      process.env.APP_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      process.env.NEXTAUTH_URL ||
      "http://localhost:3010";
    const verifyUrl = `${appUrl}/en/billing`;
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
      margin: 1,
      width: 140,
      color: { dark: "#18181b", light: "#ffffff" },
    });

    const pdfData: InvoicePdfData = {
      invoiceNumber: invoice.invoiceNumber,
      issuedAt: invoice.createdAt,
      dueAt: invoice.periodEnd,
      status: invoice.status,
      statusTone: isPaid ? "paid" : invoice.status === "OVERDUE" ? "overdue" : "pending",
      currency: displayCode,
      subtitle: "SaaS Subscription Billing & Infrastructure",
      issuer: {
        name: branding.brandName,
        address: branding.invoiceAddress,
        taxId: branding.taxId,
      },
      billTo: {
        name: invoice.user?.name || "Subscriber",
        email: invoice.user?.email || to,
      },
      lineItems: [
        {
          description: `${planName} Subscription`,
          sku: planInterval,
          quantity: 1,
          unitPrice: amountInDisplay,
          lineTotal: amountInDisplay,
        },
      ],
      subtotal,
      tax,
      taxLabel: "VAT / PPN (11%)",
      total: amountInDisplay,
      totalLabel: "Total Due / Paid",
      details: [
        {
          label: "Billing period",
          value: `${fmtDate(invoice.periodStart)} — ${fmtDate(invoice.periodEnd)}`,
        },
        { label: "Billing cycle", value: planInterval },
      ],
      payment: {
        status: invoice.status,
        method: paymentMethod,
        reference: invoice.id,
      },
      qrDataUrl,
      qrCaption: "Scan to verify this invoice against the billing ledger.",
      reference: invoice.id,
      notes: branding.invoiceFooterNote,
      footer: `Generated automatically by ${branding.brandName}.`,
      accentColor: branding.accentColor,
    };

    const { renderInvoicePdf } = await import("@/lib/invoice-pdf");
    const pdf = await renderInvoicePdf(pdfData);
    const filename = invoicePdfFilename(invoice.invoiceNumber);
    const queued = await enqueueEmail({
      to,
      template: "invoice",
      params: {
        invoiceNumber: invoice.invoiceNumber,
        amount: fmtMoney(amountInDisplay),
        date: fmtDate(invoice.paidAt ?? invoice.createdAt),
        url: verifyUrl,
        planName,
        attachmentBase64: Buffer.from(pdf).toString("base64"),
        attachmentFilename: filename,
        attachmentContentType: "application/pdf",
        invoiceId: invoice.id,
        source: opts.source ?? "webhook",
      },
      userId: invoice.userId ?? undefined,
      tenantId: invoice.user?.tenantId ?? undefined,
    });
    return { queued: true, emailId: queued.id, to, filename };
  } catch (error) {
    console.error("[invoice-email] auto delivery failed:", error);
    return {
      queued: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
