import mongoose from 'mongoose';

import Business from '../models/business.model.ts';
import Product from '../models/product.model.ts';
import PurchaseOrder from '../models/purchaseOrder.model.ts';

export type PoCurrencyVerdict =
  | 'OK'
  | 'MISSING_HEADER'
  | 'MIXED'
  | 'MISMATCH'
  | 'PRODUCT_CURRENCY_MISSING';

export type PoCurrencyAssessment = {
  verdict: PoCurrencyVerdict;
  currencies: string[];
};

const ISO = /^[A-Z]{3}$/;

/** Marker written by `seed/lib.mjs` for disposable performance/role POs. */
export const PO_FIXTURE_NOTE = 'Seeded purchase order for AI scale testing';
export const PAID20_PO_PREFIX = 'PO-PAID20-';
export const ROLE_TEST_PO_PREFIX = 'PO-ROLE-';
export const ROLE_TEST_TENANT_NAME = 'ROLE TEST — role boundary fixture (do not use)';

export type PoFixtureKind = 'PAID20_PERFORMANCE' | 'ROLE_TEST';

/**
 * Classify a non-conforming order without reading or writing anything. Fixture
 * status requires BOTH the seeder marker and the fixture's number convention;
 * a genuine legacy order that happens to live in the same tenant is therefore
 * never hidden merely because of its tenant.
 */
export function classifyPoFixture({
  notes,
  number,
  businessName,
}: {
  notes?: unknown;
  number?: unknown;
  businessName?: unknown;
}): PoFixtureKind | null {
  if (notes !== PO_FIXTURE_NOTE || typeof number !== 'string') return null;
  if (number.startsWith(PAID20_PO_PREFIX)) return 'PAID20_PERFORMANCE';
  if (
    businessName === ROLE_TEST_TENANT_NAME &&
    number.startsWith(ROLE_TEST_PO_PREFIX)
  ) {
    return 'ROLE_TEST';
  }
  return null;
}

/**
 * Classify one stored order against the single-currency rule without writing
 * anything. Product currencies are the evidence; the header only records what
 * the create path decided.
 */
export function assessPoCurrency(
  recordedCurrency: unknown,
  productCurrencies: Array<string | null | undefined>,
): PoCurrencyAssessment {
  const codes = [
    ...new Set(
      productCurrencies.filter(
        (code): code is string => typeof code === 'string' && ISO.test(code),
      ),
    ),
  ].sort();
  const missingProductCurrency = productCurrencies.some(
    (code) => typeof code !== 'string' || !ISO.test(code),
  );
  const recorded =
    typeof recordedCurrency === 'string' && ISO.test(recordedCurrency)
      ? recordedCurrency
      : null;

  if (codes.length > 1) return { verdict: 'MIXED', currencies: codes };
  if (missingProductCurrency || codes.length === 0) {
    return { verdict: 'PRODUCT_CURRENCY_MISSING', currencies: codes };
  }
  if (!recorded) return { verdict: 'MISSING_HEADER', currencies: codes };
  if (recorded !== codes[0]) return { verdict: 'MISMATCH', currencies: codes };
  return { verdict: 'OK', currencies: codes };
}

export type PoCurrencyFinding = PoCurrencyAssessment & {
  purchaseOrderId: string;
  businessId: string;
  number: string;
  itemCount: number;
  recordedCurrency: string | null;
  /** Null means this is a genuine legacy finding, not a disposable fixture. */
  fixture: PoFixtureKind | null;
};

export type PoCurrencyReport = {
  generatedAt: Date;
  totalOrders: number;
  ok: number;
  /** Total non-conforming orders, kept for existing callers. */
  findings: number;
  /** Non-conforming orders that are explicitly disposable fixtures. */
  fixtureFindings: number;
  /** Non-conforming orders that need a real legacy-data decision. */
  legacyFindings: number;
  counts: Record<Exclude<PoCurrencyVerdict, 'OK'>, number>;
  fixtureCounts: Record<PoFixtureKind, number>;
  legacyCounts: Record<Exclude<PoCurrencyVerdict, 'OK'>, number>;
  samples: PoCurrencyFinding[];
  fixtureSamples: PoCurrencyFinding[];
  legacySamples: PoCurrencyFinding[];
};

