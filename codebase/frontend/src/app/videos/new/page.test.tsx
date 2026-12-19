import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VideoCreationWizardPage from './page';
import * as projectsApi from '../../../lib/api/projects';
import * as providersApi from '../../../lib/api/providers';
import * as connectionsApi from '../../../lib/api/provider-connections';

jest.mock('../../../lib/api/projects');
jest.mock('../../../lib/api/providers');
jest.mock('../../../lib/api/provider-connections');
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

describe('VideoCreationWizardPage', () => {
  const mockProviders = [
    {
      providerId: 'runway',
      displayName: 'Runway',
      billingClassification: 'user_managed',
    },
    {
      providerId: 'bytedance-seedance',
      displayName: 'ByteDance Volcengine (Seedance)',
      billingClassification: 'paid',
    },
  ];

  const mockConnections = [
    {
      id: 'conn-runway-1',
      providerId: 'runway',
      displayName: 'My Runway Key',
      maskedKey: 'rw-****1234',
      isEnabled: true,
    },
  ];

  const mockModels = [
    {
      providerId: 'runway',
      modelId: 'gen4_turbo',
      displayName: 'Gen-4 Turbo',
      minDurationSeconds: 5,
      maxDurationSeconds: 10,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    (providersApi.fetchProviders as jest.Mock).mockResolvedValue(mockProviders);
    (providersApi.fetchProviderModels as jest.Mock).mockResolvedValue(mockModels);
    (connectionsApi.fetchProviderConnections as jest.Mock).mockResolvedValue(mockConnections);
  });

  it('renders step 1 with prompt and style selection', async () => {
    render(<VideoCreationWizardPage />);

    await waitFor(() => {
      expect(screen.getByText(/Create New AI Video/i)).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText(/Describe your story or video in detail/i),
      ).toBeInTheDocument();
      expect(screen.getByText('Cinematic')).toBeInTheDocument();
    });
  });

  it('shows only connected BYOK providers in Step 3 and submits project with selected key', async () => {
    (projectsApi.createProject as jest.Mock).mockResolvedValue({
      id: 'proj-123',
      title: 'Deep Ocean',
    });
    (projectsApi.generateProjectScript as jest.Mock).mockResolvedValue({
      id: 'proj-123',
      status: 'awaiting_approval',
    });

    render(<VideoCreationWizardPage />);

    await waitFor(() => {
      expect(screen.getByText(/Create New AI Video/i)).toBeInTheDocument();
    });

    // Step 1
    fireEvent.change(
      screen.getByPlaceholderText(/Describe your story or video in detail/i),
      { target: { value: 'Exploring hydrothermal vents in the Mariana Trench' } },
    );
    fireEvent.click(screen.getByText('Continue →'));

    // Step 2
    await waitFor(() => {
      expect(screen.getByText('Target Duration')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Continue →'));

    // Step 3: only Runway (connected) should appear, NOT ByteDance (unconnected)
    await waitFor(() => {
      expect(screen.getByText(/Video Generation Provider/i)).toBeInTheDocument();
    });
    expect(
      screen.getByRole('option', { name: /^Runway \(user managed\)$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: /ByteDance Volcengine/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: /My Runway Key/i })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Continue →'));

    // Step 4
    await waitFor(() => {
      expect(screen.getByText('Configuration Summary')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Generate Video Script/i }));

    await waitFor(() => {
      expect(projectsApi.createProject).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'Exploring hydrothermal vents in the Mariana Trench',
          providerId: 'runway',
          providerConnectionId: 'conn-runway-1',
        }),
      );
      expect(projectsApi.generateProjectScript).toHaveBeenCalledWith('proj-123');
      expect(mockPush).toHaveBeenCalledWith('/videos/proj-123/edit-script');
    });
  });

  it('shows connect-key callout and disables Continue when no BYOK keys are connected', async () => {
    (connectionsApi.fetchProviderConnections as jest.Mock).mockResolvedValueOnce([]);

    render(<VideoCreationWizardPage />);

    await waitFor(() => {
      expect(screen.getByText(/Create New AI Video/i)).toBeInTheDocument();
    });

    fireEvent.change(
      screen.getByPlaceholderText(/Describe your story or video in detail/i),
      { target: { value: 'A mountain timelapse' } },
    );
    fireEvent.click(screen.getByText('Continue →'));
    await waitFor(() => {
      expect(screen.getByText('Target Duration')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Continue →'));

    await waitFor(() => {
      expect(screen.getByText(/No BYOK provider keys connected yet/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /\+ Connect API Provider Key/i })).toHaveAttribute(
      'href',
      '/settings/providers',
    );
    expect(screen.getByText('Continue →')).toBeDisabled();
  });

  it('supports 5s, 8s, 15s presets and custom target duration', async () => {
    (projectsApi.createProject as jest.Mock).mockResolvedValue({
      id: 'proj-custom',
      title: 'Quick Reel',
    });
    (projectsApi.generateProjectScript as jest.Mock).mockResolvedValue({
      id: 'proj-custom',
      status: 'awaiting_approval',
    });

    render(<VideoCreationWizardPage />);
    await waitFor(() => {
      expect(screen.getByText(/Create New AI Video/i)).toBeInTheDocument();
    });

    fireEvent.change(
      screen.getByPlaceholderText(/Describe your story or video in detail/i),
      { target: { value: 'Quick product reveal animation' } },
    );
    fireEvent.click(screen.getByText('Continue →'));

    await waitFor(() => {
      expect(screen.getByText('5s')).toBeInTheDocument();
      expect(screen.getByText('8s')).toBeInTheDocument();
      expect(screen.getByText('15s')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Custom'));
    const customInput = screen.getByLabelText(/Custom Duration/i);
    fireEvent.change(customInput, { target: { value: '12' } });
    fireEvent.click(screen.getByText('Continue →'));

    await waitFor(() => {
      expect(screen.getByText(/Video Generation Provider/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Continue →'));

    await waitFor(() => {
      expect(screen.getByText(/12 seconds/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Generate Video Script/i }));

    await waitFor(() => {
      expect(projectsApi.createProject).toHaveBeenCalledWith(
        expect.objectContaining({ targetDurationSeconds: 12 }),
      );
    });
  });
});
