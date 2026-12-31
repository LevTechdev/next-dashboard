import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockPrisma,
  mockRequireAuth,
  mockEnqueueEmail,
  mockOrderInvoiceGet,
  mockBillingDownloadGet,
} = vi.hoisted(() => ({
  mockPrisma: {
    order: { findUnique: vi.fn() },
    invoice: { findUnique: vi.fn() },
  },
  mockRequireAuth: vi.fn(),
  mockEnqueueEmail: vi.fn(),
  mockOrderInvoiceGet: vi.fn(),
  mockBillingDownloadGet: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/api-guard", () => ({ requireAuth: mockRequireAuth }));
vi.mock("@/lib/email-outbox", () => ({ enqueueEmail: mockEnqueueEmail }));
vi.mock("@/lib/tenancy", () => ({ sameTenant: () => true }));
vi.mock("../orders/[id]/invoice/route", () => ({ GET: mockOrderInvoiceGet }));
vi.mock("../billing/invoices/[id]/download/route", () => ({ GET: mockBillingDownloadGet }));

const orderEmailRoute = await import("@/app/api/orders/[id]/invoice/email/route");
const billingEmailRoute = await import("@/app/api/billing/invoices/[id]/email/route");

const PDF_BYTES = Buffer.from("%PDF-1.4\nfake invoice\n");
const PDF_RESPONSE = () =>
  new Response(PDF_BYTES, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="ORD-123.pdf"',
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAuth.mockResolvedValue({
    session: { user: { id: "admin-1", email: "admin@acme.test", tenantId: "tenant-1" } },
    response: null,
  });
  mockEnqueueEmail.mockResolvedValue({ id: "outbox-1" });
  mockOrderInvoiceGet.mockResolvedValue(PDF_RESPONSE());
  mockBillingDownloadGet.mockResolvedValue(
    new Response(PDF_BYTES, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": 'attachment; filename="INV-2026-001.pdf"',
      },
    }),
  );
});

describe("POST /api/orders/[id]/invoice/email", () => {
  it("attaches the generated PDF to the queued invoice email", async () => {
    mockPrisma.order.findUnique.mockResolvedValue({
      id: "order-1",
      orderNumber: "ORD-123",
      tenantId: "tenant-1",
      grandTotal: 150,
      createdAt: new Date("2026-09-26T10:00:00Z"),
      customer: { email: "customer@acme.test" },
    });
    const res = await orderEmailRoute.POST(
      new Request("http://localhost:3010/api/orders/order-1/invoice/email?currency=USD", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "order-1" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      queued: true,
      emailId: "outbox-1",
      to: "customer@acme.test",
      filename: "ORD-123.pdf",
    });
    expect(mockOrderInvoiceGet).toHaveBeenCalledTimes(1);
    const call = mockEnqueueEmail.mock.calls[0][0];
    expect(call).toMatchObject({
      to: "customer@acme.test",
      template: "invoice",
      tenantId: "tenant-1",
      params: {
        invoiceNumber: "ORD-123",
        attachmentFilename: "ORD-123.pdf",
        attachmentContentType: "application/pdf",
        attachmentBase64: PDF_BYTES.toString("base64"),
      },
    });
    expect(call.params.amount).toContain("$150.00");
  });

  it("returns 404 for an order outside the workspace", async () => {
    mockPrisma.order.findUnique.mockResolvedValue(null);
    const res = await orderEmailRoute.POST(
      new Request("http://localhost:3010/api/orders/missing/invoice/email", { method: "POST" }),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(res.status).toBe(404);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/billing/invoices/[id]/email", () => {
  it("queues the billing invoice PDF with attachment", async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: "inv-1",
      invoiceNumber: "INV-2026-001",
      userId: "admin-1",
      amount: 49,
      currency: "USD",
      createdAt: new Date("2026-09-26T10:00:00Z"),
      plan: { name: "Professional" },
      user: { email: "billing@acme.test" },
    });
    const res = await billingEmailRoute.POST(
      new Request("http://localhost:3010/api/billing/invoices/inv-1/email?currency=USD", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "inv-1" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      to: "billing@acme.test",
      filename: "INV-2026-001.pdf",
    });
    expect(mockEnqueueEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        template: "invoice",
        to: "billing@acme.test",
        params: expect.objectContaining({
          invoiceNumber: "INV-2026-001",
          planName: "Professional",
          attachmentBase64: PDF_BYTES.toString("base64"),
        }),
      }),
    );
  });
});