type PoRow = {
  _id: unknown;
  businessId: unknown;
  number?: unknown;
  notes?: unknown;
  currency?: unknown;
  items?: Array<{ productId?: unknown }>;
};

/** Read-only. Returns every non-conforming order, bounded by `limit`. */
export async function purchaseOrderCurrencyReport({
  businessId,
  limit = 5_000,
}: {
  businessId?: string;
  limit?: number;
} = {}): Promise<PoCurrencyReport> {
  const filter: Record<string, unknown> = { 'items.0': { $exists: true } };
  if (businessId) filter.businessId = new mongoose.Types.ObjectId(businessId);

  const orders = (await PurchaseOrder.find(filter)
    .sort({ _id: 1 })
    .limit(Math.max(0, Math.min(limit, 10_000)))
    .select('businessId number notes currency items.productId')
    .lean()) as unknown as PoRow[];

  const businessIds = [...new Set(orders.map((order) => String(order.businessId)))];
  const businesses = await Business.find({ _id: { $in: businessIds } })
    .select('name')
    .lean<Array<{ _id: unknown; name?: string }>>();
  const businessNameById = new Map(
    businesses.map((business) => [String(business._id), business.name ?? '']),
  );

  const productIds = [
    ...new Set(
      orders.flatMap((order) =>
        (order.items ?? [])
          .map((item) => item.productId)
          .filter(Boolean)
          .map(String),
      ),
    ),
  ];
  const products = await Product.find({ _id: { $in: productIds } })
    .select('currency')
    .lean<Array<{ _id: unknown; currency?: string }>>();
  const currencyById = new Map(
    products.map((product) => [String(product._id), product.currency]),
  );

  const counts: PoCurrencyReport['counts'] = {
    MISSING_HEADER: 0,
    MIXED: 0,
    MISMATCH: 0,
    PRODUCT_CURRENCY_MISSING: 0,
  };
  const legacyCounts: PoCurrencyReport['legacyCounts'] = { ...counts };
  const fixtureCounts: PoCurrencyReport['fixtureCounts'] = {
    PAID20_PERFORMANCE: 0,
    ROLE_TEST: 0,
  };
  const findings: PoCurrencyFinding[] = [];
  const fixtureFindings: PoCurrencyFinding[] = [];
  const legacyFindings: PoCurrencyFinding[] = [];
  let ok = 0;

  for (const order of orders) {
    const itemCurrencies = (order.items ?? []).map((item) =>
      item.productId ? currencyById.get(String(item.productId)) : undefined,
    );
    const assessment = assessPoCurrency(order.currency, itemCurrencies);
    if (assessment.verdict === 'OK') {
      ok += 1;
      continue;
    }
    counts[assessment.verdict] += 1;
    const fixture = classifyPoFixture({
      notes: order.notes,
      number: order.number,
      businessName: businessNameById.get(String(order.businessId)),
    });
    const finding: PoCurrencyFinding = {
      ...assessment,
      purchaseOrderId: String(order._id),
      businessId: String(order.businessId),
      number: typeof order.number === 'string' ? order.number : '',
      itemCount: (order.items ?? []).length,
      recordedCurrency:
        typeof order.currency === 'string' ? order.currency : null,
      fixture,
    };
    findings.push(finding);
    if (fixture) {
      fixtureCounts[fixture] += 1;
      fixtureFindings.push(finding);
    } else {
      legacyCounts[assessment.verdict] += 1;
      legacyFindings.push(finding);
    }
  }

  return {
    generatedAt: new Date(),
    totalOrders: orders.length,
    ok,
    findings: findings.length,
    fixtureFindings: fixtureFindings.length,
    legacyFindings: legacyFindings.length,
    counts,
    fixtureCounts,
    legacyCounts,
    samples: findings.slice(0, 100),
    fixtureSamples: fixtureFindings.slice(0, 100),
    legacySamples: legacyFindings.slice(0, 100),
  };
}
