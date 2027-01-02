/**
 * Admin panel — leaf-sync orphan health.
 *
 * The scheduler card in Settings surfaces the leaf-sync orphan report, but
 * reconciliation depended on someone opening that page. This card makes the
 * open tally a first-class admin ops signal: the projected per-table report
 * (raw report minus the acknowledged-orphan ledger that
 * `node scripts/ack-leaf-orphans.mjs` maintains), an `unacknowledged` verdict,
 * and a run-now trigger so an operator who just retired refs can see the
 * projection land without waiting for the 30-minute scheduler gate.
 *
 * Acknowledge-only by design: the refs name SecurityEvent/Session rows whose
 * FKs are part of the audit-hash canonical payload — they are never rewritten,
 * only retired from the report. "Acknowledge all" retires exactly the sampled
 * refs listed below (the only rows the report names) through the same shared
 * ledger the CLI writes; counts without samples have no name to retire and
 * stay visible until a sync re-derives them.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  GitBranchIcon,
  RefreshCwIcon,
  CircleCheckIcon,
  CircleAlertIcon,
  MailIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

interface OrphanEntry {
  count: number;
  samples?: string[];
}

interface DigestHistoryEntry {
  at: string;
  day: string;
  kind: "scheduled" | "forced" | "resend";
  recipients: number;
  namedRows: number;
  channels: { email: number; webhook: boolean };
}

interface LeafOrphans {
  state: "ok" | "warn" | "bad";
  total: number;
  unacknowledgedSamples: number;
  tables: Record<string, OrphanEntry>;
  checkedAt: string;
  digestHistory?: DigestHistoryEntry[];
  digestHistoryPage?: { page: number; limit: number; total: number; hasMore: boolean };
}

/** One table's line: "Table: N rows cannot sync" + up to its 6 samples. */
function TableOrphans({ table, entry }: { table: string; entry: OrphanEntry }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-semibold">
        {table}: {entry.count}
      </p>
      {(entry.samples ?? []).map((s) => (
        <p key={s} className="truncate font-mono text-[10px] text-muted-foreground">
          {s}
        </p>
      ))}
    </div>
  );
}

