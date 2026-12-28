"use client";

import { useTranslations, useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useState, useEffect, useCallback, Fragment } from "react";
import { useAuth } from "@/hooks/use-auth";
import {
  CheckIcon,
  XIcon,
  ClockIcon,
  RefreshCwIcon,
  ZapIcon,
  UsersIcon,
  FileTextIcon,
  CreditCardIcon,
  BanIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  DownloadIcon,
} from "lucide-animated";
import {
  ShoppingCart,
  Shield,
  BarChart3,
  Loader2,
  AlertTriangle,
  ChevronDown,
  Wallet,
  Landmark,
  Sliders,
  Building2,
  CheckCircle2,
  Mail,
} from "lucide-react";
import { TaxNexusEngine } from "@/components/billing/tax-nexus-engine";
import { UsageQuotaCard } from "@/components/billing/usage-quota-card";
import { QrisPaymentSystem } from "@/components/billing/qris-payment-system";
import { InvoiceCustomizerDialog } from "@/components/billing/invoice-customizer-dialog";
import { QrisBrandIcon, DanaBrandIcon } from "@/components/ui/brand-icons";
import { AnimatedDisclosure } from "@/components/ui/animated-disclosure";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { CURRENCIES, SupportedCurrencyCode, type CurrencyConfig } from "@/lib/currency";
import { cn, formatCurrency } from "@/lib/utils";
import { useCurrency } from "@/components/currency-provider";
import { openSnapPopup } from "@/lib/snap-popup";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-provider";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

// ─── Types ──────────────────────────────────────────────────────────────────

interface Plan {
  id: string;
  name: string;
  description: string | null;
  price: number;
  yearlyPrice: number | null;
  interval: string;
  features: string[];
  maxOrders: number | null;
  maxTeamMembers: number | null;
  hasAnalytics: boolean;
  hasReports: boolean;
  hasMultiChannel: boolean;
  hasApiAccess: boolean;
  hasRoleBasedAccess: boolean;
  supportLevel: string;
  isActive: boolean;
  popular: boolean;
  sortOrder: number;
  stripePriceId: string | null;
}

interface SubscriptionData {
  subscription: {
    id: string;
    userId: string;
    planId: string;
    plan: Plan;
    status: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    cancelAtPeriodEnd: boolean;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    createdAt: string;
  } | null;
}

interface Invoice {
  id: string;
  invoiceNumber: string;
  planId: string | null;
  plan: { name: string } | null;
  amount: number;
  currency: string;
  status: string;
  description: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  paymentMethod: string | null;
  createdAt: string;
}

