/**
 * Lightweight request/response helpers for invoice PDF downloads.
 *
 * Kept separate from invoice-pdf.tsx so routes can inspect a request and build
 * headers without pulling the PDF renderer (and React) into every HTML request.
 */

/** A client can opt into PDF with `?format=pdf` or an explicit Accept header. */
export function isInvoicePdfRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.searchParams.get("format")?.toLowerCase() === "pdf") return true;
  return (request.headers.get("accept") ?? "").toLowerCase().includes("application/pdf");
}

/** Turn an invoice number into a safe download filename. */
export function invoicePdfFilename(invoiceNumber: string): string {
  const safe = String(invoiceNumber ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);

  return `invoice-${safe || "download"}.pdf`;
}

/** A downloadable, non-cacheable PDF response with a stable filename. */
export function invoicePdfResponse(pdf: Uint8Array, filename: string): Response {
  const safeFilename = filename.replace(/["\r\n]/g, "");
  // Copy into an ArrayBuffer-backed view so this is a valid Response BodyInit
  // under TypeScript's DOM types as well as in Node/undici.
  const body = new Uint8Array(pdf.byteLength);
  body.set(pdf);

  return new Response(body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Content-Length": String(pdf.byteLength),
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
