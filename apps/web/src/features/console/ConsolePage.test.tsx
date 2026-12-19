import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsolePage } from './ConsolePage';

afterEach(() => {
  vi.restoreAllMocks();
});

function renderConsole() {
  return render(
    <MemoryRouter initialEntries={['/console']}>
      <ConsolePage />
    </MemoryRouter>,
  );
}

describe('ConsolePage', () => {
  it('shows honest disconnected state and Unavailable fields when backend is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Disconnected')).toBeInTheDocument();
    });
    expect(screen.getByText('Awaiting backend connection')).toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(5);
    expect(screen.getByRole('link', { name: 'Back to overview' })).toHaveAttribute('href', '/');
  });

  it('renders exact values returned by /api/v1/system/status when connected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          application: 'causalchain-api',
          version: '0.1.0',
          timestamp: '2026-12-20T00:05:00Z',
          ready: true,
          status: 'ready',
          uptime_seconds: 125,
          dependencies: {
            postgres: { status: 'healthy', latency_ms: 2.4 },
            redis: { status: 'healthy', latency_ms: 0.9 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Backend connected · Ready')).toBeInTheDocument();
    });
    expect(screen.getByText('causalchain-api')).toBeInTheDocument();
    expect(screen.getByText('0.1.0')).toBeInTheDocument();
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
    expect(screen.getByText('2.4 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
