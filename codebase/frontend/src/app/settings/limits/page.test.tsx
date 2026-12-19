import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LimitsSettingsPage from './page';
import * as usageApi from '../../../lib/api/usage';
import * as providersApi from '../../../lib/api/providers';

jest.mock('../../../lib/api/usage');
jest.mock('../../../lib/api/providers');

describe('LimitsSettingsPage', () => {
  const mockLimits: usageApi.UserLimits = {
    dailyJobCap: 30,
    monthlyJobCap: 300,
    maxCostPerProjectUsd: 15.0,
    blockPaidProviders: true,
    allowedProviders: ['wan', 'mock'],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (usageApi.fetchUserLimits as jest.Mock).mockResolvedValue(mockLimits);
    (usageApi.updateUserLimits as jest.Mock).mockResolvedValue(mockLimits);
    (providersApi.fetchProviders as jest.Mock).mockResolvedValue([
      { providerId: 'nvidia-cosmos', displayName: 'NVIDIA (Cosmos3 Nano)' },
      { providerId: 'wan', displayName: 'Alibaba Model Studio (Wan)' },
      { providerId: 'huggingface', displayName: 'Hugging Face' },
    ]);
  });

  it('renders limit settings form with preloaded values and full catalog providers', async () => {
    render(<LimitsSettingsPage />);

    expect(screen.getByText(/Loading limit settings/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Generation Limits & Safety/i })).toBeInTheDocument();
    });

    const dailyInput = screen.getByLabelText(/Daily Job Cap/i) as HTMLInputElement;
    expect(dailyInput.value).toBe('30');

    const monthlyInput = screen.getByLabelText(/Monthly Job Cap/i) as HTMLInputElement;
    expect(monthlyInput.value).toBe('300');

    const maxCostInput = screen.getByLabelText(/Max Cost Per Project/i) as HTMLInputElement;
    expect(maxCostInput.value).toBe('15');

    expect(screen.getByRole('button', { name: /NVIDIA \(Cosmos3 Nano\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hugging Face/i })).toBeInTheDocument();
  });

  it('updates limits when submitted without Mongoose metadata fields', async () => {
    (usageApi.fetchUserLimits as jest.Mock).mockResolvedValueOnce({
      _id: 'mongo-id-1',
      userId: 'user-1',
      __v: 0,
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
      ...mockLimits,
    });
    render(<LimitsSettingsPage />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Generation Limits & Safety/i })).toBeInTheDocument();
    });

    const dailyInput = screen.getByLabelText(/Daily Job Cap/i);
    fireEvent.change(dailyInput, { target: { value: '45' } });

    const submitBtn = screen.getByRole('button', { name: /Save Limit Settings/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(usageApi.updateUserLimits).toHaveBeenCalledWith({
        dailyJobCap: 45,
        monthlyJobCap: 300,
        maxCostPerProjectUsd: 15.0,
        blockPaidProviders: true,
        allowedProviders: ['wan', 'mock'],
      });
      expect(screen.getByText(/Safety limits updated successfully/i)).toBeInTheDocument();
    });
  });
});
