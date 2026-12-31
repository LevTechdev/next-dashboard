"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HookSidebar } from "@/components/ui/hook-sidebar";
import { ActivityDotMatrix } from "@/components/charts/activity-dot-matrix";

/**
 * Dashboard strip pairing the Rare UI hook sidebar (a compact workspace
 * quick-nav whose dashed rail follows the current route) with the animated
 * dot-matrix revenue chart.
 */
export function WorkspacePulse({
  revenueData,
}: {
  revenueData: { month: string; revenue: number }[];
}) {
  const params = useParams();
  const locale = (params?.locale as string) || "en";
  const tnav = useTranslations("nav");
  const tdash = useTranslations("dashboard");

  const items = [
    { label: tnav("dashboard"), href: `/${locale}/dashboard` },
    { label: tnav("analytics"), href: `/${locale}/analytics` },
    { label: tnav("orders"), href: `/${locale}/orders` },
    { label: tnav("customers"), href: `/${locale}/customers` },
    { label: tnav("billing"), href: `/${locale}/billing` },
  ];

  // Oldest → newest, last 12 periods, so the matrix reads left to right.
  const series = (revenueData ?? [])
    .slice(-12)
    .map((point) => ({ label: point.month, value: point.revenue }));

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-1">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{tnav("management")}</CardTitle>
          <CardDescription>{tdash("quickActions")}</CardDescription>
        </CardHeader>
        <CardContent>
          <HookSidebar items={items} color="hsl(var(--primary))" aria-label={tnav("management")} />
          <p className="mt-4 text-[10px] text-muted-foreground/60">
            Sidebar by{" "}
            <Link
              href="https://rareui.com/components/hooksidebar"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-foreground"
            >
              Rare UI
            </Link>
          </p>
        </CardContent>
      </Card>

      <ActivityDotMatrix
        className="lg:col-span-2"
        data={series}
        heading={tdash("revenueChart")}
        subtitle={tdash("insights")}
      />
    </div>
  );
}
