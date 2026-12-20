import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsolePage } from './ConsolePage';

beforeEach(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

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
    expect(screen.getByText('Backend unreachable')).toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/');
  });

  it('renders live values when backend is healthy and refreshes manually', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            application: 'causalchain-api',
            version: '0.1.0',
            timestamp: '2026-12-20T06:00:00Z',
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
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Healthy', { selector: '[data-status="healthy"]' })).toBeInTheDocument();
    });
    expect(screen.getByText('causalchain-api')).toBeInTheDocument();
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
    expect(screen.getByText('2.4 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it('displays degraded banner and unhealthy error code when Redis fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            application: 'causalchain-api',
            version: '0.1.0',
            timestamp: '2026-12-20T06:01:00Z',
            ready: false,
            status: 'not_ready',
            uptime_seconds: 185,
            dependencies: {
              postgres: { status: 'healthy', latency_ms: 2.1 },
              redis: { status: 'unhealthy', error: 'unavailable' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Degraded')).toBeInTheDocument();
    });
    expect(screen.getByText(/Redis \(unavailable\)/i)).toBeInTheDocument();
  });
});
