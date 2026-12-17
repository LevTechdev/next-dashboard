import React from "react";
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { CURRENCIES, type SupportedCurrencyCode } from "@/lib/currency";

export type InvoicePdfStatusTone = "paid" | "pending" | "overdue" | "neutral";

export interface InvoicePdfLine {
  description: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface InvoicePdfParty {
  name: string;
  email?: string;
  address?: string;
  taxId?: string;
}

export interface InvoicePdfDetail {
  label: string;
  value: string;
}

export interface InvoicePdfPayment {
  status: string;
  method?: string;
  reference?: string;
}

export interface InvoicePdfFulfillment {
  carrier?: string;
  tracking?: string;
  address?: string;
}

/**
 * Canonical, display-ready invoice data.
 *
 * Every monetary value is already in `currency` (the routes convert and round
 * once, then pass the displayed numbers here). This keeps order invoices,
 * subscription invoices, and their printable HTML counterparts from drifting.
 */
export interface InvoicePdfData {
  invoiceNumber: string;
  issuedAt: Date | string;
  dueAt?: Date | string | null;
  status: string;
  statusTone?: InvoicePdfStatusTone;
  currency: string;
  subtitle?: string;
  issuer: InvoicePdfParty;
  billTo: InvoicePdfParty;
  lineItems: InvoicePdfLine[];
  subtotal: number;
  discount?: number;
  tax?: number;
  taxLabel?: string;
  shipping?: number;
  total: number;
  totalLabel?: string;
  details?: InvoicePdfDetail[];
  payment?: InvoicePdfPayment;
  fulfillment?: InvoicePdfFulfillment;
  qrDataUrl?: string;
  qrCaption?: string;
  reference?: string;
  notes?: string;
  footer?: string;
  accentColor?: string;
}

const DEFAULT_ACCENT = "#4f46e5";

const styles = StyleSheet.create({
  page: {
    padding: 38,
    paddingTop: 32,
    fontFamily: "Helvetica",
    fontSize: 9,
    color: "#27272a",
    backgroundColor: "#ffffff",
  },
  accent: {
    height: 5,
    width: "100%",
    borderRadius: 3,
    marginBottom: 22,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 22,
  },
  headerLeft: {
    width: "58%",
    paddingRight: 18,
  },
  headerRight: {
    width: "42%",
    alignItems: "flex-end",
  },
  brand: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#18181b",
    marginBottom: 3,
  },
  subtitle: {
    fontSize: 8,
    color: "#71717a",
    marginBottom: 7,
  },
  muted: {
    fontSize: 8,
    color: "#71717a",
    lineHeight: 1.35,
  },
  invoiceTitle: {
    fontSize: 22,
    fontWeight: "bold",
    letterSpacing: 0.6,
    color: "#18181b",
  },
  invoiceNumber: {
    fontSize: 9,
    color: "#52525b",
    marginTop: 3,
    marginBottom: 6,
  },
  status: {
    borderRadius: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    marginBottom: 7,
  },
  statusText: {
    fontSize: 7,
    fontWeight: "bold",
    color: "#ffffff",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  parties: {
    flexDirection: "row",
    backgroundColor: "#fafafa",
    borderWidth: 1,
    borderColor: "#eeeeef",
    borderRadius: 5,
    padding: 12,
    marginBottom: 14,
  },
  party: {
    width: "50%",
    paddingRight: 12,
  },
  partyRight: {
    width: "50%",
    paddingLeft: 12,
    borderLeftWidth: 1,
    borderLeftColor: "#e4e4e7",
  },
  sectionLabel: {
    fontSize: 7,
    fontWeight: "bold",
    color: "#a1a1aa",
    letterSpacing: 0.7,
    textTransform: "uppercase",
    marginBottom: 5,
  },
  partyName: {
    fontSize: 10,
    fontWeight: "bold",
    color: "#18181b",
    marginBottom: 3,
  },
  details: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 12,
    paddingTop: 7,
    paddingBottom: 7,
    borderTopWidth: 1,
    borderTopColor: "#f0f0f1",
    borderBottomWidth: 1,
    borderBottomColor: "#f0f0f1",
  },
  detail: {
    width: "50%",
    paddingVertical: 2,
  },
  detailLabel: {
    fontSize: 7,
    color: "#a1a1aa",
    marginBottom: 1,
  },
  detailValue: {
    fontSize: 8,
    color: "#3f3f46",
  },
  payment: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: 5,
    padding: 9,
    marginBottom: 12,
  },
  paymentLeft: {
    width: "62%",
    paddingRight: 12,
  },
  paymentTitle: {
    fontSize: 8,
    fontWeight: "bold",
    marginBottom: 2,
  },
  fulfillment: {
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: "#f8fafc",
    borderRadius: 5,
    padding: 9,
    marginBottom: 14,
  },
  fulfillmentBlock: {
    width: "48%",
  },
  table: {
    marginBottom: 10,
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#f4f4f5",
    borderRadius: 3,
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#f0f0f1",
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  tableHeaderText: {
    fontSize: 7,
    fontWeight: "bold",
    color: "#52525b",
    textTransform: "uppercase",
  },
  tableText: {
    fontSize: 8,
    color: "#3f3f46",
  },
  tableName: {
    fontSize: 8,
    fontWeight: "bold",
    color: "#27272a",
  },
  colDescription: { width: "46%" },
  colSku: { width: "14%" },
  colQuantity: { width: "8%", textAlign: "center" },
  colUnit: { width: "16%", textAlign: "right" },
  colTotal: { width: "16%", textAlign: "right" },
  totalsWrap: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginBottom: 14,
  },
  totals: {
    width: "44%",
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  totalLabel: {
    fontSize: 8,
    color: "#71717a",
  },
  totalValue: {
    fontSize: 8,
    color: "#27272a",
  },
  grand: {
    borderTopWidth: 1,
    borderTopColor: "#27272a",
    marginTop: 4,
    paddingTop: 5,
  },
  grandLabel: {
    fontSize: 10,
    fontWeight: "bold",
    color: "#18181b",
  },
  grandValue: {
    fontSize: 10,
    fontWeight: "bold",
    color: "#18181b",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#e4e4e7",
    paddingTop: 10,
  },
  qrBlock: {
    flexDirection: "row",
    width: "62%",
    paddingRight: 12,
  },
  qr: {
    width: 46,
    height: 46,
    marginRight: 8,
    borderWidth: 1,
    borderColor: "#e4e4e7",
    padding: 2,
  },
  qrCaption: {
    fontSize: 7,
    color: "#71717a",
    lineHeight: 1.35,
    width: 150,
  },
  footerRight: {
    width: "38%",
    alignItems: "flex-end",
  },
  footerText: {
    fontSize: 7,
    color: "#a1a1aa",
    textAlign: "right",
    lineHeight: 1.35,
  },
  emptyLine: {
    fontSize: 8,
    color: "#71717a",
    paddingVertical: 8,
  },
});

