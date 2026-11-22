import { useCallback, useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import AccessDenied from '../../../components/AccessDenied';
import Banner from '../../../components/Banner';
import Button from '../../../components/Button';
import Card from '../../../components/Card';
import Screen from '../../../components/Screen';
import SectionHeader from '../../../components/SectionHeader';
import SelectField from '../../../components/SelectField';
import { locationsApi, productsApi, purchaseOrdersApi, suppliersApi } from '../../../lib/api';
import type { ApiResponse, PurchaseOrderFromRestockInput } from '../../../lib/api';
import { useSession } from '../../../lib/auth';
import { ApiError } from '../../../lib/client';
import { errorRequestId } from '../../../lib/errors';
import { formatNumber } from '../../../lib/format';
import { endsOperation, newIdempotencyKey } from '../../../lib/idempotency';
import { canManagePurchaseOrders } from '../../../lib/permissions';
import { spacing, type } from '../../../lib/theme';
import type { Palette } from '../../../lib/theme';
import { useTheme } from '../../../lib/theme-context';
import { useActiveRef } from '../../../hooks/useReferences';

const MAX_ROWS = 100;

function errorFields(err: unknown): string[] {
  return err instanceof ApiError ? err.fields.map((f) => f.message) : [];
}

/**
 * FW-01 follow-on: choose a supplier + receiving location, select rows from the
 * location-scoped restock list, and create ONE DRAFT purchase order. The server
 * re-reads the rows before allocating the order; a stale selection is refused
 * and this screen refreshes instead of submitting old quantities. There is no
 * issue/send action here by design.
 */
export default function DraftFromRestockScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { token, user } = useSession();
  const suppliers = useActiveRef(token, suppliersApi);
  const locations = useActiveRef(token, locationsApi);

  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [rows, setRows] = useState<ApiResponse[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [fieldMessages, setFieldMessages] = useState<string[]>([]);
  const [key, setKey] = useState<string | null>(null);

  const load = useCallback(
    async (loc: string) => {
      if (!loc) {
        setRows([]);
        setTotal(0);
        setSelected(new Set());
        return;
      }
      setLoading(true);
      setMessage(null);
      setRequestId(null);
      setFieldMessages([]);
      try {
        const res = await productsApi.reorder(token as string, { locationId: loc, limit: MAX_ROWS });
        const items = (res.items ?? []) as ApiResponse[];
        setRows(items);
        setTotal(Number(res.total ?? items.length));
        setSelected((prev) => new Set([...prev].filter((id) => items.some((row) => row.id === id))));
      } catch (err) {
        setMessage(err instanceof ApiError ? err.message : 'The restock list could not be loaded.');
        setRequestId(errorRequestId(err));
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  if (!canManagePurchaseOrders(user)) {
    return <AccessDenied message="Only managers and above can create purchase orders." />;
  }

  const supplierOptions = suppliers.items.map((s) => ({ value: s.id, label: s.name }));
  const locationOptions = locations.items.map((l) => ({ value: l.id, label: l.name }));
  const selectedRows = rows.filter((row) => selected.has(row.id));

  function toggle(id: string) {
    if (key) {
      setMessage('Retry the existing draft attempt first so its operation key still describes these rows.');
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit() {
    if (busy) return;
    if (!supplierId || !locationId) {
      setMessage('Choose a supplier and a receiving location first.');
      return;
    }
    if (selectedRows.length === 0) {
      setMessage('Select at least one restock row.');
      return;
    }
    const operationKey = key ?? newIdempotencyKey();
    setKey(operationKey);
    setBusy(true);
    setMessage(null);
    setRequestId(null);
    setFieldMessages([]);

    const payload: PurchaseOrderFromRestockInput = {
      supplierId,
      locationId,
      items: selectedRows.map((row) => ({
        productId: row.id,
        availableQuantity: Number(row.availableQuantity ?? 0),
        minimumStock: Number(row.minimumStock ?? 0),
      })),
    };

    try {
      const po = await purchaseOrdersApi.createFromRestock(token as string, payload, operationKey);
      setKey(null);
      router.replace(`/purchase-orders/${po.id}`);
    } catch (err) {
      setMessage(
        err instanceof ApiError && err.code === 'RESTOCK_ROWS_STALE'
          ? 'The restock list changed while you were selecting. The list has been refreshed — review it and submit again.'
          : err instanceof ApiError
            ? err.message
            : 'The draft could not be created.',
      );
      setRequestId(errorRequestId(err));
      setFieldMessages(errorFields(err));
      if (
        err instanceof ApiError &&
        (err.code === 'RESTOCK_ROWS_STALE' || endsOperation(err))
      ) {
        setKey(null);
      }
      if (err instanceof ApiError && err.code === 'RESTOCK_ROWS_STALE') {
        await load(locationId);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen scroll>
      <Card>
        <Text style={styles.title}>Draft purchase order from restock</Text>
        <Text style={styles.body}>
          Select the products to replenish. Quantities are calculated by the server from the selected
          location&apos;s current availability and each product&apos;s minimum stock.
        </Text>
      </Card>

      <SectionHeader title="Order details" style={styles.section} />
      <SelectField
        label="Supplier"
        placeholder="Choose a supplier…"
        options={supplierOptions}
        value={supplierId}
        onChange={setSupplierId}
        searchable
        required
        disabled={busy || Boolean(key)}
      />
      <SelectField
        label="Receiving location"
        placeholder="Choose a location…"
        options={locationOptions}
        value={locationId}
        onChange={(id) => {
          if (key) return;
          setLocationId(id);
          void load(id);
        }}
        searchable
        required
        disabled={busy || Boolean(key)}
      />

      <Banner type="error" text={message} requestId={requestId} />
      {fieldMessages.length > 0 ? (
        <Card style={styles.fieldCard}>
          {fieldMessages.map((text, idx) => (
            <Text key={`${text}-${idx}`} style={styles.fieldText}>
              • {text}
            </Text>
          ))}
        </Card>
      ) : null}

      <SectionHeader title="Restock rows" style={styles.section} />
      {!locationId ? (
        <Text style={styles.empty}>Choose a receiving location to load its restock list.</Text>
      ) : loading ? (
        <Banner type="info" text="Loading restock rows…" />
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>Nothing at or below minimum stock at this location.</Text>
      ) : (
        <>
          <Text style={styles.meta}>
            {selected.size} selected · {formatNumber(total)} row(s) at or below minimum
            {total > rows.length ? ` · showing the first ${MAX_ROWS}` : ''}
          </Text>
          <View style={styles.rowList}>
            {rows.map((row) => {
              const isSelected = selected.has(row.id);
              const isOut = row.stockStatus === 'OUT_OF_STOCK';
              return (
                <Pressable
                  key={row.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isSelected }}
                  onPress={() => toggle(row.id)}
                  disabled={busy || Boolean(key)}
                  style={({ pressed }) => [
                    styles.row,
                    isSelected && styles.rowSelected,
                    pressed && styles.rowPressed,
                  ]}
                >
                  <View style={[styles.checkbox, isSelected && styles.checkboxOn]}>
                    {isSelected ? <Text style={styles.check}>✓</Text> : null}
                  </View>
                  <View style={styles.rowBody}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {row.name}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={2}>
                      {[
                        row.sku ? `SKU ${row.sku}` : null,
                        `${formatNumber(row.availableQuantity)} available`,
                        `minimum ${formatNumber(row.minimumStock)}`,
                        isOut ? 'out of stock' : 'low stock',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </>
      )}

      <Button
        title={
          key
            ? 'Retry draft creation'
            : selected.size === 1
              ? 'Create draft order (1 item)'
              : `Create draft order (${selected.size} items)`
        }
        onPress={submit}
        loading={busy}
        disabled={busy || loading || !supplierId || !locationId || selected.size === 0}
        full
        style={styles.submit}
      />
      <Text style={styles.hint}>
        {key
          ? 'The previous attempt may have landed. Retrying reuses its operation key and the exact rows shown above.'
          : 'Creates one DRAFT purchase order. It is not issued, sent or ordered automatically.'}
      </Text>
    </Screen>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    title: { ...type.h3, color: colors.text, marginBottom: spacing.sm },
    body: { ...type.body, color: colors.textSecondary },
    section: { marginTop: spacing.xl },
    meta: { ...type.caption, color: colors.textSecondary, marginBottom: spacing.md },
    empty: { ...type.body, color: colors.textMuted, textAlign: 'center', paddingVertical: spacing.xl },
    rowList: { gap: spacing.sm },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      backgroundColor: colors.surface,
      padding: spacing.md,
    },
    rowSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
    rowPressed: { opacity: 0.85 },
    checkbox: {
      width: 24,
      height: 24,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    check: { color: colors.textOnPrimary, fontWeight: '800' },
    rowBody: { flex: 1 },
    rowTitle: { ...type.body, color: colors.text, fontWeight: '700' },
    rowMeta: { ...type.caption, color: colors.textMuted, marginTop: 2 },
    fieldCard: { marginBottom: spacing.lg },
    fieldText: { ...type.body, color: colors.danger, marginBottom: 4 },
    submit: { marginTop: spacing.xl },
    hint: { ...type.caption, color: colors.textMuted, textAlign: 'center', marginTop: spacing.md },
  });