export function LeafOrphansCard() {
  const t = useTranslations("admin");
  const [report, setReport] = useState<LeafOrphans | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [resending, setResending] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [confirmingAck, setConfirmingAck] = useState(false);
  const [acking, setAcking] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);

  const fetchReport = useCallback(async () => {
    try {
      setError(null);
      const url =
        historyPage === 1
          ? "/api/admin/leaf-orphans"
          : `/api/admin/leaf-orphans?historyPage=${historyPage}`;
      const res = await fetch(url);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("leafOrphansLoadFailedStatus", { status: res.status }));
      }
      setReport((await res.json()) as LeafOrphans);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("leafOrphansLoadFailed"));
    }
  }, [t, historyPage]);

  const ackAll = useCallback(async () => {
    setAcking(true);
    try {
      // Ack exactly what the report NAMES — the sampled fingerprints. Counts
      // without samples are not rows anyone can identify, so they stay.
      const refs = Object.values(report?.tables ?? {}).flatMap((e) => e.samples ?? []);
      const res = await fetch("/api/admin/leaf-orphans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ack", refs }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        acknowledged?: number;
        error?: string;
      };
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || t("leafOrphansAckFailed"));
      }
      toast.success(t("leafOrphansAckDone", { count: data.acknowledged ?? 0 }));
      setConfirmingAck(false);
      await fetchReport();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("leafOrphansAckFailed"));
    } finally {
      setAcking(false);
    }
  }, [report, t, fetchReport]);

  /**
   * Pipeline smoke test: queues ONE digest email to this admin through the
   * durable outbox without touching the daily dedupe marker. Fires for the
   * quieter warn verdict too — the report's counts are real content to
   * eyeball, and a pipeline that only proves itself during an incident is a
   * pipeline nobody trusts.
   */
  const sendTest = useCallback(async () => {
    setSendingTest(true);
    try {
      const res = await fetch("/api/admin/leaf-orphans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-digest" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        emailQueued?: number;
        code?: string;
        reason?: string;
        mailMisconfigured?: boolean;
      };
      if (data.mailMisconfigured) {
        toast.warning(t("leafOrphansTestMisconfigured"));
        return;
      }
      if (!res.ok || data.ok !== true) {
        throw new Error(
          data.code === "clean"
            ? t("leafOrphansTestClean")
            : (data.reason ?? t("leafOrphansTestFailed")),
        );
      }
      toast.success(t("leafOrphansTestQueued", { count: data.emailQueued ?? 1 }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("leafOrphansTestFailed"));
    } finally {
      setSendingTest(false);
    }
  }, [t]);

  const resendDigest = useCallback(async () => {
    setResending(true);
    try {
      const res = await fetch("/api/admin/leaf-orphans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend-digest" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        emailQueued?: number;
        code?: string;
        reason?: string;
      };
      if (!res.ok || data.ok !== true) {
        throw new Error(
          data.code === "clean"
            ? t("leafOrphansTestClean")
            : (data.reason ?? t("leafOrphansResendFailed")),
        );
      }
      toast.success(t("leafOrphansResendQueued", { count: data.emailQueued ?? 1 }));
      await fetchReport();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("leafOrphansResendFailed"));
    } finally {
      setResending(false);
    }
  }, [t, fetchReport]);

  /**
   * Warn-state retirement: every remaining count names no row, so acking the
   * report's current fingerprints (idempotent) plus its table-scoped
   * straggler refs retires the whole remainder. The projection itself stays
   * the arbiter — this can never retire a row the report still names, and a
   * future sync re-derives everything from the raw report.
   */
  const retireStragglers = useCallback(async () => {
    setRetiring(true);
    try {
      const res = await fetch("/api/admin/leaf-orphans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ack-stragglers" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        acknowledged?: number;
        error?: string;
      };
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || t("leafOrphansStragglerFailed"));
      }
      toast.success(t("leafOrphansStragglerDone", { count: data.acknowledged ?? 0 }));
      await fetchReport();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("leafOrphansStragglerFailed"));
    } finally {
      setRetiring(false);
    }
  }, [t, fetchReport]);

  const runNow = useCallback(async () => {
    setRunning(true);
    try {
      const res = await fetch("/api/admin/leaf-orphans", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        output?: string;
        error?: string;
      };
      if (!res.ok || data.ok === false) {
        throw new Error(data.output || data.error || t("leafOrphansRunFailed"));
      }
      toast.success(t("leafOrphansRunDone"));
      await fetchReport();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("leafOrphansRunFailed"));
    } finally {
      setRunning(false);
    }
  }, [t, fetchReport]);

  useEffect(() => {
    fetchReport(); // eslint-disable-line react-hooks/set-state-in-effect -- async; setstates land after the await
    const timer = setInterval(fetchReport, 120_000);
    return () => clearInterval(timer);
  }, [fetchReport]);

  const tables = Object.entries(report?.tables ?? {});

  return (
    <Card data-testid="leaf-orphans-card" data-state={report?.state ?? "ok"}>
      <CardHeader className="pb-4 border-b border-zinc-100 dark:border-zinc-800">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-lg flex items-center gap-2">
              <GitBranchIcon size={18} className="text-zinc-500" />
              {t("leafOrphansTitle")}
              {report && (
                <Badge
                  data-testid="leaf-orphans-badge"
                  className={cn(
                    "border-transparent",
                    report.state === "ok" &&
                      "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
                    report.state === "warn" &&
                      "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
                    report.state === "bad" &&
                      "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
                  )}
                >
                  {t(`leafOrphansState_${report.state}`)}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>{t("leafOrphansDesc")}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {report &&
              report.unacknowledgedSamples > 0 &&
              (confirmingAck ? (
                <>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={ackAll}
                    disabled={acking}
                    data-testid="leaf-orphans-ack-confirm"
                  >
                    {t("leafOrphansAckConfirm")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setConfirmingAck(false)}
                    disabled={acking}
                    data-testid="leaf-orphans-ack-cancel"
                  >
                    {t("leafOrphansAckCancel")}
                  </Button>
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmingAck(true)}
                  data-testid="leaf-orphans-ack"
                >
                  <CircleCheckIcon size={14} />
                  {t("leafOrphansAckAll")}
                </Button>
              ))}
            {report && report.state !== "ok" && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={sendTest}
                  disabled={sendingTest}
                  data-testid="leaf-orphans-test-digest"
                >
                  <MailIcon size={14} className={cn(sendingTest && "animate-pulse")} />
                  {t("leafOrphansTestDigest")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={resendDigest}
                  disabled={resending}
                  data-testid="leaf-orphans-resend-digest"
                >
                  <MailIcon size={14} className={cn(resending && "animate-pulse")} />
                  {t("leafOrphansResendDigest")}
                </Button>
              </>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={runNow}
              disabled={running}
              data-testid="leaf-orphans-run"
            >
              <RefreshCwIcon size={14} className={cn(running && "animate-spin")} />
              {t("leafOrphansRunNow")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchReport}
              aria-label={t("leafOrphansRefresh")}
            >
              <RefreshCwIcon size={14} className={cn(!report && "animate-spin")} />
              {t("leafOrphansRefresh")}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-4">
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {!error && !report && (
          <p className="text-sm text-muted-foreground">{t("leafOrphansLoading")}</p>
        )}
        {!error && report && tables.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CircleCheckIcon size={14} className="text-emerald-500" />
            {t("leafOrphansClean")}
          </p>
        )}
        {!error && report && tables.length > 0 && (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm">
              {report.state === "bad" ? (
                <CircleAlertIcon size={14} className="text-red-500" />
              ) : (
                <CircleCheckIcon size={14} className="text-amber-500" />
              )}
              <span data-testid="leaf-orphans-total">
                {t("leafOrphansTotal", { count: report.total, tables: tables.length })}
              </span>
              {report.unacknowledgedSamples === 0 && (
                <span className="text-xs text-muted-foreground">{t("leafOrphansAllAcked")}</span>
              )}
            </p>
            <div className="space-y-2">
              {tables.map(([table, entry]) => (
                <TableOrphans key={table} table={table} entry={entry} />
              ))}
            </div>
            {report.state === "warn" && report.unacknowledgedSamples === 0 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={retireStragglers}
                  disabled={retiring}
                  data-testid="leaf-orphans-straggler"
                >
                  <CircleCheckIcon size={14} className={cn(retiring && "animate-pulse")} />
                  {t("leafOrphansStragglerRetire")}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t("leafOrphansStragglerHint")}
                </span>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">{t("leafOrphansHowTo")}</p>
          </div>
        )}
        {!error && report && (
          <div
            className="mt-4 space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800"
            data-testid="leaf-orphans-digest-history"
          >
            <p className="text-xs font-semibold">{t("leafOrphansDigestHistory")}</p>
            {(report.digestHistory ?? []).length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                {t("leafOrphansDigestHistoryEmpty")}
              </p>
            ) : (
              <ul className="space-y-1">
                {(report.digestHistory ?? []).slice(0, 5).map((entry, index) => (
                  <li
                    key={`${entry.at}-${index}`}
                    className="text-[11px] text-muted-foreground"
                    data-testid="leaf-orphans-digest-history-entry"
                  >
                    {t("leafOrphansDigestHistoryEntry", {
                      when: new Date(entry.at).toLocaleString(),
                      recipients: entry.recipients,
                      rows: entry.namedRows,
                    })}
                    {entry.channels?.webhook ? ` · ${t("leafOrphansDigestWebhookSent")}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {report.digestHistoryPage &&
              (report.digestHistoryPage.page > 1 || report.digestHistoryPage.hasMore) && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={report.digestHistoryPage.page <= 1}
                    onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}
                    data-testid="leaf-orphans-digest-history-prev"
                  >
                    {t("leafOrphansDigestHistoryPrev")}
                  </Button>
                  <span className="text-[11px] text-muted-foreground">
                    {t("leafOrphansDigestHistoryPage", {
                      page: report.digestHistoryPage.page,
                      total: Math.max(
                        1,
                        Math.ceil(report.digestHistoryPage.total / report.digestHistoryPage.limit),
                      ),
                    })}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!report.digestHistoryPage.hasMore}
                    onClick={() => setHistoryPage((page) => page + 1)}
                    data-testid="leaf-orphans-digest-history-next"
                  >
                    {t("leafOrphansDigestHistoryNext")}
                  </Button>
                </div>
              )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
