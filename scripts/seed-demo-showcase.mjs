#!/usr/bin/env node
/**
 * Insert-only showcase data for a demo/preview workspace.
 *
 * Unlike `prisma/seed.ts` — which deletes orders, customers, products and users
 * before inserting — this script NEVER deletes anything. It adds a single
 * self-contained tenant (slug `showcase-demo`) so a preview dashboard has
 * realistic content while every pre-existing row stays untouched.
 *
 * Re-running is safe: if the showcase tenant already has orders, the script
 * exits without writing anything.
 *
 * Usage:
 *   DATABASE_URL=postgres://… node scripts/seed-demo-showcase.mjs
 *
 * Optional:
 *   SHOWCASE_PASSWORD  password for the demo accounts (default: Showcase123!)
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const { hash } = bcrypt;

const prisma = new PrismaClient();

const TENANT_SLUG = "showcase-demo";
const PASSWORD = process.env.SHOWCASE_PASSWORD || "Showcase123!";

const CHANNELS = [
  { name: "Showcase Online Store", slug: "showcase-online-store", icon: "store" },
  { name: "Showcase Instagram", slug: "showcase-instagram", icon: "instagram" },
  { name: "Showcase Marketplace", slug: "showcase-marketplace", icon: "shopping-bag" },
];

const CATEGORIES = [
  { name: "Showcase Software", slug: "showcase-software" },
  { name: "Showcase Services", slug: "showcase-services" },
];

const PRODUCTS = [
  {
    name: "Workspace Pro Seat",
    slug: "showcase-workspace-pro-seat",
    price: 129,
    cost: 40,
    stock: 250,
  },
  {
    name: "Automation Add-on",
    slug: "showcase-automation-add-on",
    price: 79,
    cost: 15,
    stock: 500,
  },
  { name: "Analytics Pack", slug: "showcase-analytics-pack", price: 59, cost: 10, stock: 500 },
  {
    name: "Onboarding Package",
    slug: "showcase-onboarding-package",
    price: 450,
    cost: 120,
    stock: 40,
  },
  { name: "Priority Support", slug: "showcase-priority-support", price: 199, cost: 30, stock: 100 },
  { name: "API Credits (10k)", slug: "showcase-api-credits-10k", price: 39, cost: 5, stock: 1000 },
];

const CUSTOMERS = [
  {
    name: "Nadia Putri",
    email: "nadia.putri@showcase.example",
    city: "Jakarta",
    country: "Indonesia",
    segment: "VIP",
  },
  {
    name: "Marcus Lee",
    email: "marcus.lee@showcase.example",
    city: "Singapore",
    country: "Singapore",
    segment: "REGULAR",
  },
  {
    name: "Aisha Rahman",
    email: "aisha.rahman@showcase.example",
    city: "Kuala Lumpur",
    country: "Malaysia",
    segment: "VIP",
  },
  {
    name: "Tom Becker",
    email: "tom.becker@showcase.example",
    city: "Berlin",
    country: "Germany",
    segment: "NEW",
  },
  {
    name: "Sofia Alvarez",
    email: "sofia.alvarez@showcase.example",
    city: "Madrid",
    country: "Spain",
    segment: "REGULAR",
  },
  {
    name: "Kenji Sato",
    email: "kenji.sato@showcase.example",
    city: "Tokyo",
    country: "Japan",
    segment: "REGULAR",
  },
];

const ORDER_STATUSES = ["COMPLETED", "PROCESSING", "SHIPPED", "PENDING", "COMPLETED", "COMPLETED"];

async function main() {
  const startedAt = Date.now();

  const existingTenant = await prisma.tenant.findUnique({ where: { slug: TENANT_SLUG } });
  if (existingTenant) {
    const orderCount = await prisma.order.count({ where: { tenantId: existingTenant.id } });
    if (orderCount > 0) {
      console.log(`showcase tenant already present (${orderCount} orders) — nothing to do`);
      return;
    }
  }

  const tenant = existingTenant
    ? existingTenant
    : await prisma.tenant.create({
        data: { name: "Showcase Demo Workspace", slug: TENANT_SLUG },
      });

  const ownerEmail = "showcase.owner@showcase.example";
  const owner = await prisma.user.upsert({
    where: { email: ownerEmail },
    update: {},
    create: {
      name: "Showcase Owner",
      email: ownerEmail,
      password: await hash(PASSWORD, 10),
      passwordAlgo: "bcrypt",
      role: "ADMIN",
      position: "Founder",
      emailVerified: new Date(),
      tenantId: tenant.id,
    },
  });

  const channels = [];
  for (const channel of CHANNELS) {
    channels.push(
      await prisma.salesChannel.upsert({
        where: { slug: channel.slug },
        update: {},
        create: channel,
      }),
    );
  }

  const categories = [];
  for (const category of CATEGORIES) {
    categories.push(
      await prisma.productCategory.upsert({
        where: { slug: category.slug },
        update: {},
        create: { ...category, tenantId: tenant.id },
      }),
    );
  }

  const products = [];
  for (const [index, product] of PRODUCTS.entries()) {
    products.push(
      await prisma.product.upsert({
        where: { slug: product.slug },
        update: {},
        create: {
          name: product.name,
          slug: product.slug,
          description: `${product.name} — showcase catalogue item.`,
          price: product.price,
          costPrice: product.cost,
          stock: product.stock,
          sku: `SHW-${String(index + 1).padStart(3, "0")}`,
          categoryId: categories[index % categories.length].id,
          tenantId: tenant.id,
        },
      }),
    );
  }

  const customers = [];
  for (const customer of CUSTOMERS) {
    const existing = await prisma.customer.findFirst({
      where: { email: customer.email, tenantId: tenant.id },
    });
    customers.push(
      existing ??
        (await prisma.customer.create({
          data: { ...customer, tenantId: tenant.id },
        })),
    );
  }

  const orders = [];
  for (let index = 0; index < 24; index += 1) {
    const customer = customers[index % customers.length];
    const channel = channels[index % channels.length];
    const lineItems = [products[index % products.length], products[(index + 2) % products.length]];
    const items = lineItems.map((product, line) => ({
      productId: product.id,
      name: product.name,
      quantity: line === 0 ? (index % 3) + 1 : 1,
      price: product.price,
      total: Number((product.price * (line === 0 ? (index % 3) + 1 : 1)).toFixed(2)),
    }));
    const totalAmount = Number(items.reduce((sum, item) => sum + item.total, 0).toFixed(2));
    const taxAmount = Number((totalAmount * 0.11).toFixed(2));
    const grandTotal = Number((totalAmount + taxAmount).toFixed(2));
    const daysAgo = index * 3;

    orders.push(
      await prisma.order.create({
        data: {
          orderNumber: `SHW-${String(1000 + index)}`,
          customerId: customer.id,
          userId: owner.id,
          channelId: channel.id,
          status: ORDER_STATUSES[index % ORDER_STATUSES.length],
          currency: "USD",
          totalAmount,
          discountAmount: 0,
          shippingAmount: 0,
          taxAmount,
          grandTotal,
          paymentMethod: index % 2 === 0 ? "CREDIT_CARD" : "BANK_TRANSFER",
          paymentStatus: index % 4 === 0 ? "UNPAID" : "PAID",
          shippingAddress: `${customer.city}, ${customer.country}`,
          notes: "Showcase demo order",
          tenantId: tenant.id,
          createdAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000),
          items: { create: items },
        },
      }),
    );
  }

  const plan = await prisma.plan.create({
    data: {
      name: "Showcase Growth",
      description: "Demo subscription plan for the showcase workspace",
      price: 149,
      interval: "MONTHLY",
      features: ["unlimited-orders", "analytics", "priority-support"],
      maxOrders: null,
      hasAnalytics: true,
      hasReports: true,
      hasMultiChannel: true,
    },
  });

  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const subscription = await prisma.subscription.create({
    data: {
      userId: owner.id,
      planId: plan.id,
      status: "ACTIVE",
      billingInterval: "MONTHLY",
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      gateway: "stripe",
    },
  });

  const invoice = await prisma.invoice.create({
    data: {
      invoiceNumber: "SHW-INV-1001",
      planId: plan.id,
      userId: owner.id,
      subscriptionId: subscription.id,
      amount: 149,
      currency: "USD",
      status: "PAID",
      description: "Showcase Growth — monthly subscription",
      periodStart: now,
      periodEnd,
      paidAt: now,
      paymentMethod: "credit_card",
    },
  });

  await prisma.activityLog.create({
    data: {
      action: "SHOWCASE_SEEDED",
      entity: "Tenant",
      entityId: tenant.id,
      details: `Inserted ${orders.length} showcase orders`,
      userId: owner.id,
      tenantId: tenant.id,
    },
  });

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log("showcase data ready in " + seconds + "s (nothing was deleted)");
  console.log(
    JSON.stringify(
      {
        tenant: tenant.slug,
        login: ownerEmail,
        password: PASSWORD,
        customers: customers.length,
        products: products.length,
        orders: orders.length,
        invoice: invoice.invoiceNumber,
        subscription: subscription.status,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
