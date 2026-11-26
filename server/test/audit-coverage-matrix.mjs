// Declared audit coverage for every tenant-owned mutation.
//
// This is deliberately a test fixture, not runtime configuration: the guard in
// AUDIT-COVERAGE.test.mjs derives the model set from the registered schemas and
// the action set from AUDIT_ACTIONS, then fails when either grows without a
// declaration here. `dedupeKey: null` means the mutation is append-only; a
// string is the exact key shape used by the durable hand-off or recovery path.

export const AUDIT_COVERAGE_EXEMPT_MODELS = Object.freeze({
  Inventory:
    'Derived stock projection. Every quantity change is audited through the InventoryTransaction that caused it.',
  AuditLog: 'The audit store itself; writing an audit must not recursively audit itself.',
  IdempotencyRecord: 'Transport-level replay bookkeeping, not a tenant business mutation.',
  StockTransferOperation:
    'Transfer operation journal. The business event is the InventoryTransaction transfer audit.',
  AuditFailure: 'Operational failure telemetry, not a tenant business event.',
  AuditOutbox: 'Durable audit-delivery store, not a tenant business event.',
  AIConversation: 'Read-only assistant conversation state; no business mutation.',
  AiTurnMetric: 'Assistant operational metrics; no business mutation.',
  AiFeedback: 'Assistant answer feedback; no business mutation.',
  OpsErrorEvent: 'Operational telemetry; no tenant audit event.',
  OpsFeatureUsage: 'Operational telemetry; no tenant audit event.',
});

