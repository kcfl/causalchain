import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LandingPage } from './LandingPage';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

describe('LandingPage', () => {
  it('renders clean hero copy, no developer state buttons, and SVG fallback without WebGL', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'CAUSALCHAIN' })).toBeInTheDocument();
    expect(screen.getByText('Every failure leaves a trail.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open Live Console' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole('link', { name: 'How it works' })).toHaveLength(2);
    expect(screen.getByText(/Illustrative journey — not live shipments/i)).toBeInTheDocument();
    expect(screen.getByText(/Live health console \(available now\)/i)).toBeInTheDocument();

    // Developer emotion toggle bar must stay removed from the public hero.
    expect(screen.queryByText('PAX state')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Idle' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Phase 3A/i)).not.toBeInTheDocument();

    // jsdom has no WebGL context, so the original SVG fallback renders immediately.
    expect(screen.getByTestId('pax-fallback')).toBeInTheDocument();
  });

  it('cycles PAX reactions on keyboard/click activation without visible dev controls', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );

    const paxBtn = screen.getByRole('button', { name: /Interact with PAX/i });
    const stage = screen.getByTestId('pax-stage');
    expect(stage).toHaveAttribute('data-pax-emotion', 'idle');

    fireEvent.click(paxBtn);
    expect(stage).toHaveAttribute('data-pax-emotion', 'curious');

    fireEvent.click(paxBtn);
    expect(stage).toHaveAttribute('data-pax-emotion', 'surprised');
  });
});
