import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackingPage } from './TrackingPage';

beforeEach(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderTracking(initialEntry = '/track') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/track" element={<TrackingPage />} />
        <Route path="/track/:trackingId" element={<TrackingPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TrackingPage', () => {
  it('renders idle empty state with navigation links and validates invalid input client-side', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderTracking('/track');

    expect(screen.getByRole('heading', { level: 1, name: 'Track a shipment.' })).toBeInTheDocument();
    expect(screen.getByText('Enter a tracking ID to begin')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('link', { name: 'Live Console' })[0]).toHaveAttribute(
      'href',
      '/console',
    );

    const input = screen.getByLabelText('Tracking ID');
    fireEvent.change(input, { target: { value: 'invalid id!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Track' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/3–64 uppercase letters/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders 202 PROCESSING state cleanly without fabricating events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ tracking_id: 'CC-PEND-001', status: 'PROCESSING' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    renderTracking('/track/CC-PEND-001');

    await waitFor(() => {
      expect(screen.getByText(/Initial projection pending/i)).toBeInTheDocument();
    });
    expect(screen.getByText('PROCESSING')).toBeInTheDocument();
    expect(screen.queryByTestId('tracking-timeline')).not.toBeInTheDocument();
  });

  it('renders 200 tracking details and chronological timeline with distinct timestamps', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            tracking_id: 'CC-DEMO-001',
            origin_facility: 'DEL',
            destination_facility: 'MAA',
            current_status: 'IN_TRANSIT',
            current_facility: 'BLR',
            last_sequence: 2,
            last_event_at: '2026-12-20T10:00:00Z',
            last_projected_at: '2026-12-20T10:00:02Z',
            events: [
              {
                event_id: 'e2',
                sequence: 2,
                event_type: 'IN_TRANSIT',
                facility_id: 'BLR',
                occurred_at: '2026-12-20T10:00:00Z',
                ingested_at: '2026-12-20T10:00:01Z',
                projected_at: '2026-12-20T10:00:02Z',
              },
              {
                event_id: 'e1',
                sequence: 1,
                event_type: 'SHIPMENT_CREATED',
                facility_id: 'DEL',
                occurred_at: '2026-12-20T08:00:00Z',
                projected_at: '2026-12-20T08:00:01Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    renderTracking('/track/CC-DEMO-001');

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'CC-DEMO-001' })).toBeInTheDocument();
    });
    expect(screen.getByText('DEL → MAA')).toBeInTheDocument();
    expect(screen.getByText('Ingested')).toBeInTheDocument();

    const items = screen.getByTestId('tracking-timeline').querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAttribute('data-sequence', '1');
    expect(items[1]).toHaveAttribute('data-sequence', '2');
    expect(items[1]).toHaveAttribute('data-latest', 'true');
  });

  it('shows 404 not found and 503 unavailable states honestly', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Shipment not found.', error_code: 'NOT_FOUND' }), {
          status: 404,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = renderTracking('/track/CC-MISS-001');
    await waitFor(() => {
      expect(screen.getByText(/not found/i, { selector: 'h2' })).toBeInTheDocument();
    });
    unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: 'Database down.', error_code: 'DATABASE_UNAVAILABLE' }),
          { status: 503 },
        ),
      ),
    );
    renderTracking('/track/CC-DOWN-001');
    await waitFor(() => {
      expect(screen.getByText('Tracking data temporarily unavailable')).toBeInTheDocument();
    });
  });
});
