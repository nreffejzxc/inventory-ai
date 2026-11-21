import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { readAsStringAsync } from 'expo-file-system/legacy';
import { StyleSheet, Text, View } from 'react-native';

import AccessDenied from '../../../components/AccessDenied';
import Banner from '../../../components/Banner';
import Button from '../../../components/Button';
import Card from '../../../components/Card';
import Screen from '../../../components/Screen';
import { productsApi } from '../../../lib/api';
import { useSession } from '../../../lib/auth';
import { ApiError } from '../../../lib/client';
import { alert } from '../../../lib/confirm';
import { errorRequestId } from '../../../lib/errors';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { canImportProducts } from '../../../lib/permissions';
import { spacing, type } from '../../../lib/theme';
import type { Palette } from '../../../lib/theme';
import { useTheme } from '../../../lib/theme-context';

const MAX_CSV_BYTES = 512 * 1024;

interface PreviewSummary {
  totalRows: number;
  validRows: number;
  productCount: number;
  openingStockRows: number;
  openingStockUnits: number;
}

interface Preview {
  valid: boolean;
  fileName: string;
  summary: PreviewSummary;
  errors: { line: number; field?: string | null; message: string }[];
}

function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'IMPORT_PARTIAL') {
      return 'Part of this file was applied. Keep the same file selected and press Import again to finish it.';
    }
    if (err.code === 'IMPORT_VALIDATION_FAILED') {
      return 'The file has errors. Nothing was written — fix the listed rows and choose the file again.';
    }
    return err.message;
  }
  return 'The file could not be read.';
}

/**
 * FW-01 mobile entry point. The server is the validator: this screen reads a
 * bounded CSV, asks for a dry run, then shows the summary/row errors before an
 * OWNER or ADMIN can apply it. The same Idempotency-Key is reused for a retry
 * of the same selected file, so a timeout cannot create a second catalogue.
 */
export default function ProductImportScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { token, user } = useSession();
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errors, setErrors] = useState<{ field: string; message: string }[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState<string | null>(null);

  if (!canImportProducts(user)) {
    return <AccessDenied message="Only owners and admins can import products." />;
  }

  const reset = () => {
    setPreview(null);
    setErrors([]);
    setMessage(null);
    setRequestId(null);
    setKey(null);
  };

  async function validate(nextFile: { name: string; csv: string }) {
    setBusy(true);
    reset();
    try {
      const res = (await productsApi.importProducts(token as string, {
        fileName: nextFile.name,
        csv: nextFile.csv,
        dryRun: true,
      })) as unknown as Preview;
      setPreview(res);
      if (!res.valid) {
        setErrors(res.errors.map((e) => ({ field: `Line ${e.line}${e.field ? ` · ${e.field}` : ''}`, message: e.message })));
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setRequestId(errorRequestId(err));
      }
      setMessage(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function pick() {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/csv'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      if (typeof asset.size === 'number' && asset.size > MAX_CSV_BYTES) {
        setFile(null);
        setPreview(null);
        setMessage('The file is larger than 512 KiB. Split it into smaller imports.');
        return;
      }
      setBusy(true);
      const csv = await readAsStringAsync(asset.uri);
      setBusy(false);
      if (utf8Bytes(csv) > MAX_CSV_BYTES) {
        setFile(null);
        setPreview(null);
        setMessage('The file is larger than 512 KiB. Split it into smaller imports.');
        return;
      }
      const next = { name: asset.name || 'products.csv', csv };
      setFile(next);
      await validate(next);
    } catch (err) {
      setBusy(false);
      setMessage(messageFor(err));
    }
  }

  async function apply() {
    if (!file || !preview?.valid || busy) return;
    const operationKey = key ?? newIdempotencyKey();
    setKey(operationKey);
    setBusy(true);
    setMessage(null);
    setRequestId(null);
    try {
      const res = await productsApi.importProducts(
        token as string,
        { fileName: file.name, csv: file.csv, dryRun: false },
        operationKey,
      );
      setKey(null);
      await alert(
        'Import complete',
        `${res.createdCount} product(s) created; ${res.openingStockCount} opening-stock movement(s) recorded.`,
      );
      router.replace('/products');
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setRequestId(errorRequestId(err));
      }
      setMessage(messageFor(err));
      // A definite refusal is a new attempt next time; an ambiguous answer keeps
      // the key so the same file resumes instead of creating a second catalogue.
      if (
        err instanceof ApiError &&
        err.code !== 'IMPORT_PARTIAL' &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408
      ) {
        setKey(null);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen scroll>
      <Card>
        <Text style={styles.title}>Bulk catalogue import</Text>
        <Text style={styles.body}>
          Choose a CSV with at least <Text style={styles.code}>name</Text> and{' '}
          <Text style={styles.code}>currency</Text>. Optional columns: sku, barcode, brand, description,
          specifications, category, unit, costPrice, sellingPrice, minimumStock, openingLocation,
          openingQuantity, imageUrl.
        </Text>
        <Text style={styles.body}>
          The server validates the whole file first. Nothing is written until the preview is valid.
        </Text>
      </Card>

      <Banner type="error" text={message} requestId={requestId} />

      <Button
        title={file ? 'Choose a different CSV' : 'Choose CSV file'}
        icon="document"
        variant="secondary"
        onPress={pick}
        loading={busy && !preview}
        disabled={busy}
        full
      />

      {file ? (
        <Card style={styles.fileCard}>
          <Text style={styles.fileName} numberOfLines={2}>
            {file.name}
          </Text>
          <Text style={styles.meta}>{preview ? `${preview.summary.totalRows} data row(s)` : 'Checking file…'}</Text>
        </Card>
      ) : null}

      {preview?.valid ? (
        <Card style={styles.summaryCard}>
          <Text style={styles.title}>Ready to import</Text>
          <Text style={styles.body}>
            {preview.summary.productCount} product(s) will be created;{' '}
            {preview.summary.openingStockRows} opening-stock movement(s) covering{' '}
            {preview.summary.openingStockUnits} unit(s).
          </Text>
          <Button title="Import products" onPress={apply} loading={busy} disabled={busy} full />
          <Text style={styles.hint}>
            This creates products and opening stock only. It does not issue, send or change any purchase order.
          </Text>
        </Card>
      ) : null}

      {errors.length > 0 ? (
        <View style={styles.errorList}>
          <Text style={styles.title}>Rows to fix</Text>
          {errors.slice(0, 40).map((e, idx) => (
            <View key={`${e.field}-${idx}`} style={styles.errorRow}>
              <Text style={styles.errorField}>{e.field}</Text>
              <Text style={styles.errorMessage}>{e.message}</Text>
            </View>
          ))}
          {errors.length > 40 ? <Text style={styles.hint}>Showing the first 40 problems.</Text> : null}
        </View>
      ) : null}
    </Screen>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    title: { ...type.h3, color: colors.text, marginBottom: spacing.sm },
    body: { ...type.body, color: colors.textSecondary, marginBottom: spacing.sm },
    code: { fontFamily: 'monospace', color: colors.text },
    fileCard: { marginTop: spacing.lg },
    fileName: { ...type.body, color: colors.text, fontWeight: '700' },
    meta: { ...type.caption, color: colors.textMuted, marginTop: 4 },
    summaryCard: { marginTop: spacing.lg },
    hint: { ...type.caption, color: colors.textMuted, textAlign: 'center', marginTop: spacing.md },
    errorList: { marginTop: spacing.xl },
    errorRow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, paddingVertical: spacing.sm },
    errorField: { ...type.caption, color: colors.danger, fontWeight: '700' },
    errorMessage: { ...type.body, color: colors.text },
  });
