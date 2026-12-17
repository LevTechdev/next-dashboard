#!/usr/bin/env node
/**
 * Reverts everything `scripts/seed-demo-showcase.mjs` created.
 *
 * Unlike `prisma/seed.ts`, this never truncates a table: every delete is
 * anchored to the `showcase-demo` tenant (or to the rows owned by its single
 * demo user), so pre-existing data in any other workspace is untouched.
 *
 * Usage:
 *   DATABASE_URL=postgres://… node scripts/cleanup-demo-showcase.mjs
 *
 * Flags:
 *   --dry-run   report what would be deleted; runs every delete inside a
 *               transaction that is rolled back, so nothing is persisted
 *   --yes       skip the confirmation prompt (for CI / non-interactive shells)
 */
import { createInterface } from "node:readline/promises";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const TENANT_SLUG = "showcase-demo";
const OWNER_EMAIL = "showcase.owner@showcase.example";
const PLAN_NAME = "Showcase Growth";
const CHANNEL_SLUGS = ["showcase-online-store", "showcase-instagram", "showcase-marketplace"];

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const assumedYes = args.has("--yes");

class Rollback extends Error {}

async function totals() {
  return {
    users: await prisma.user.count(),
    tenants: await prisma.tenant.count(),
    orders: await prisma.order.count(),
    orderItems: await prisma.orderItem.count(),
    customers: await prisma.customer.count(),
    products: await prisma.product.count(),
    invoices: await prisma.invoice.count(),
  };
}