export const AUDIT_MUTATION_COVERAGE = Object.freeze([
  // Reference data — the durable intent key is entity type + entity id + event id.
  {
    model: 'Category',
    mutation: 'POST /api/categories',
    action: 'CATEGORY_CREATED',
    dedupeKey: 'CATEGORY:<entityId>:<eventId>',
  },
  {
    model: 'Category',
    mutation: 'PATCH /api/categories/:id',
    action: 'CATEGORY_UPDATED',
    dedupeKey: 'CATEGORY:<entityId>:<eventId>',
  },
  {
    model: 'Category',
    mutation: 'POST /api/categories/:id/archive',
    action: 'CATEGORY_ARCHIVED',
    dedupeKey: 'CATEGORY:<entityId>:<eventId>',
  },
  {
    model: 'Location',
    mutation: 'POST /api/locations',
    action: 'LOCATION_CREATED',
    dedupeKey: 'LOCATION:<entityId>:<eventId>',
  },
  {
    model: 'Location',
    mutation: 'PATCH /api/locations/:id',
    action: 'LOCATION_UPDATED',
    dedupeKey: 'LOCATION:<entityId>:<eventId>',
  },
  {
    model: 'Location',
    mutation: 'POST /api/locations/:id/archive',
    action: 'LOCATION_ARCHIVED',
    dedupeKey: 'LOCATION:<entityId>:<eventId>',
  },
  {
    model: 'Supplier',
    mutation: 'POST /api/suppliers',
    action: 'SUPPLIER_CREATED',
    dedupeKey: 'SUPPLIER:<entityId>:<eventId>',
  },
  {
    model: 'Supplier',
    mutation: 'PATCH /api/suppliers/:id',
    action: 'SUPPLIER_UPDATED',
    dedupeKey: 'SUPPLIER:<entityId>:<eventId>',
  },
  {
    model: 'Supplier',
    mutation: 'POST /api/suppliers/:id/archive',
    action: 'SUPPLIER_ARCHIVED',
    dedupeKey: 'SUPPLIER:<entityId>:<eventId>',
  },

  // Catalogue.
  {
    model: 'Product',
    mutation: 'POST /api/products',
    action: 'PRODUCT_CREATED',
    dedupeKey: 'PRODUCT:<entityId>:<eventId>',
  },
  {
    model: 'Product',
    mutation: 'PATCH /api/products/:id',
    action: 'PRODUCT_UPDATED',
    dedupeKey: 'PRODUCT:<entityId>:<eventId>',
  },
  {
    model: 'Product',
    mutation: 'POST /api/products/:id/currency-correction',
    action: 'PRODUCT_CURRENCY_CORRECTED',
    dedupeKey: 'PRODUCT:<entityId>:<eventId>',
  },
  {
    model: 'Product',
    mutation: 'POST /api/products/:id/archive',
    action: 'PRODUCT_ARCHIVED',
    dedupeKey: 'PRODUCT:<entityId>:<eventId>',
  },
  {
    model: 'ProductImport',
    mutation: 'POST /api/products/import/apply (completed receipt)',
    action: 'PRODUCTS_IMPORTED',
    dedupeKey: 'product-import:<receiptId>:completed',
  },

  // Purchase orders.
  {
    model: 'PurchaseOrder',
    mutation: 'POST /api/purchase-orders',
    action: 'PURCHASE_ORDER_CREATED',
    dedupeKey: 'PURCHASE_ORDER:<entityId>:<eventId>',
  },
  {
    model: 'PurchaseOrder',
    mutation: 'PATCH /api/purchase-orders/:id',
    action: 'PURCHASE_ORDER_UPDATED',
    dedupeKey: 'PURCHASE_ORDER:<entityId>:<eventId>',
  },
  {
    model: 'PurchaseOrder',
    mutation: 'POST /api/purchase-orders/:id/issue',
    action: 'PURCHASE_ORDER_ISSUED',
    dedupeKey: 'PURCHASE_ORDER:<entityId>:<eventId>',
  },
  {
    model: 'PurchaseOrder',
    mutation: 'POST /api/purchase-orders/:id/cancel',
    action: 'PURCHASE_ORDER_CANCELED',
    dedupeKey: 'PURCHASE_ORDER:<entityId>:<eventId>',
  },
  {
    model: 'PurchaseOrder',
    mutation: 'POST /api/purchase-orders/:id/receive',
    action: 'PURCHASE_ORDER_RECEIVED',
    dedupeKey: 'po-receive:<poId>:<receiveId>',
  },
  {
    model: 'PurchaseOrder',
    mutation: 'stale claim recovery (release or undo)',
    action: 'PURCHASE_ORDER_CLAIM_RECOVERED',
    dedupeKey: 'PURCHASE_ORDER:<entityId>:<eventId>',
  },

  // Inventory ledger. These are the direct and outbox hand-offs.
  {
    model: 'InventoryTransaction',
    mutation: 'stock in',
    action: 'INVENTORY_STOCK_IN',
    dedupeKey: 'ledger:<transactionId>:direct',
  },
  {
    model: 'InventoryTransaction',
    mutation: 'stock out',
    action: 'INVENTORY_STOCK_OUT',
    dedupeKey: 'ledger:<transactionId>:direct',
  },
  {
    model: 'InventoryTransaction',
    mutation: 'stock adjustment',
    action: 'INVENTORY_ADJUSTED',
    dedupeKey: 'ledger:<transactionId>:direct',
  },
  {
    model: 'InventoryTransaction',
    mutation: 'stock transfer (both legs)',
    action: 'INVENTORY_TRANSFERRED',
    dedupeKey: 'transfer:<operationId>:completed',
  },
  {
    model: 'StockMovementOperation',
    mutation: 'recover a completed keyed movement',
    action: 'MOVEMENT_RECEIPT_RECOVERED',
    dedupeKey: 'movement-receipt:<receiptId>:recovered',
  },
  {
    model: 'StockMovementOperation',
    mutation: 'prune an expired completed receipt',
    action: 'MOVEMENT_RECEIPT_PRUNED',
    dedupeKey: 'movement-receipt:<receiptId>:pruned',
  },
  {
    model: 'StockMovementOperation',
    mutation: 'completed keyed movement hand-off',
    action: 'INVENTORY_STOCK_IN',
    dedupeKey: 'movement:<receiptId>:completed',
  },
  {
    model: 'StockMovementOperation',
    mutation: 'completed keyed movement hand-off',
    action: 'INVENTORY_STOCK_OUT',
    dedupeKey: 'movement:<receiptId>:completed',
  },
  {
    model: 'StockMovementOperation',
    mutation: 'completed keyed adjustment hand-off',
    action: 'INVENTORY_ADJUSTED',
    dedupeKey: 'movement:<receiptId>:completed',
  },

  // Account, session and invitation lifecycle. These are append-only facts.
  {
    model: 'User',
    mutation: 'POST /api/users',
    action: 'USER_CREATED',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'PATCH /api/users/:id',
    action: 'USER_UPDATED',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'DELETE /api/account',
    action: 'ACCOUNT_DELETED',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'POST /api/auth/firebase/link (linked)',
    action: 'FIREBASE_IDENTITY_LINKED',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'POST /api/auth/firebase/link (conflict)',
    action: 'FIREBASE_IDENTITY_LINK_CONFLICT',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'POST /api/auth/password-reset/request',
    action: 'PASSWORD_RESET_REQUESTED',
    dedupeKey: null,
  },
  {
    model: 'User',
    mutation: 'POST /api/auth/password-reset/confirm',
    action: 'PASSWORD_RESET_COMPLETED',
    dedupeKey: null,
  },
  {
    model: 'Session',
    mutation: 'POST /api/auth/login',
    action: 'SESSION_CREATED',
    dedupeKey: null,
  },
  {
    model: 'Session',
    mutation: 'POST /api/auth/logout',
    action: 'SESSION_LOGGED_OUT',
    dedupeKey: null,
  },
  {
    model: 'Session',
    mutation: 'session revocation',
    action: 'SESSION_REVOKED',
    dedupeKey: null,
  },
  {
    model: 'Session',
    mutation: 'sign out everywhere',
    action: 'SESSIONS_REVOKED_ALL',
    dedupeKey: null,
  },
  {
    model: 'Invitation',
    mutation: 'POST /api/invitations',
    action: 'INVITATION_SENT',
    dedupeKey: null,
  },
  {
    model: 'Invitation',
    mutation: 'POST /api/invitations/:id/revoke',
    action: 'INVITATION_REVOKED',
    dedupeKey: null,
  },
  {
    model: 'Invitation',
    mutation: 'POST /api/invitations/accept',
    action: 'INVITATION_ACCEPTED',
    dedupeKey: null,
  },
]);

/** Models that have no audit declaration and no explicit schema exemption. */
export function uncoveredBusinessModels(modelNames, coverage, exemptions) {
  const covered = new Set(coverage.map((entry) => entry.model));
  return modelNames.filter(
    (model) => !covered.has(model) && !exemptions[model],
  );
}

/** Audit actions that no declared mutation maps to. */
export function uncoveredAuditActions(actionNames, coverage) {
  const declared = new Set(coverage.map((entry) => entry.action));
  return actionNames.filter((action) => !declared.has(action));
}

export default {
  AUDIT_COVERAGE_EXEMPT_MODELS,
  AUDIT_MUTATION_COVERAGE,
  uncoveredAuditActions,
  uncoveredBusinessModels,
};