interface InvoicesResponse {
  invoices: Invoice[];
  totals: { totalPaid: number; totalInvoices: number };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatDate(dateStr: string | null) {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function daysRemaining(endDate: string | null): number {
  if (!endDate) return 0;
  const end = new Date(endDate);
  const now = new Date();
  return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
}

const STATUS_COLORS: Record<string, BadgeProps["variant"]> = {
  ACTIVE: "success",
  CANCELED: "danger",
  PAST_DUE: "warning",
  TRIALING: "info",
  PAID: "success",
  PENDING: "warning",
  OVERDUE: "danger",
  REFUNDED: "info",
};

const SUPPORT_LABELS: Record<string, string> = {
  email: "Email Support",
  priority: "Priority Support",
  dedicated: "24/7 Dedicated",
};

/** Midtrans local payment channels offered in the plan-confirm dialog. */
const PAYMENT_CHANNELS = ["dana", "gopay", "qris", "bank_transfer", "credit_card"] as const;

const channelKey = (channel: string) =>
  `channel${channel
    .split("_") // snake → CapitalizedCamel: bank_transfer → channelBankTransfer
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")}`;

/** Normalizes a DB/source currency string to a supported code (defaults to USD). */
function toSupportedCurrency(code: string): SupportedCurrencyCode {
  const upper = (code || "USD").toUpperCase();
  return (CURRENCIES as Record<string, CurrencyConfig>)[upper]
    ? (upper as SupportedCurrencyCode)
    : "USD";
}

function getPlanFeatures(plan: Plan) {
  return [
    {
      label: "Orders",
      value: plan.maxOrders ? `Up to ${plan.maxOrders.toLocaleString()}/month` : "Unlimited",
      included: true,
    },
    {
      label: "Team Members",
      value: plan.maxTeamMembers ? `Up to ${plan.maxTeamMembers}` : "Unlimited",
      included: true,
    },
    { label: "Analytics", included: plan.hasAnalytics },
    { label: "Reports & Insights", included: plan.hasReports },
    { label: "Multi-Channel", included: plan.hasMultiChannel },
    { label: "API Access", included: plan.hasApiAccess },
    { label: "Role-Based Access", included: plan.hasRoleBasedAccess },
    {
      label: "Support",
      value: SUPPORT_LABELS[plan.supportLevel] || plan.supportLevel,
      included: true,
    },
  ];
}

// ─── Main Page ──────────────────────────────────────────────────────────────

export default function BillingPage() {
  const tbilling = useTranslations("billing");
  const { currency } = useCurrency();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState("overview");

  // Deep-link support: /billing?tab=plans opens the Plans tab directly
  // (usage card and 402 banners link here). Reacts to query changes — a
  // same-route click from the usage card swaps the URL query without
  // remounting, so a mount-only effect would keep the old tab.
  const searchParams = useSearchParams();
  const tabParam = searchParams?.get("tab");
  useEffect(() => {
    const tab = tabParam || new URLSearchParams(window.location.search).get("tab");
    if (tab) setActiveTab(tab);
  }, [tabParam]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{tbilling("title")}</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{tbilling("subtitle")}</p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="overview" className="flex items-center gap-2">
            <ZapIcon size={16} className="h-4 w-4" />
            {tbilling("tabOverview")}
          </TabsTrigger>
          <TabsTrigger value="plans" className="flex items-center gap-2">
            <Shield className="h-4 w-4" />
            {tbilling("tabPlans")}
          </TabsTrigger>
          <TabsTrigger value="invoices" className="flex items-center gap-2">
            <FileTextIcon size={16} className="h-4 w-4" />
            {tbilling("tabInvoices")}
          </TabsTrigger>
          <TabsTrigger value="payment" className="flex items-center gap-2">
            <CreditCardIcon size={16} className="h-4 w-4" />
            {tbilling("tabPayment")}
          </TabsTrigger>
          <TabsTrigger value="taxNexus" className="flex items-center gap-2">
            <Landmark className="h-4 w-4" />
            {tbilling("tabTaxNexus")}
          </TabsTrigger>
          <TabsTrigger value="qris" className="flex items-center gap-2">
            <QrisBrandIcon size={16} />
            {tbilling("tabQris")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <OverviewTab />
        </TabsContent>
        <TabsContent value="plans" className="mt-6">
          <PlansTab />
        </TabsContent>
        <TabsContent value="invoices" className="mt-6">
          <InvoicesTab />
        </TabsContent>
        <TabsContent value="payment" className="mt-6">
          <PaymentTab />
        </TabsContent>
        <TabsContent value="taxNexus" className="mt-6">
          <TaxNexusEngine />
        </TabsContent>
        <TabsContent value="qris" className="mt-6">
          <QrisPaymentSystem />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Overview Tab ───────────────────────────────────────────────────────────

function OverviewTab() {
  const tbilling = useTranslations("billing");
  const { user } = useAuth();
  const tcommon = useTranslations("common");
  const { currency, formatMoney } = useCurrency();
  const [subData, setSubData] = useState<SubscriptionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [invoices, setInvoices] = useState<InvoicesResponse | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [subRes, invRes] = await Promise.all([
        fetch("/api/billing/subscription"),
        fetch("/api/billing/invoices?limit=5"),
      ]);
      if (subRes.ok) setSubData(await subRes.json());
      if (invRes.ok) setInvoices(await invRes.json());
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
  }, [fetchData]);

  const confirm = useConfirm();

  const handleCancel = async () => {
    const ok = await confirm({
      description: tbilling("cancelConfirm"),
      confirmLabel: tcommon("confirm"),
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await fetch("/api/billing/subscription", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      if (res.ok) {
        toast.success(tbilling("canceledToast"));
        fetchData();
      } else {
        toast.error(tbilling("cancelFailed"));
      }
    } catch {
      toast.error(tbilling("cancelFailed"));
    }
  };

  const handleReactivate = async () => {
    try {
      const res = await fetch("/api/billing/subscription", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reactivate" }),
      });
      if (res.ok) {
        toast.success(tbilling("reactivatedToast"));
        fetchData();
      } else {
        toast.error(tbilling("reactivateFailed"));
      }
    } catch {
      toast.error(tbilling("reactivateFailed"));
    }
  };

  const locale = useLocale();
  const [portalLoading, setPortalLoading] = useState(false);

  // Open the Stripe Customer Portal (payment methods, invoices, subscription)
  const handleOpenPortal = async () => {
    setPortalLoading(true);
    try {
      const res = await fetch("/api/billing/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.url) window.location.href = data.url;
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || tbilling("portalError"));
      }
    } catch {
      toast.error(tbilling("portalError"));
    } finally {
      setPortalLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
      </div>
    );
  }

  const sub = subData?.subscription;
  const daysLeft = sub ? daysRemaining(sub.currentPeriodEnd) : 0;

  return (
    <div className="space-y-6">
      {/* Current Plan Card */}
      <Card
        className={cn(
          "border-2",
          sub?.cancelAtPeriodEnd
            ? "border-amber-200 dark:border-amber-800"
            : sub?.status === "ACTIVE"
              ? "border-emerald-200 dark:border-emerald-800"
              : "border-gray-200 dark:border-gray-800",
        )}
      >
        <CardContent className="p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
            <div className="flex items-start gap-4">
              <div
                className={cn(
                  "p-3 rounded-xl",
                  sub?.cancelAtPeriodEnd
                    ? "bg-amber-50 dark:bg-amber-900/20"
                    : sub
                      ? "bg-emerald-50 dark:bg-emerald-900/20"
                      : "bg-gray-100 dark:bg-gray-800",
                )}
              >
                <ZapIcon
                  size={24}
                  className={cn(
                    "h-6 w-6",
                    sub?.cancelAtPeriodEnd
                      ? "text-amber-600 dark:text-amber-400"
                      : sub
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-gray-400",
                  )}
                />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl font-bold">{sub ? sub.plan.name : tbilling("noPlan")}</h2>
                  <Badge variant={STATUS_COLORS[sub?.status ?? ""] ?? "outline"}>
                    {sub?.cancelAtPeriodEnd ? tbilling("canceled") : sub?.status || "NONE"}
                  </Badge>
                </div>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  {sub
                    ? `${formatMoney(sub.plan.price)}/${sub.plan.interval.toLowerCase()} • ${tbilling("renews")} ${formatDate(sub.currentPeriodEnd)} (${daysLeft} ${tbilling("daysRemaining")})`
                    : tbilling("choosePlan")}
                </p>
                {sub?.cancelAtPeriodEnd && (
                  <div className="flex items-center gap-2 mt-2 text-sm text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-4 w-4" />
                    <span>
                      {tbilling("cancelsOn")} {formatDate(sub.currentPeriodEnd)}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0 flex-wrap">
              {/* Owner-only mutations: CLIENT/CLIENT_ENTERPRISE viewers read
                  the subscription state but never cancel/reactivate/manage it. */}
              {!(user?.role === "CLIENT" || user?.role === "CLIENT_ENTERPRISE") &&
                sub?.stripeCustomerId && (
                  <Button variant="outline" onClick={handleOpenPortal} disabled={portalLoading}>
                    {portalLoading ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <CreditCardIcon size={16} className="h-4 w-4 mr-2" />
                    )}
                    {tbilling("manageBilling")}
                  </Button>
                )}
              {user?.role === "CLIENT" ||
              user?.role === "CLIENT_ENTERPRISE" ? null : sub?.cancelAtPeriodEnd ? (
                <Button variant="outline" onClick={handleReactivate}>
                  <RefreshCwIcon size={16} className="h-4 w-4 mr-2" /> {tbilling("reactivate")}
                </Button>
              ) : sub ? (
                <Button
                  variant="outline"
                  onClick={handleCancel}
                  className="text-red-600 border-red-200 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-900/20"
                >
                  <BanIcon size={16} className="h-4 w-4 mr-2" /> {tbilling("cancel")}
                </Button>
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Live quota metering vs plan limits — self-serve for clients too:
          GET /api/usage resolves the workspace plan for CLIENT members, and
          client-tier viewers get the read-only card variant. */}
      <UsageQuotaCard viewerRole={user?.role} />

      {/* Usage & Stats Grid */}
      {sub && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-blue-50 dark:bg-blue-900/20">
                {" "}
                <ShoppingCart className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("orders")}</p>
                <p className="text-lg font-bold">
                  {sub.plan.maxOrders
                    ? `${sub.plan.maxOrders.toLocaleString()}${tbilling("perMonth")}`
                    : tbilling("unlimited")}
                </p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-purple-50 dark:bg-purple-900/20">
                <UsersIcon size={20} className="h-5 w-5 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("teamMembers")}</p>
                <p className="text-lg font-bold">
                  {sub.plan.maxTeamMembers
                    ? `${tbilling("upTo")} ${sub.plan.maxTeamMembers}`
                    : tbilling("unlimited")}
                </p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-900/20">
                <BarChart3 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("support")}</p>
                <p className="text-lg font-bold capitalize">
                  {SUPPORT_LABELS[sub.plan.supportLevel] || sub.plan.supportLevel}
                </p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-900/20">
                <ClockIcon size={20} className="h-5 w-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("billingCycle")}</p>
                <p className="text-lg font-bold capitalize">{sub.plan.interval.toLowerCase()}</p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Recent Invoices */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>{tbilling("recentInvoices")}</CardTitle>
            <CardDescription>{tbilling("lastInvoices")}</CardDescription>
          </div>
          {invoices && invoices.totals.totalInvoices > 0 && (
            <p className="text-sm text-gray-500">
              {tbilling("totalPaid")}: {formatMoney(invoices.totals.totalPaid)}
            </p>
          )}
        </CardHeader>
        <CardContent>
          {invoices && invoices.invoices.length > 0 ? (
            <div className="space-y-2">
              {invoices.invoices.map((inv) => {
                const sourceCode = toSupportedCurrency(inv.currency);
                return (
                  <div
                    key={inv.id}
                    className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800/50"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={cn(
                          "p-2 rounded-lg",
                          inv.status === "PAID"
                            ? "bg-emerald-50 dark:bg-emerald-900/20"
                            : inv.status === "PENDING"
                              ? "bg-amber-50 dark:bg-amber-900/20"
                              : "bg-gray-100 dark:bg-gray-800",
                        )}
                      >
                        <FileTextIcon
                          size={16}
                          className={cn(
                            "h-4 w-4",
                            inv.status === "PAID"
                              ? "text-emerald-600"
                              : inv.status === "PENDING"
                                ? "text-amber-600"
                                : "text-gray-400",
                          )}
                        />
                      </div>
                      <div>
                        <p className="text-sm font-medium">{inv.invoiceNumber}</p>
                        <p className="text-xs text-gray-500">
                          {inv.description || inv.plan?.name} • {formatDate(inv.createdAt)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex flex-col items-end gap-0.5">
                        <span className="text-sm font-medium">
                          {formatMoney(inv.amount, sourceCode)}
                        </span>
                        {currency !== sourceCode && (
                          <span className="text-xs text-gray-400">
                            {tbilling("convertedLabel", {
                              amount: formatCurrency(inv.amount, sourceCode, sourceCode),
                            })}
                          </span>
                        )}
                      </div>
                      <Badge variant={(STATUS_COLORS[inv.status] as any) || "outline"}>
                        {inv.status}
                      </Badge>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-center py-8 text-sm text-gray-400">{tbilling("noInvoices")}</div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Plans Tab ──────────────────────────────────────────────────────────────

function PlansTab() {
  const tbilling = useTranslations("billing");
  const tcommon = useTranslations("common");
  const locale = useLocale();
  const { formatMoney } = useCurrency();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [currentPlanId, setCurrentPlanId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAnnual, setIsAnnual] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [confirmPlan, setConfirmPlan] = useState<Plan | null>(null);
  const [paymentGateway, setPaymentGateway] = useState<"stripe" | "midtrans">("stripe");
  const [paymentChannel, setPaymentChannel] = useState("dana");

  const fetchData = useCallback(async () => {
    try {
      const [plansRes, subRes] = await Promise.all([
        fetch("/api/billing/plans"),
        fetch("/api/billing/subscription"),
      ]);
      if (plansRes.ok) setPlans(await plansRes.json());
      if (subRes.ok) {
        const data = await subRes.json();
        if (data.subscription) setCurrentPlanId(data.subscription.planId);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
  }, [fetchData]);

  const handleSwitchPlan = async (plan: Plan) => {
    setSwitching(plan.id);
    try {
      if (plan.price > 0) {
        const res = await fetch("/api/billing/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            planId: plan.id,
            gateway: paymentGateway,
            channel: paymentGateway === "midtrans" ? paymentChannel : undefined,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          setConfirmPlan(null);
          // Midtrans → spend the Snap token through the embedded popup; the
          // hosted redirect stays as a fallback for popup-less clients.
          if (data.token && data.snapScriptUrl && data.clientKey) {
            await openSnapPopup({
              token: data.token,
              snapScriptUrl: data.snapScriptUrl,
              clientKey: data.clientKey,
              callbacks: {
                onSuccess: () => {
                  toast.success(tbilling("planUpdated"));
                  fetchData();
                },
                onError: () => toast.error(tbilling("checkoutError")),
              },
            });
            return;
          }
          if (data.url) {
            toast.info(tbilling("checkoutRedirect"));
            window.location.href = data.url;
            return;
          }
        }
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || tbilling("checkoutError"));
        return;
      }

      // Free plan → direct switch (no payment required)
      const res = await fetch("/api/billing/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: plan.id }),
      });
      if (res.ok) {
        toast.success(tbilling("planUpdated"));
        setConfirmPlan(null);
        fetchData();
      } else {
        const err = await res.json();
        toast.error(err.error || tbilling("switchFailed"));
      }
    } catch {
      toast.error(tbilling("checkoutError"));
    } finally {
      setSwitching(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Monthly / Yearly Billing Cycle Toggle (Matches Pricing Page) */}
      <div className="flex justify-center pb-2">
        <div className="inline-flex items-center gap-2 p-1.5 rounded-full bg-muted/60 border border-border shadow-xs">
          <button
            type="button"
            onClick={() => setIsAnnual(false)}
            className={cn(
              "px-5 py-2 text-sm font-medium rounded-full transition-colors cursor-pointer",
              !isAnnual
                ? "bg-foreground text-background shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setIsAnnual(true)}
            className={cn(
              "px-5 py-2 text-sm font-medium rounded-full transition-colors inline-flex items-center gap-1.5 cursor-pointer",
              isAnnual
                ? "bg-foreground text-background shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Yearly
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide",
                isAnnual
                  ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                  : "bg-emerald-100 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
              )}
            >
              Save 20%
            </span>
          </button>
        </div>
      </div>

      {/* Plan Comparison Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {plans.map((plan) => {
          const isCurrent = plan.id === currentPlanId;
          const features = getPlanFeatures(plan);
          return (
            <Card
              key={plan.id}
              className={cn(
                "relative flex flex-col border-2 transition-all duration-200",
                isCurrent
                  ? "border-indigo-400 dark:border-indigo-600 shadow-lg shadow-indigo-100/50 dark:shadow-indigo-900/20"
                  : plan.popular
                    ? "border-indigo-200 dark:border-indigo-800"
                    : "border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700",
                !isCurrent && "hover:shadow-md hover:-translate-y-1 cursor-pointer",
              )}
            >
              {plan.popular && !isCurrent && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  <span className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full bg-primary text-primary-foreground text-xs font-semibold shadow-lg">
                    <ZapIcon size={12} className="h-3 w-3" />
                    {tbilling("mostPopular")}
                  </span>
                </div>
              )}
              {isCurrent && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  <span className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-semibold shadow-lg">
                    <CheckIcon size={12} className="h-3 w-3" />
                    {tbilling("currentPlan")}
                  </span>
                </div>
              )}

              <CardContent
                className={cn("p-6 flex flex-col flex-1", (plan.popular || isCurrent) && "pt-8")}
              >
                <div className="mb-4">
                  <h3 className="text-lg font-bold">{plan.name}</h3>
                  {plan.description && (
                    <p className="text-sm text-gray-500 mt-1">{plan.description}</p>
                  )}
                </div>

                <div className="mb-6">
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-bold">
                      {isAnnual
                        ? formatMoney(
                            Math.round(plan.yearlyPrice ? plan.yearlyPrice / 12 : plan.price),
                          )
                        : formatMoney(plan.price)}
                    </span>
                    <span className="text-sm text-gray-500">/month</span>
                  </div>
                  {isAnnual && plan.yearlyPrice ? (
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatMoney(plan.yearlyPrice)}/year (save{" "}
                      {Math.round((1 - plan.yearlyPrice / 12 / plan.price) * 100)}%)
                    </p>
                  ) : plan.yearlyPrice ? (
                    <p className="text-xs text-muted-foreground mt-1">
                      Or {formatMoney(Math.round(plan.yearlyPrice / 12))}/mo billed yearly (save{" "}
                      {Math.round((1 - plan.yearlyPrice / 12 / plan.price) * 100)}%)
                    </p>
                  ) : null}
                </div>

                <Button
                  variant={isCurrent ? "outline" : plan.popular ? "default" : "outline"}
                  className={cn(
                    "w-full mb-6",
                    !isCurrent && plan.popular && "bg-primary hover:bg-primary/90",
                  )}
                  disabled={isCurrent || switching === plan.id}
                  onClick={() => {
                    setPaymentGateway("stripe");
                    setConfirmPlan(plan);
                  }}
                >
                  {isCurrent ? (
                    <>{tbilling("currentPlan")}</>
                  ) : switching === plan.id ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" /> {tbilling("switching")}
                    </>
                  ) : plan.price > 0 ? (
                    <>
                      <ZapIcon size={16} className="h-4 w-4 mr-2" /> {tbilling("switchPlan")}{" "}
                      {plan.name}
                    </>
                  ) : (
                    <>
                      <ZapIcon size={16} className="h-4 w-4 mr-2" /> {tbilling("downgradeToFree")}
                    </>
                  )}
                </Button>

                <div className="space-y-3 flex-1">
                  <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {tbilling("features")}
                  </p>
                  {features.map((feat, i) => (
                    <div key={i} className="flex items-start gap-3">
                      <div className="mt-1">
                        {feat.included !== false ? (
                          <CheckIcon size={16} className="h-4 w-4 text-emerald-500 shrink-0" />
                        ) : (
                          <XIcon
                            size={16}
                            className="h-4 w-4 text-gray-300 dark:text-gray-600 shrink-0"
                          />
                        )}
                      </div>
                      <span
                        className={cn(
                          "text-sm",
                          feat.included !== false
                            ? "text-gray-700 dark:text-gray-300"
                            : "text-gray-400 dark:text-gray-500",
                        )}
                      >
                        {feat.value || feat.label}
                      </span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Confirmation Dialog */}
      <Dialog open={!!confirmPlan} onOpenChange={() => setConfirmPlan(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {tbilling("switchPlanTitle", { planName: confirmPlan?.name || "" })}
            </DialogTitle>
            <DialogDescription>
              {confirmPlan && currentPlanId
                ? tbilling("switchPlanDesc")
                : tbilling("startPlanDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {confirmPlan && (
              <>
                <div className="flex items-center justify-between p-4 rounded-lg bg-gray-50 dark:bg-gray-800">
                  <span className="font-medium">{confirmPlan.name} Plan</span>
                  <span className="font-bold text-lg">
                    {formatMoney(confirmPlan.price)}/{confirmPlan.interval.toLowerCase()}
                  </span>
                </div>

                {/* Payment provider chooser — shown for paid plans. */}
                {confirmPlan.price > 0 && (
                  <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">
                      {tbilling("payWith")}
                    </p>
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2.5 p-2 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50">
                        <input
                          type="radio"
                          name="payment-gateway"
                          checked={paymentGateway === "stripe"}
                          onChange={() => setPaymentGateway("stripe")}
                          className="h-3.5 w-3.5 accent-indigo-600"
                        />
                        <span className="text-sm">{tbilling("gatewayStripe")}</span>
                      </label>
                      <label className="flex items-center gap-2.5 p-2 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50">
                        <input
                          type="radio"
                          name="payment-gateway"
                          checked={paymentGateway === "midtrans"}
                          onChange={() => setPaymentGateway("midtrans")}
                          className="h-3.5 w-3.5 accent-indigo-600"
                        />
                        <span className="text-sm">{tbilling("gatewayMidtrans")}</span>
                      </label>
                    </div>
                    {paymentGateway === "midtrans" && (
                      <div className="mt-2 ml-6 space-y-1">
                        <p className="text-[10px] font-medium text-gray-400 uppercase tracking-wider">
                          {tbilling("midtransChannel")}
                        </p>
                        {PAYMENT_CHANNELS.map((ch) => (
                          <label
                            key={ch}
                            className="flex items-center gap-2.5 p-1.5 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50"
                          >
                            <input
                              type="radio"
                              name="payment-channel"
                              checked={paymentChannel === ch}
                              onChange={() => setPaymentChannel(ch)}
                              className="h-3.5 w-3.5 accent-indigo-600"
                            />
                            <span className="text-sm">{tbilling(channelKey(ch))}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="text-sm text-gray-500 space-y-2">
                  <div className="flex items-center gap-2">
                    <CircleCheckIcon size={16} className="h-4 w-4 text-emerald-500" />
                    <span>
                      {tbilling("billed")} {confirmPlan.interval.toLowerCase()}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CircleCheckIcon size={16} className="h-4 w-4 text-emerald-500" />
                    <span>{tbilling("cancelAnytime")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CircleCheckIcon size={16} className="h-4 w-4 text-emerald-500" />
                    <span>{tbilling("noHiddenFees")}</span>
                  </div>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmPlan(null)}>
              {tcommon("cancel")}
            </Button>
            <Button
              onClick={() => confirmPlan && handleSwitchPlan(confirmPlan)}
              disabled={switching === confirmPlan?.id}
            >
              {switching ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" /> {tbilling("processing")}
                </>
              ) : (
                <>
                  <ZapIcon size={16} className="h-4 w-4 mr-2" /> {tbilling("confirmChange")}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Invoices Tab ────────────────────────────────────────────────────────────

function InvoicesTab() {
  const tbilling = useTranslations("billing");
  const { currency, formatMoney, currentConfig } = useCurrency();
  const [invoicesData, setInvoicesData] = useState<InvoicesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedInvoice, setExpandedInvoice] = useState<string | null>(null);
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [processingInvoiceId, setProcessingInvoiceId] = useState<string | null>(null);
  const [emailingInvoiceId, setEmailingInvoiceId] = useState<string | null>(null);

  const emailInvoice = async (invoiceId: string) => {
    setEmailingInvoiceId(invoiceId);
    try {
      const res = await fetch(`/api/billing/invoices/${invoiceId}/email?currency=${currency}`, {
        method: "POST",
      });
      if (res.ok) {
        toast.success(tbilling("emailInvoiceSent"));
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || tbilling("emailInvoiceFailed"));
      }
    } catch {
      toast.error(tbilling("emailInvoiceFailed"));
    } finally {
      setEmailingInvoiceId(null);
    }
  };

  const fetchInvoices = useCallback(async () => {
    try {
      const res = await fetch("/api/billing/invoices?limit=100");
      if (res.ok) setInvoicesData(await res.json());
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  const handleProcessInvoice = async (invoiceId: string) => {
    try {
      setProcessingInvoiceId(invoiceId);
      const res = await fetch(`/api/billing/invoices/${invoiceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PAID" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to process invoice");
      }
      toast.success(tbilling("invoicePaidSuccess"));
      await fetchInvoices();
    } catch (err: any) {
      toast.error(err.message || "Failed to process invoice");
    } finally {
      setProcessingInvoiceId(null);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchInvoices();
  }, [fetchInvoices]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
      </div>
    );
  }

  const invoices = invoicesData?.invoices || [];

  return (
    <div className="space-y-6">
      {/* Header with Template Customizer */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold">Invoices & Tax Slips</h2>
          <p className="text-xs text-gray-500">
            Automated PDF invoices with real Code 128 barcodes, digital QR audit, and instant
            payment links.
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => setCustomizerOpen(true)}
          className="gap-2 self-start sm:self-auto bg-primary hover:bg-primary/90 text-primary-foreground shadow-2xs font-semibold cursor-pointer"
        >
          <Sliders className="h-4 w-4" />
          Customize Invoice Template
        </Button>
      </div>

      <InvoiceCustomizerDialog
        open={customizerOpen}
        onOpenChange={setCustomizerOpen}
        sampleOrderId={invoices[0]?.id}
      />

      {/* Summary */}
      {invoicesData && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <FileTextIcon size={20} className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("totalInvoices")}</p>
                <p className="text-xl font-bold">{invoicesData.totals.totalInvoices}</p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <CreditCardIcon size={20} className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("invoiceTotal")}</p>
                <p className="text-xl font-bold">{formatMoney(invoicesData.totals.totalPaid)}</p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <ClockIcon size={20} className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs text-gray-500">{tbilling("pending")}</p>
                <p className="text-xl font-bold">
                  {invoices.filter((i) => i.status === "PENDING").length}
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Display Currency explainer */}
      <div className="rounded-lg border border-border/70 bg-card p-4 flex flex-col gap-2">
        <div className="flex items-center gap-2 text-sm">
          <Wallet className="h-4 w-4 text-primary" />
          <span className="font-semibold text-foreground">{tbilling("displayCurrency")}</span>
          <Badge variant="outline" className="ml-auto font-mono text-xs shrink-0">
            {currentConfig.symbol} {currentConfig.code}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">{tbilling("displayCurrencyDesc")}</p>
        <p className="text-xs text-muted-foreground">
          {tbilling("currencyNote", { base: currentConfig.code })}
        </p>
      </div>

      {/* Invoices Table */}
      <Card>
        <CardHeader>
          <CardTitle>{tbilling("invoiceHistory")}</CardTitle>
          <CardDescription>{tbilling("allInvoices")}</CardDescription>
        </CardHeader>
        <CardContent>
          {invoices.length === 0 ? (
            <div className="text-center py-12">
              <FileTextIcon size={48} className="h-12 w-12 mx-auto text-gray-300 mb-4" />
              <p className="text-gray-500">{tbilling("noInvoices")}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 dark:border-gray-700">
                    <th className="text-left py-3 px-2 font-medium text-gray-500">
                      {tbilling("invoiceCol")}
                    </th>
                    <th className="text-left py-3 px-2 font-medium text-gray-500">
                      {tbilling("periodCol")}
                    </th>
                    <th className="text-left py-3 px-2 font-medium text-gray-500">
                      {tbilling("amountCol")}
                    </th>
                    <th className="text-left py-3 px-2 font-medium text-gray-500">
                      {tbilling("statusCol")}
                    </th>
                    <th className="text-left py-3 px-2 font-medium text-gray-500">
                      {tbilling("paymentCol")}
                    </th>
                    <th className="text-right py-3 px-2 font-medium text-gray-500">
                      {tbilling("dateCol")}
                    </th>
                    <th className="text-right py-3 px-2 font-medium text-gray-500">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => {
                    const isExpanded = expandedInvoice === inv.id;
                    const detailsId = `invoice-details-${inv.id}`;
                    const toggleInvoice = () => setExpandedInvoice(isExpanded ? null : inv.id);
                    // Multi-currency display: primary = selected display-currency conversion,
                    // secondary ("~ ...") keeps the raw source-currency amount visible.
                    const sourceCode = toSupportedCurrency(inv.currency);
                    const convertedAmount = formatMoney(inv.amount, sourceCode);
                    const sourceAmount = formatCurrency(inv.amount, sourceCode, sourceCode);
                    return (
                      <Fragment key={inv.id}>
                        <tr
                          className="border-b border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer transition-colors"
                          onClick={toggleInvoice}
                          aria-expanded={isExpanded}
                          aria-controls={detailsId}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleInvoice();
                            }
                          }}
                        >
                          <td className="py-3 px-2">
                            <div>
                              <span className="font-medium">{inv.invoiceNumber}</span>
                              {inv.description && (
                                <p className="text-xs text-gray-500">{inv.description}</p>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-2 text-gray-600 dark:text-gray-400">
                            {inv.periodStart && inv.periodEnd
                              ? `${formatDate(inv.periodStart)} - ${formatDate(inv.periodEnd)}`
                              : "—"}
                          </td>
                          <td className="py-3 px-2 font-medium">
                            <div className="flex flex-col items-end gap-0.5">
                              <span>{convertedAmount}</span>
                              {currency !== sourceCode && (
                                <span className="text-xs text-gray-400">
                                  {tbilling("convertedLabel", { amount: sourceAmount })}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-2">
                            <Badge variant={(STATUS_COLORS[inv.status] as any) || "outline"}>
                              {inv.status}
                            </Badge>
                          </td>
                          <td className="py-3 px-2 text-gray-500 text-xs">
                            {inv.paymentMethod ? inv.paymentMethod.replace("_", " ") : "—"}
                          </td>
                          <td className="py-3 px-2 text-right text-gray-500 text-xs">
                            <span className="inline-flex items-center justify-end gap-1.5">
                              {formatDate(inv.createdAt)}
                              <ChevronDown
                                size={14}
                                className={cn(
                                  "h-3.5 w-3.5 text-gray-400 transition-transform duration-200",
                                  isExpanded && "rotate-180",
                                )}
                              />
                            </span>
                          </td>
                          <td className="py-3 px-2 text-right">
                            {inv.status === "PENDING" ? (
                              <Button
                                size="sm"
                                disabled={processingInvoiceId === inv.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleProcessInvoice(inv.id);
                                }}
                                className="h-7 px-2.5 text-xs gap-1 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold cursor-pointer shadow-2xs"
                              >
                                {processingInvoiceId === inv.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3" />
                                )}
                                <span>Process</span>
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground font-mono">—</span>
                            )}
                          </td>
                        </tr>
                        <tr className="bg-gray-50 dark:bg-gray-800/30">
                          <td colSpan={7} className="p-0">
                            {/* Content-only disclosure: the summary row above is
                                the trigger (it carries aria-expanded/controls +
                                keyboard handling), this region provides the
                                animated open/close height tween. */}
                            <AnimatedDisclosure
                              open={isExpanded}
                              onToggle={toggleInvoice}
                              contentId={detailsId}
                            >
                              <div className="flex items-center gap-4 text-sm p-4">
                                <span className="text-gray-500">
                                  Status: <strong>{inv.status}</strong>
                                </span>
                                {inv.paidAt && (
                                  <span className="text-gray-500">
                                    Paid: <strong>{formatDate(inv.paidAt)}</strong>
                                  </span>
                                )}
                                {inv.paymentMethod && (
                                  <span className="text-gray-500">
                                    Method:{" "}
                                    <strong className="capitalize">
                                      {inv.paymentMethod.replace("_", " ")}
                                    </strong>
                                  </span>
                                )}
                                {inv.plan?.name && (
                                  <span className="text-gray-500">
                                    Plan: <strong>{inv.plan.name}</strong>
                                  </span>
                                )}
                                {inv.status === "PENDING" && (
                                  <Button
                                    size="sm"
                                    disabled={processingInvoiceId === inv.id}
                                    onClick={() => handleProcessInvoice(inv.id)}
                                    className="gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs h-8 ml-auto cursor-pointer shadow-2xs"
                                  >
                                    {processingInvoiceId === inv.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                    )}
                                    <span>Process Invoice Payment</span>
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className={cn("text-xs", inv.status !== "PENDING" && "ml-auto")}
                                  onClick={() =>
                                    window.open(
                                      `/api/billing/invoices/${inv.id}/download?currency=${currency}&format=pdf`,
                                      "_blank",
                                    )
                                  }
                                >
                                  <DownloadIcon size={16} className="h-4 w-4 mr-1" />{" "}
                                  {tbilling("pdf")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-xs"
                                  onClick={() => emailInvoice(inv.id)}
                                  disabled={emailingInvoiceId === inv.id}
                                >
                                  {emailingInvoiceId === inv.id ? (
                                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                                  ) : (
                                    <Mail className="h-4 w-4 mr-1" />
                                  )}{" "}
                                  {tbilling("emailInvoice")}
                                </Button>
                              </div>
                            </AnimatedDisclosure>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Payment Tab ─────────────────────────────────────────────────────────────

function PaymentTab() {
  const tbilling = useTranslations("billing");
  const locale = useLocale();
  const [sub, setSub] = useState<SubscriptionData["subscription"]>(null);
  const [loading, setLoading] = useState(true);
  const [portalLoading, setPortalLoading] = useState(false);

  useEffect(() => {
    fetch("/api/billing/subscription")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setSub(data?.subscription ?? null))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleOpenPortal = async () => {
    setPortalLoading(true);
    try {
      const res = await fetch("/api/billing/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.url) window.location.href = data.url;
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || tbilling("portalError"));
      }
    } catch {
      toast.error(tbilling("portalError"));
    } finally {
      setPortalLoading(false);
    }
  };

  const hasPortal = Boolean(sub?.stripeCustomerId);

  return (
    <div className="space-y-6">
      {/* Payment Methods via Stripe Customer Portal */}
      <Card>
        <CardHeader>
          <CardTitle>{tbilling("paymentMethods")}</CardTitle>
          <CardDescription>{tbilling("paymentMethodsDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-700 p-8 text-center">
            <CreditCardIcon size={48} className="h-12 w-12 mx-auto text-gray-300 mb-4" />
            <h3 className="text-lg font-medium text-gray-600 dark:text-gray-400 mb-1">
              {hasPortal ? tbilling("noPaymentMethods") : tbilling("paymentAfterSubscribe")}
            </h3>
            <p className="text-sm text-gray-400 mb-4">{tbilling("portalDesc")}</p>
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-gray-400 mx-auto" />
            ) : hasPortal ? (
              <Button onClick={handleOpenPortal} disabled={portalLoading}>
                {portalLoading ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <CreditCardIcon size={16} className="h-4 w-4 mr-2" />
                )}
                {tbilling("manageBilling")}
              </Button>
            ) : (
              <p className="text-xs text-gray-400">{tbilling("paymentAfterSubscribe")}</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Billing Info via Stripe Customer Portal */}
      <Card>
        <CardHeader>
          <CardTitle>{tbilling("billingInfo")}</CardTitle>
          <CardDescription>{tbilling("billingInfoDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-700 p-8 text-center">
            <CircleHelpIcon size={48} className="h-12 w-12 mx-auto text-gray-300 mb-4" />
            <p className="text-sm text-gray-400 mb-4">{tbilling("portalDesc")}</p>
            {!loading && hasPortal && (
              <Button variant="outline" onClick={handleOpenPortal} disabled={portalLoading}>
                {portalLoading ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <CircleHelpIcon size={16} className="h-4 w-4 mr-2" />
                )}
                {tbilling("manageBilling")}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Local payment methods (Midtrans) */}
      <Card>
        <CardHeader>
          <CardTitle>{tbilling("localPaymentsTitle")}</CardTitle>
          <CardDescription>{tbilling("localPaymentsDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {PAYMENT_CHANNELS.map((ch) => {
              const renderIcon = () => {
                switch (ch) {
                  case "dana":
                    return <DanaBrandIcon size={18} />;
                  case "qris":
                    return <QrisBrandIcon size={18} className="text-primary" />;
                  case "gopay":
                    return <Wallet className="h-4 w-4 text-primary" />;
                  case "bank_transfer":
                    return <Building2 className="h-4 w-4 text-primary" />;
                  case "credit_card":
                    return <CreditCardIcon size={16} className="text-primary" />;
                  default:
                    return <Wallet className="h-4 w-4 text-primary" />;
                }
              };

              return (
                <div
                  key={ch}
                  className="flex items-center gap-3 rounded-lg border border-border/70 bg-card hover:border-primary/40 hover:bg-accent/30 transition-all p-3 text-sm group"
                >
                  <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20 group-hover:bg-primary/15 transition-colors shrink-0">
                    {renderIcon()}
                  </div>
                  <div>
                    <div className="font-semibold text-xs text-foreground">
                      {tbilling(channelKey(ch))}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {ch === "qris"
                        ? "Instant QRIS ASPI"
                        : ch === "bank_transfer"
                          ? "Virtual Account BI-FAST"
                          : ch === "dana" || ch === "gopay"
                            ? "E-Wallet Direct Debit"
                            : "Visa / Mastercard 3DS"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground mt-3">{tbilling("localPaymentsNote")}</p>
        </CardContent>
      </Card>
    </div>
  );
}