async function main() {
  const tenant = await prisma.tenant.findUnique({ where: { slug: TENANT_SLUG } });
  if (!tenant) {
    console.log(`no tenant with slug "${TENANT_SLUG}" — nothing to remove`);
    return;
  }

  const owner = await prisma.user.findFirst({
    where: { email: OWNER_EMAIL, tenantId: tenant.id },
    select: { id: true },
  });
  const subscriptionIds = owner
    ? (
        await prisma.subscription.findMany({ where: { userId: owner.id }, select: { id: true } })
      ).map((row) => row.id)
    : [];
  const planRecord = await prisma.plan.findUnique({
    where: { name: PLAN_NAME },
    select: { id: true },
  });

  // A plan / sales channel is shared catalogue, so only remove it when the
  // showcase workspace is its last user. Anything else stays put.
  const planInvoices = planRecord
    ? await prisma.invoice.count({
        where: owner
          ? { planId: planRecord.id, NOT: { userId: owner.id } }
          : { planId: planRecord.id },
      })
    : 0;
  const planSubscriptions = planRecord
    ? await prisma.subscription.count({
        where: owner
          ? { planId: planRecord.id, NOT: { userId: owner.id } }
          : { planId: planRecord.id },
      })
    : 0;
  const planIsExclusive = Boolean(planRecord) && planInvoices === 0 && planSubscriptions === 0;

  const channels = await prisma.salesChannel.findMany({
    where: { slug: { in: CHANNEL_SLUGS } },
    select: { id: true },
  });
  const foreignChannelOrders = channels.length
    ? await prisma.order.count({
        where: { tenantId: { not: tenant.id }, channelId: { in: channels.map((row) => row.id) } },
      })
    : 0;
  const channelsAreExclusive = channels.length > 0 && foreignChannelOrders === 0;

  const invoiceWhere = {
    OR: [
      ...(owner ? [{ userId: owner.id }] : []),
      ...(subscriptionIds.length ? [{ subscriptionId: { in: subscriptionIds } }] : []),
    ],
  };
  const ownerLogWhere = owner
    ? { OR: [{ tenantId: tenant.id }, { userId: owner.id }] }
    : { tenantId: tenant.id };

  const summary = {
    tenant: tenant.slug,
    owner: owner ? OWNER_EMAIL : null,
    users: owner ? 1 : 0,
    customers: await prisma.customer.count({ where: { tenantId: tenant.id } }),
    products: await prisma.product.count({ where: { tenantId: tenant.id } }),
    categories: await prisma.productCategory.count({ where: { tenantId: tenant.id } }),
    orders: await prisma.order.count({ where: { tenantId: tenant.id } }),
    orderItems: await prisma.orderItem.count({ where: { order: { tenantId: tenant.id } } }),
    invoices:
      owner || subscriptionIds.length ? await prisma.invoice.count({ where: invoiceWhere }) : 0,
    subscriptions: subscriptionIds.length,
    plan: planIsExclusive ? 1 : 0,
    channels: channelsAreExclusive ? channels.length : 0,
    activityLogs: await prisma.activityLog.count({ where: ownerLogWhere }),
  };

  console.log("showcase cleanup plan:");
  console.log(JSON.stringify(summary, null, 2));
  if (planRecord && !planIsExclusive) {
    console.log(`kept plan "${PLAN_NAME}": other invoices or subscriptions still reference it`);
  }
  if (channels.length && !channelsAreExclusive) {
    console.log(
      `kept ${channels.length} showcase sales channel(s): other workspaces still use them`,
    );
  }

  const before = await totals();
  console.log("database totals before: " + JSON.stringify(before));

  // Built against a client or transaction handle so the dry run can execute the
  // exact same statements and roll them back.
  const buildSteps = (db) => [
    ["orderItems", db.orderItem.deleteMany({ where: { order: { tenantId: tenant.id } } })],
    ["orders", db.order.deleteMany({ where: { tenantId: tenant.id } })],
    ...(owner || subscriptionIds.length
      ? [["invoices", db.invoice.deleteMany({ where: invoiceWhere })]]
      : []),
    ...(owner
      ? [["subscriptions", db.subscription.deleteMany({ where: { userId: owner.id } })]]
      : []),
    ...(planIsExclusive && planRecord
      ? [["plan", db.plan.deleteMany({ where: { id: planRecord.id } })]]
      : []),
    ...(channelsAreExclusive
      ? [
          [
            "channels",
            db.salesChannel.deleteMany({ where: { id: { in: channels.map((row) => row.id) } } }),
          ],
        ]
      : []),
    ["activityLogs", db.activityLog.deleteMany({ where: ownerLogWhere })],
    ["auditLogs", db.auditLog.deleteMany({ where: ownerLogWhere })],
    ["securityEvents", db.securityEvent.deleteMany({ where: ownerLogWhere })],
    ["fleetShipments", db.fleetShipment.deleteMany({ where: { tenantId: tenant.id } })],
    ["taxFilings", db.taxFiling.deleteMany({ where: { tenantId: tenant.id } })],
    ["taxJurisdictions", db.taxJurisdiction.deleteMany({ where: { tenantId: tenant.id } })],
    ["discounts", db.discount.deleteMany({ where: { tenantId: tenant.id } })],
    ["campaigns", db.campaign.deleteMany({ where: { tenantId: tenant.id } })],
    ["ssoConnections", db.ssoConnection.deleteMany({ where: { tenantId: tenant.id } })],
    [
      "affiliateLinks",
      db.affiliateLink.deleteMany({ where: { product: { tenantId: tenant.id } } }),
    ],
    [
      "inventoryRecords",
      db.inventoryRecord.deleteMany({ where: { product: { tenantId: tenant.id } } }),
    ],
    ["products", db.product.deleteMany({ where: { tenantId: tenant.id } })],
    ["categories", db.productCategory.deleteMany({ where: { tenantId: tenant.id } })],
    ["customers", db.customer.deleteMany({ where: { tenantId: tenant.id } })],
    ...(owner
      ? [
          [
            "owner",
            db.user.deleteMany({
              where: { id: owner.id, tenantId: tenant.id, email: OWNER_EMAIL },
            }),
          ],
        ]
      : []),
    ["tenant", db.tenant.deleteMany({ where: { id: tenant.id, slug: TENANT_SLUG } })],
  ];

  if (dryRun) {
    const expected = {};
    let validated = 0;
    try {
      await prisma.$transaction(
        async (tx) => {
          for (const [label, operation] of buildSteps(tx)) {
            expected[label] = (await operation).count;
            validated += 1;
          }
          throw new Rollback();
        },
        { timeout: 120000, maxWait: 30000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    console.log(`dry run — ${validated} delete statements validated, would remove:`);
    console.log(JSON.stringify(expected, null, 2));
    console.log("transaction rolled back — nothing was deleted");
    return;
  }

  if (!assumedYes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Delete the "${TENANT_SLUG}" workspace and its rows? [y/N] `);
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log("aborted — nothing was deleted");
      return;
    }
  }

  const steps = buildSteps(prisma);
  const results = await prisma.$transaction(
    steps.map(([, operation]) => operation),
    { timeout: 120000 },
  );
  const removed = {};
  steps.forEach(([label], index) => {
    removed[label] = results[index]?.count ?? 0;
  });

  const leftovers = {
    orders: await prisma.order.count({ where: { tenantId: tenant.id } }),
    customers: await prisma.customer.count({ where: { tenantId: tenant.id } }),
    products: await prisma.product.count({ where: { tenantId: tenant.id } }),
    tenant: await prisma.tenant.count({ where: { id: tenant.id } }),
    owner: await prisma.user.count({ where: { email: OWNER_EMAIL } }),
  };
  const after = await totals();

  console.log("showcase workspace removed");
  console.log("removed: " + JSON.stringify(removed));
  console.log("database totals after:  " + JSON.stringify(after));
  console.log("leftovers: " + JSON.stringify(leftovers));

  if (Object.values(leftovers).some((value) => value !== 0)) {
    console.error("cleanup incomplete — some showcase rows are still present");
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
