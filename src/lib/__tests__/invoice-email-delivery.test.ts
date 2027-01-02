import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockInvoiceFindUnique, mockEnqueueEmail, mockRenderInvoicePdf, mockQRCode, mockBranding } =
  vi.hoisted(() => ({
    mockInvoiceFindUnique: vi.fn(),
    mockEnqueueEmail: vi.fn(),
    mockRenderInvoicePdf: vi.fn(),
    mockQRCode: vi.fn(),
    mockBranding: vi.fn(),
  }));

vi.mock("@/lib/db", () => ({
  prisma: { invoice: { findUnique: mockInvoiceFindUnique } },
}));
vi.mock("@/lib/email-outbox", () => ({ enqueueEmail: mockEnqueueEmail }));
vi.mock("qrcode", () => ({ default: { toDataURL: mockQRCode } }));
vi.mock("@/lib/invoice-pdf", () => ({ renderInvoicePdf: mockRenderInvoicePdf }));
vi.mock("@/lib/invoice-pdf-request", () => ({
  invoicePdfFilename: (num: string) => `${num}.pdf`,
}));
vi.mock("@/lib/invoice-snapshot", () => ({ parseInvoiceSnapshot: () => null }));
vi.mock("@/lib/tenant-branding", () => ({
  getTenantBranding: () => mockBranding(),
}));

const { queueBillingInvoiceEmail } = await import("@/lib/invoice-email-delivery");

const PDF = Buffer.from("%PDF-1.4 auto invoice");

beforeEach(() => {
  vi.clearAllMocks();
  mockEnqueueEmail.mockResolvedValue({ id: "outbox-auto-1" });
  mockRenderInvoicePdf.mockResolvedValue(PDF);
  mockQRCode.mockResolvedValue("data:image/png;base64,qr");
  mockBranding.mockReturnValue({
    brandName: "Next Dashboard",
    invoiceAddress: "Addr",
    taxId: "TAX-1",
    invoiceFooterNote: "Thanks",
    accentColor: "#6366f1",
  });
  mockInvoiceFindUnique.mockResolvedValue({
    id: "inv-1",
    invoiceNumber: "INV-2026-777",
    status: "PAID",
    amount: 29,
    currency: "USD",
    userId: "u-1",
    createdAt: new Date("2026-09-26T10:00:00Z"),
    paidAt: new Date("2026-09-26T10:05:00Z"),
    periodStart: new Date("2026-09-26T10:00:00Z"),
    periodEnd: new Date("2026-10-26T10:00:00Z"),
    paymentMethod: "stripe",
    snapshotJson: null,
    plan: { name: "Pro", interval: "MONTHLY" },
    user: { name: "Ada Lovelace", email: "ada@acme.test", tenantId: "tenant-1" },
  });
});

describe("queueBillingInvoiceEmail", () => {
  it("renders the invoice PDF and queues it with the attachment", async () => {
    const result = await queueBillingInvoiceEmail("inv-1", { source: "stripe_checkout" });
    expect(result).toMatchObject({
      queued: true,
      emailId: "outbox-auto-1",
      to: "ada@acme.test",
      filename: "INV-2026-777.pdf",
    });
    expect(mockEnqueueEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ada@acme.test",
        template: "invoice",
        tenantId: "tenant-1",
        params: expect.objectContaining({
          invoiceNumber: "INV-2026-777",
          attachmentFilename: "INV-2026-777.pdf",
          attachmentBase64: PDF.toString("base64"),
          source: "stripe_checkout",
        }),
      }),
    );
  });

  it("returns a non-throwing refusal when the invoice has no recipient", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv-2",
      invoiceNumber: "INV-2",
      status: "PAID",
      amount: 10,
      currency: "USD",
      userId: null,
      plan: null,
      user: null,
    });
    const result = await queueBillingInvoiceEmail("inv-2");
    expect(result.queued).toBe(false);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});
