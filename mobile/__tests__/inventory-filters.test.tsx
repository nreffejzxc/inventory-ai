import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import InventoryScreen from '../app/(app)/inventory';
import { inventoryApi, locationsApi } from '../lib/api';
import { useSession } from '../lib/auth';
import { ThemeProvider } from '../lib/theme-context';

/**
 * Regression coverage for the Inventory screen's status filters.
 *
 * The screen has three mutually exclusive row choices: Low, Out and the
 * combined Needs attention view. A status change is a new server query, so the
 * count below the chips is the server's total for that exact filter; the All
 * chip and Clear must remove every status flag rather than leaving a hidden one
 * behind.
 */

let mockRouteParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), setParams: jest.fn() },
  useLocalSearchParams: () => mockRouteParams,
}));

jest.mock('../lib/auth', () => ({
  useSession: jest.fn(),
}));

jest.mock('../hooks/useRefetchOnFocus', () => ({
  __esModule: true,
  default: () => {},
}));

jest.mock('../lib/api', () => ({
  inventoryApi: { list: jest.fn() },
  locationsApi: { list: jest.fn() },
}));

const mockedUseSession = useSession as jest.Mock;
const inventoryList = inventoryApi.list as jest.Mock;
const locationsList = locationsApi.list as jest.Mock;

const wrapper = ({ children }: { children: ReactNode }) => <ThemeProvider>{children}</ThemeProvider>;

/** The server totals this test assigns to each mutually exclusive choice. */
const TOTALS = { all: 12, low: 7, out: 2, needsAttention: 9 };

beforeEach(() => {
  jest.clearAllMocks();
  mockRouteParams = {};
  mockedUseSession.mockReturnValue({
    user: { id: 'u1', name: 'Inventory User', role: 'OWNER' },
    token: 'token-1',
    signOut: jest.fn(),
  });
  locationsList.mockResolvedValue({ items: [], total: 0 });
  inventoryList.mockImplementation(async (_token: string, params: Record<string, unknown> = {}) => {
    const total = params.needsAttention
      ? TOTALS.needsAttention
      : params.lowStock
        ? TOTALS.low
        : params.outOfStock
          ? TOTALS.out
          : TOTALS.all;
    return { items: [], total };
  });
});

const renderScreen = () => render(<InventoryScreen />, { wrapper });

const lastQuery = (): Record<string, unknown> => inventoryList.mock.calls.at(-1)?.[1] ?? {};

describe('Inventory status filters', () => {
  it('keeps Low and Out mutually exclusive and asks for the matching row set', async () => {
    const view = await renderScreen();
    await waitFor(() => expect(inventoryList).toHaveBeenCalled());

    await fireEvent.press(view.getByText('Low stock'));
    await waitFor(() => expect(lastQuery().lowStock).toBe(true));
    expect(lastQuery().outOfStock).toBeUndefined();
    expect(lastQuery().needsAttention).toBeUndefined();
    expect(view.getByText('7 stock rows low on stock')).toBeTruthy();

    // Choosing Out replaces Low rather than sending both flags.
    await fireEvent.press(view.getByText('Out of stock'));
    await waitFor(() => expect(lastQuery().outOfStock).toBe(true));
    expect(lastQuery().lowStock).toBeUndefined();
    expect(lastQuery().needsAttention).toBeUndefined();
    expect(view.getByText('2 stock rows out of stock')).toBeTruthy();

    // Choosing Low from Out replaces the other choice too.
    await fireEvent.press(view.getByText('Low stock'));
    await waitFor(() => expect(lastQuery().lowStock).toBe(true));
    expect(lastQuery().outOfStock).toBeUndefined();
  });

  it('uses the server total for the combined Needs attention choice', async () => {
    const view = await renderScreen();
    await waitFor(() => expect(inventoryList).toHaveBeenCalled());

    await fireEvent.press(view.getByText('Needs attention'));
    await waitFor(() => expect(lastQuery().needsAttention).toBe(true));
    expect(lastQuery().lowStock).toBeUndefined();
    expect(lastQuery().outOfStock).toBeUndefined();
    expect(view.getByText('9 stock rows needing attention')).toBeTruthy();

    // Selecting a single status replaces the combined choice.
    await fireEvent.press(view.getByText('Out of stock'));
    await waitFor(() => expect(lastQuery().outOfStock).toBe(true));
    expect(lastQuery().needsAttention).toBeUndefined();
  });

  it('All and Clear remove every status flag and hide the live count', async () => {
    const view = await renderScreen();
    await waitFor(() => expect(inventoryList).toHaveBeenCalled());

    await fireEvent.press(view.getByText('Low stock'));
    await waitFor(() => expect(lastQuery().lowStock).toBe(true));
    expect(view.getByTestId('inventory-filter-count')).toBeTruthy();

    await fireEvent.press(view.getByText('All'));
    await waitFor(() => expect(lastQuery().lowStock).toBeUndefined());
    expect(lastQuery().outOfStock).toBeUndefined();
    expect(lastQuery().needsAttention).toBeUndefined();
    expect(view.queryByTestId('inventory-filter-count')).toBeNull();

    await fireEvent.press(view.getByText('Needs attention'));
    await waitFor(() => expect(lastQuery().needsAttention).toBe(true));
    await fireEvent.press(view.getByText('Clear'));
    await waitFor(() => expect(lastQuery().needsAttention).toBeUndefined());
    expect(lastQuery().lowStock).toBeUndefined();
    expect(lastQuery().outOfStock).toBeUndefined();
    expect(view.queryByTestId('inventory-filter-count')).toBeNull();
  });

  it('opens with the dashboard needsAttention deep link applied', async () => {
    mockRouteParams = { needsAttention: 'true' };
    const view = await renderScreen();

    await waitFor(() => expect(lastQuery().needsAttention).toBe(true));
    expect(lastQuery().lowStock).toBeUndefined();
    expect(view.getByText('9 stock rows needing attention')).toBeTruthy();
  });
});
