/**
 * The scanner result is a product read too. STAFF may scan and see the catalog
 * and selling price, but the recorded cost is an OWNER/ADMIN/MANAGER field.
 *
 * The camera is the only native boundary mocked here; the screen, permissions
 * mirror and money formatting are the real ones. A role that cannot see cost
 * must not see even an empty "Cost price" row.
 */

import { act, render, waitFor } from '@testing-library/react-native';

import { inventoryApi, productsApi } from '../lib/api';
import { useSession } from '../lib/auth';
import { ROLES } from '../lib/permissions';
import { ThemeProvider } from '../lib/theme-context';

import ScanScreen from '../app/(app)/scan';

const mockCameraState: { onScan: ((event: { data: string; type: string }) => void) | null } = {
  onScan: null,
};

jest.mock('expo-camera', () => ({
  CameraView: (props: { onBarcodeScanned?: (event: { data: string; type: string }) => void }) => {
    mockCameraState.onScan = props.onBarcodeScanned ?? null;
    return null;
  },
  useCameraPermissions: () => [{ granted: true }, jest.fn(), jest.fn()],
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useFocusEffect: () => undefined,
}));

jest.mock('../lib/auth', () => ({
  useSession: jest.fn(),
  isSessionError: () => false,
}));

jest.mock('../lib/api', () => ({
  productsApi: { barcode: jest.fn() },
  inventoryApi: { list: jest.fn() },
}));

const mockedUseSession = useSession as jest.Mock;
const barcode = productsApi.barcode as jest.Mock;
const inventoryList = inventoryApi.list as jest.Mock;

const PRODUCT = {
  id: 'p-scan',
  name: 'Scanned Widget',
  sku: 'SCAN-1',
  barcode: '1234567890128',
  status: 'ACTIVE',
  unit: 'pc',
  costPrice: 4.5,
  sellingPrice: 10,
  currency: 'PHP',
  minimumStock: 1,
};

function signInAs(role: string): void {
  mockedUseSession.mockReturnValue({
    user: { id: 'u1', name: 'Test User', role },
    token: 'token-1',
    signOut: jest.fn(),
  });
}

async function scanProduct() {
  const view = await render(
    <ThemeProvider>
      <ScanScreen />
    </ThemeProvider>
  );
  await waitFor(() => expect(mockCameraState.onScan).not.toBeNull());
  await act(async () => {
    mockCameraState.onScan?.({ data: PRODUCT.barcode, type: 'ean13' });
    await Promise.resolve();
  });
  await waitFor(() => expect(view.getByText(PRODUCT.name)).toBeTruthy());
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCameraState.onScan = null;
  barcode.mockResolvedValue(PRODUCT);
  inventoryList.mockResolvedValue({ items: [], total: 0 });
});

describe('scanner result cost visibility', () => {
  it('omits the Cost price field for STAFF but keeps the selling price', async () => {
    signInAs(ROLES.STAFF);

    const view = await scanProduct();

    expect(view.queryByText('Cost price')).toBeNull();
    expect(view.getByText('Selling price')).toBeTruthy();
  });

  it('shows Cost price to MANAGER', async () => {
    signInAs(ROLES.MANAGER);

    const view = await scanProduct();

    expect(view.getByText('Cost price')).toBeTruthy();
  });
});
