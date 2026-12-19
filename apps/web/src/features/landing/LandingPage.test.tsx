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
  it('renders hero copy, working navigation, and SVG fallback when WebGL is unavailable', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'CAUSALCHAIN' })).toBeInTheDocument();
    expect(screen.getByText('Every failure leaves a trail.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How it works' })).toHaveAttribute(
      'href',
      '#how-it-works',
    );
    expect(screen.getAllByRole('link', { name: 'Open Live Console' })).toHaveLength(2);
    // jsdom has no WebGL context, so the accessible SVG fallback must render immediately.
    expect(screen.getByTestId('pax-fallback')).toBeInTheDocument();
  });

  it('cycles PAX emotional states via keyboard-accessible controls', async () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );

    const curiousBtn = screen.getByRole('button', { name: 'Curious' });
    const surprisedBtn = screen.getByRole('button', { name: 'Surprised' });

    fireEvent.click(curiousBtn);
    expect(curiousBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('img', { name: /curious state/i })).toBeInTheDocument();

    fireEvent.click(surprisedBtn);
    expect(surprisedBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('img', { name: /surprised state/i })).toBeInTheDocument();
  });
});