function safeAccent(value: string | undefined): string {
  return /^#[0-9a-f]{6}$/i.test(value ?? "") ? (value as string) : DEFAULT_ACCENT;
}

function statusBackground(tone: InvoicePdfStatusTone | undefined): string {
  if (tone === "paid") return "#059669";
  if (tone === "overdue") return "#dc2626";
  if (tone === "pending") return "#b45309";
  return "#52525b";
}

function resolveCurrency(currency: string): SupportedCurrencyCode {
  return currency in CURRENCIES ? (currency as SupportedCurrencyCode) : "USD";
}

function formatMoney(amount: number, currency: string): string {
  const cfg = CURRENCIES[resolveCurrency(currency)];
  const value = Number.isFinite(amount) ? amount : 0;
  const formatted = value.toLocaleString("en-US", {
    minimumFractionDigits: cfg.decimals,
    maximumFractionDigits: cfg.decimals,
  });
  return `${cfg.symbol}${formatted}`;
}

function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export function InvoiceDocument({ data }: { data: InvoicePdfData }) {
  const accent = safeAccent(data.accentColor);
  const statusBg = statusBackground(data.statusTone);
  const discount = Number(data.discount) || 0;
  const tax = Number(data.tax) || 0;
  const shipping = Number(data.shipping) || 0;
  const subtitle = data.subtitle ?? "Enterprise commerce & analytics";

  return (
    <Document
      title={`Invoice ${data.invoiceNumber}`}
      author={data.issuer.name}
      subject={`Invoice ${data.invoiceNumber}`}
      creator="Next Dashboard"
    >
      <Page size="A4" style={styles.page}>
        <View style={[styles.accent, { backgroundColor: accent }]} />

        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.brand}>{data.issuer.name}</Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
            {data.issuer.address ? <Text style={styles.muted}>{data.issuer.address}</Text> : null}
            {data.issuer.email ? <Text style={styles.muted}>{data.issuer.email}</Text> : null}
            {data.issuer.taxId ? (
              <Text style={[styles.muted, { marginTop: 5 }]}>
                Tax ID / NPWP: {data.issuer.taxId}
              </Text>
            ) : null}
          </View>

          <View style={styles.headerRight}>
            <Text style={styles.invoiceTitle}>INVOICE</Text>
            <Text style={styles.invoiceNumber}>#{data.invoiceNumber}</Text>
            <View style={[styles.status, { backgroundColor: statusBg }]}>
              <Text style={styles.statusText}>{data.status}</Text>
            </View>
            <Text style={styles.muted}>Issued {formatDate(data.issuedAt)}</Text>
            {data.dueAt ? <Text style={styles.muted}>Due {formatDate(data.dueAt)}</Text> : null}
            <Text style={[styles.muted, { marginTop: 4 }]}>
              Currency: {resolveCurrency(data.currency)}
            </Text>
          </View>
        </View>

        <View style={styles.parties}>
          <View style={styles.party}>
            <Text style={styles.sectionLabel}>Bill To</Text>
            <Text style={styles.partyName}>{data.billTo.name}</Text>
            {data.billTo.email ? <Text style={styles.muted}>{data.billTo.email}</Text> : null}
            {data.billTo.address ? <Text style={styles.muted}>{data.billTo.address}</Text> : null}
          </View>
          <View style={styles.partyRight}>
            <Text style={styles.sectionLabel}>Issued By</Text>
            <Text style={styles.partyName}>{data.issuer.name}</Text>
            {data.issuer.address ? <Text style={styles.muted}>{data.issuer.address}</Text> : null}
            {data.issuer.email ? <Text style={styles.muted}>{data.issuer.email}</Text> : null}
          </View>
        </View>

        {data.details && data.details.length > 0 ? (
          <View style={styles.details}>
            {data.details.map((detail) => (
              <View key={`${detail.label}-${detail.value}`} style={styles.detail}>
                <Text style={styles.detailLabel}>{detail.label}</Text>
                <Text style={styles.detailValue}>{detail.value}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {data.payment ? (
          <View
            style={[
              styles.payment,
              {
                borderColor: data.payment.status.toUpperCase() === "PAID" ? "#bbf7d0" : "#fde68a",
                backgroundColor:
                  data.payment.status.toUpperCase() === "PAID" ? "#f0fdf4" : "#fffbeb",
              },
            ]}
          >
            <View style={styles.paymentLeft}>
              <Text
                style={[
                  styles.paymentTitle,
                  {
                    color: data.payment.status.toUpperCase() === "PAID" ? "#166534" : "#b45309",
                  },
                ]}
              >
                {data.payment.status.toUpperCase() === "PAID"
                  ? "Payment confirmed"
                  : "Payment pending"}
              </Text>
              {data.payment.method ? <Text style={styles.muted}>{data.payment.method}</Text> : null}
            </View>
            <View style={{ alignItems: "flex-end" }}>
              {data.payment.reference ? (
                <Text style={styles.muted}>Ref: {data.payment.reference}</Text>
              ) : null}
              <Text style={[styles.muted, { marginTop: 3 }]}>Status: {data.payment.status}</Text>
            </View>
          </View>
        ) : null}

        {data.fulfillment ? (
          <View style={styles.fulfillment}>
            <View style={styles.fulfillmentBlock}>
              <Text style={styles.sectionLabel}>Fulfillment</Text>
              {data.fulfillment.carrier ? (
                <Text style={styles.muted}>Carrier: {data.fulfillment.carrier}</Text>
              ) : null}
              {data.fulfillment.tracking ? (
                <Text style={styles.muted}>Tracking: {data.fulfillment.tracking}</Text>
              ) : null}
            </View>
            <View style={styles.fulfillmentBlock}>
              <Text style={styles.sectionLabel}>Delivery Address</Text>
              <Text style={styles.muted}>{data.fulfillment.address || "—"}</Text>
            </View>
          </View>
        ) : null}

        <View style={styles.table}>
          <View style={styles.tableHeader}>
            <Text style={[styles.tableHeaderText, styles.colDescription]}>Item & Description</Text>
            <Text style={[styles.tableHeaderText, styles.colSku]}>SKU</Text>
            <Text style={[styles.tableHeaderText, styles.colQuantity]}>Qty</Text>
            <Text style={[styles.tableHeaderText, styles.colUnit]}>Unit Price</Text>
            <Text style={[styles.tableHeaderText, styles.colTotal]}>Line Total</Text>
          </View>

          {data.lineItems.length > 0 ? (
            data.lineItems.map((line, index) => (
              <View key={`${line.description}-${index}`} style={styles.tableRow} wrap={false}>
                <View style={styles.colDescription}>
                  <Text style={styles.tableName}>{line.description}</Text>
                </View>
                <Text style={[styles.tableText, styles.colSku]}>{line.sku || "—"}</Text>
                <Text style={[styles.tableText, styles.colQuantity]}>{line.quantity}</Text>
                <Text style={[styles.tableText, styles.colUnit]}>
                  {formatMoney(line.unitPrice, data.currency)}
                </Text>
                <Text style={[styles.tableText, styles.colTotal]}>
                  {formatMoney(line.lineTotal, data.currency)}
                </Text>
              </View>
            ))
          ) : (
            <Text style={styles.emptyLine}>No line items recorded for this invoice.</Text>
          )}
        </View>

        <View style={styles.totalsWrap}>
          <View style={styles.totals}>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Subtotal</Text>
              <Text style={styles.totalValue}>{formatMoney(data.subtotal, data.currency)}</Text>
            </View>
            {discount > 0 ? (
              <View style={styles.totalRow}>
                <Text style={[styles.totalLabel, { color: "#b91c1c" }]}>Discount</Text>
                <Text style={[styles.totalValue, { color: "#b91c1c" }]}>
                  -{formatMoney(discount, data.currency)}
                </Text>
              </View>
            ) : null}
            {shipping > 0 ? (
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Shipping</Text>
                <Text style={styles.totalValue}>{formatMoney(shipping, data.currency)}</Text>
              </View>
            ) : null}
            {tax !== 0 ? (
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>{data.taxLabel || "Tax"}</Text>
                <Text style={styles.totalValue}>{formatMoney(tax, data.currency)}</Text>
              </View>
            ) : null}
            <View style={[styles.totalRow, styles.grand]}>
              <Text style={styles.grandLabel}>{data.totalLabel || "Total Due"}</Text>
              <Text style={styles.grandValue}>{formatMoney(data.total, data.currency)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.footer}>
          <View style={styles.qrBlock}>
            {data.qrDataUrl ? <Image src={data.qrDataUrl} style={styles.qr} /> : null}
            <View>
              {data.qrCaption ? <Text style={styles.qrCaption}>{data.qrCaption}</Text> : null}
              {data.reference ? (
                <Text style={[styles.muted, { marginTop: 4, fontFamily: "Courier" }]}>
                  Ref: {data.reference}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={styles.footerRight}>
            {data.notes ? <Text style={styles.footerText}>{data.notes}</Text> : null}
            {data.footer ? (
              <Text style={[styles.footerText, { marginTop: 4 }]}>{data.footer}</Text>
            ) : null}
          </View>
        </View>
      </Page>
    </Document>
  );
}

/** Render the canonical invoice model to a real PDF byte stream. */
export async function renderInvoicePdf(data: InvoicePdfData): Promise<Uint8Array> {
  return new Uint8Array(await renderToBuffer(<InvoiceDocument data={data} />));
}
