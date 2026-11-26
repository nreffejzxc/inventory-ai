// `npm run audit:po-currency [-- --with-production] [--business=<id>] [--format=json]`
//
// READ-ONLY audit of purchase orders against the single-currency rule. New
// orders record one currency on the header and every line; historical orders
// created before the rule have none, and a legacy order whose products now
// disagree is reported rather than silently summed.
//
// EXIT CODES
//   0  ran to completion, every order conforms
//   1  ran to completion, at least one order needs attention
//   2  NOT CHECKED (bad arguments, no connection string, test database, unreachable)

import 'dotenv/config';
import mongoose from 'mongoose';

import env, { DATABASE_NAMES } from '../src/config/env.ts';
import { purchaseOrderCurrencyReport } from '../src/services/purchaseOrderCurrencyAudit.service.ts';
import { databasesToCheck } from './seed/lib.mjs';

class NotChecked extends Error {}

const USAGE = `Audit purchase-order currencies (READ-ONLY).

Usage:
  npm run audit:po-currency [options]

Options:
  --with-production       read the production database instead of development
  --business=<24-hex id>  restrict the audit to one tenant
  --format=<text|json>    output shape (default text)
  --help                  this text

The report separates disposable PAID20/ROLE TEST fixtures from genuine legacy
orders. A fixture-only run exits 0; any genuine legacy finding exits 1. Nothing is
repaired here. A legacy order is resolved by re-creating it under the current
single-currency rule or by a reviewed data decision. This command writes nothing.
`;

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    withProduction: false,
    businessId: null,
    format: 'text',
    help: false,
    problems: [],
  };
  for (const raw of argv) {
    if (raw === '--with-production') args.withProduction = true;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--business=')) {
      const value = raw.slice('--business='.length).trim();
      if (!/^[a-f0-9]{24}$/i.test(value)) args.problems.push('--business must be a 24-character hex id');
      else args.businessId = value;
    } else if (raw.startsWith('--format=')) {
      const value = raw.slice('--format='.length).trim();
      if (!['text', 'json'].includes(value)) args.problems.push('--format must be text or json');
      else args.format = value;
    } else args.problems.push(`unknown argument: ${raw}`);
  }
  return args;
}

function textReport(report, database) {
  const lines = [
    'Purchase-order currency audit (READ-ONLY)',
    `database=${database} orders=${report.totalOrders} ok=${report.ok} findings=${report.findings} ` +
      `fixtures=${report.fixtureFindings} legacy=${report.legacyFindings}`,
    `fixture tenants     PAID20=${report.fixtureCounts.PAID20_PERFORMANCE} ` +
      `ROLE_TEST=${report.fixtureCounts.ROLE_TEST}`,
    '',
    `missing header       ${report.counts.MISSING_HEADER}`,
    `mixed currencies     ${report.counts.MIXED}`,
    `header mismatch      ${report.counts.MISMATCH}`,
    `product missing      ${report.counts.PRODUCT_CURRENCY_MISSING}`,
  ];
  if (report.fixtureSamples.length > 0) {
    lines.push('', `first ${report.fixtureSamples.length} disposable fixture order(s)`);
    for (const row of report.fixtureSamples) {
      lines.push(
        `  FIXTURE ${row.fixture}  ${row.number || '(no number)'} items=${row.itemCount} ` +
          `products=${row.currencies.join(',') || '(none)'} id=${row.purchaseOrderId}`,
      );
    }
  }
  if (report.legacySamples.length > 0) {
    lines.push('', `first ${report.legacySamples.length} genuine legacy order(s) needing attention`);
    for (const row of report.legacySamples) {
      lines.push(
        `  ${row.verdict}  ${row.number || '(no number)'} items=${row.itemCount} ` +
          `recorded=${row.recordedCurrency ?? '(none)'} products=${row.currencies.join(',') || '(none)'} id=${row.purchaseOrderId}`,
      );
    }
  }
  lines.push('', 'Nothing was modified. A report, not a repair.');
  if (report.fixtureFindings > 0 && report.legacyFindings === 0) {
    lines.push(
      'All findings are classified disposable fixtures; exit 0. The reviewed cleanup path is',
      'documented in docs/AUDIT_RECOVERY_PO_NEXT_2026-11-25.md.',
    );
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs();
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    throw new NotChecked(`invalid arguments:\n  ${args.problems.join('\n  ')}`);
  }
  if (!env.mongodbUri) {
    throw new NotChecked('MONGODB_URI is not set. NOT CHECKED (exit 2). Nothing was read.');
  }
  if (env.mongodbDbName === DATABASE_NAMES.test) {
    throw new NotChecked(
      'this shell resolves the TEST database, which "npm test" owns. Point MONGODB_DB_NAME at ' +
        'development (or use --with-production). Nothing was read.'
    );
  }

  const [database] = databasesToCheck({
    withProduction: args.withProduction,
    databaseNames: DATABASE_NAMES,
  });

  try {
    await mongoose.connect(env.mongodbUri, {
      dbName: database,
      autoIndex: false,
      autoCreate: false,
    });
  } catch (err) {
    throw new NotChecked(
      `could not reach MongoDB for ${database}: ${err?.message ?? err}. NOT CHECKED (exit 2) — this is not a finding.`
    );
  }

  try {
    const report = await purchaseOrderCurrencyReport({ businessId: args.businessId });
    if (args.format === 'json') {
      process.stdout.write(
        `${JSON.stringify(
          {
            command: 'audit:po-currency',
            readOnly: true,
            database,
            ...report,
            generatedAt: report.generatedAt.toISOString(),
            note: 'Nothing was modified. A report, not a repair.',
          },
          null,
          2
        )}\n`
      );
    } else {
      console.log(textReport(report, database));
    }
    return report.legacyFindings > 0 ? 1 : 0;
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      // The report is already written; a failed disconnect changes nothing it said.
    }
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch(async (err) => {
    console.error(
      `[po-currency] NOT CHECKED (exit 2) — ${err instanceof NotChecked ? err.message : err?.message ?? err}`
    );
    console.error('[po-currency] nothing was checked, so this says nothing about the orders.');
    try {
      await mongoose.disconnect();
    } catch {
      // Already failing.
    }
    process.exitCode = 2;
  });
