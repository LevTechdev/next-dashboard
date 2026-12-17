"use client";

import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

export interface DotMatrixPoint {
  label: string;
  value: number;
}

const ROWS = 12;
const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/**
 * Dot-matrix activity chart: one column per period, one dot per unit of
 * activity, filled bottom-up. Columns stagger in on first view and lift on
 * hover; the hovered column shows its exact value.
 *
 * Based on the Morphin animated dot-matrix sales chart, rebuilt with the
 * project's tokens, types and reduced-motion handling.
 */
export function ActivityDotMatrix({
  data,
  heading,
  subtitle,
  valueSuffix,
  className,
}: {
  data: DotMatrixPoint[];
  heading?: string;
  subtitle?: string;
  valueSuffix?: string;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...data.map((point) => point.value), 1);

  return (
    <div className={cn("rounded-2xl border border-border bg-card p-5", className)}>
      {(heading || subtitle) && (
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {heading && <p className="text-sm font-semibold text-foreground">{heading}</p>}
            {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
          </div>
          <div className="text-right shrink-0">
            <p className="text-lg font-bold tabular-nums text-foreground">
              {compact.format(
                hover === null ? data.reduce((sum, p) => sum + p.value, 0) : data[hover].value,
              )}
              {valueSuffix ? (
                <span className="text-xs font-medium text-muted-foreground"> {valueSuffix}</span>
              ) : null}
            </p>
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
              {hover === null ? "total" : data[hover].label}
            </p>
          </div>
        </div>
      )}

      <div className="flex items-end gap-1.5 sm:gap-2">
        {data.map((point, column) => {
          const filled = Math.max(point.value > 0 ? 1 : 0, Math.round((point.value / max) * ROWS));
          const isHovered = hover === column;

          return (
            <button
              key={point.label}
              type="button"
              onMouseEnter={() => setHover(column)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(column)}
              onBlur={() => setHover(null)}
              aria-label={`${point.label}: ${point.value}${valueSuffix ? ` ${valueSuffix}` : ""}`}
              className="group flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-md py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex w-full flex-col-reverse gap-1">
                {Array.from({ length: ROWS }).map((_, row) => {
                  const on = row < filled;
                  return (
                    <motion.span
                      key={row}
                      aria-hidden
                      initial={reduced ? false : { opacity: 0, scale: 0.4 }}
                      whileInView={{ opacity: on ? 1 : 0.16, scale: 1 }}
                      viewport={{ once: true, margin: "-20px" }}
                      transition={
                        reduced
                          ? { duration: 0 }
                          : {
                              delay: column * 0.035 + row * 0.01,
                              type: "spring",
                              stiffness: 380,
                              damping: 26,
                            }
                      }
                      className={cn(
                        "h-1.5 w-full rounded-full transition-colors duration-200 sm:h-2",
                        on ? "bg-primary" : "bg-muted-foreground/20",
                        isHovered && on && "bg-[hsl(var(--ai-accent))]",
                      )}
                    />
                  );
                })}
              </div>
              <span
                className={cn(
                  "truncate text-[9px] uppercase tracking-wider transition-colors sm:text-[10px]",
                  isHovered ? "text-foreground" : "text-muted-foreground/70",
                )}
              >
                {point.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
