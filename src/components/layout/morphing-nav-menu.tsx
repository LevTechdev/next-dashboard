"use client";

import Link from "next/link";
import { motion, useReducedMotion, type Transition } from "framer-motion";
import { cn } from "@/lib/utils";

export interface MorphingNavItem {
  label: string;
  href: string;
  active?: boolean;
}

/**
 * Animated navbar links with a morphing hover state.
 *
 * Inspired by the Morphin "animated navbar menu with morphing hover state":
 * the label lifts, rotates and shrinks away while two stacked colour panels
 * sweep up from below and the replacement label springs in.
 *
 * Colours are driven by appearance tokens rather than hardcoded orange/black,
 * so Settings → Appearance (which overrides --ai-accent) restyles the whole
 * effect: --ai-accent for the leading panel, --foreground for the trailing one.
 */
const SPRING: Transition = {
  type: "spring",
  stiffness: 320,
  damping: 32,
  mass: 1.3,
};

const EASE_CUBIC: Transition = {
  duration: 0.5,
  ease: [0.32, 0.72, 0, 1],
};

export function MorphingNavMenu({
  items,
  className,
}: {
  items: MorphingNavItem[];
  className?: string;
}) {
  return (
    <ul className={cn("flex items-center gap-1", className)}>
      {items.map((item) => (
        <NavItem key={item.href} item={item} />
      ))}
    </ul>
  );
}

function NavItem({ item }: { item: MorphingNavItem }) {
  const reduced = useReducedMotion();

  return (
    <motion.li
      initial="initial"
      whileHover="hover"
      className="text-[13px] font-medium tracking-[-0.01em] whitespace-nowrap"
    >
      <Link
        href={item.href}
        aria-current={item.active ? "page" : undefined}
        className={cn(
          "relative block overflow-hidden rounded-lg px-3 py-2",
          item.active ? "text-primary" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {/* Reserves the box and keeps the static colour for the active page. */}
        <span className="relative block select-none text-transparent">{item.label}</span>
        {item.active && (
          <motion.span
            aria-hidden
            layoutId="morphing-nav-active"
            className="absolute inset-x-2 bottom-0.5 h-0.5 rounded-full bg-primary"
          />
        )}

        {/* Resting label — lifts away on hover. */}
        <motion.span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center"
          initial={{ y: 0, scale: 1, rotate: 0 }}
          variants={{ hover: { y: -100, scale: 0.5, rotate: -30 } }}
          transition={reduced ? { duration: 0 } : SPRING}
        >
          {item.label}
        </motion.span>

        {/* Accent panel sweeping in from below. */}
        <motion.span
          aria-hidden
          className="absolute inset-0 z-[1] h-full w-full scale-x-150 overflow-hidden bg-[hsl(var(--ai-accent))]"
          initial={{ y: 100, rotate: -40 }}
          variants={{ hover: { y: 0, rotate: 0 } }}
          transition={reduced ? { duration: 0 } : EASE_CUBIC}
        >
          {/* Second, darker panel trailing the first for depth. */}
          <motion.span
            className="absolute inset-0 h-full w-full bg-foreground"
            initial={{ y: 150, rotate: -60 }}
            variants={{ hover: { y: 0, rotate: 0 } }}
            transition={reduced ? { duration: 0 } : EASE_CUBIC}
          />
        </motion.span>

        {/* Hover label springs in above the panels. */}
        <motion.span
          aria-hidden
          className="absolute inset-0 z-[2] flex items-center justify-center text-background"
          initial={{ y: 180, rotate: -60, scale: 0.5 }}
          variants={{ hover: { y: 0, rotate: 0, scale: 1 } }}
          transition={reduced ? { duration: 0 } : SPRING}
        >
          {item.label}
        </motion.span>
      </Link>
    </motion.li>
  );
}
