import { act, render, screen, waitFor } from '@testing-library/react';
import GoogleCallbackPage from '@/app/dashboard/appointments/google-callback/page';
import { apiClient } from '@/lib/api';

const push = jest.fn();
let params = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));
jest.mock('@/lib/api', () => ({ apiClient: { exchangeGoogleCalendarCode: jest.fn() } }));

const exchange = apiClient.exchangeGoogleCalendarCode as jest.Mock;

describe('Google Calendar callback page', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    push.mockReset();
    exchange.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('sends the code and state to the server and lands on the path the server returns, never on the state', async () => {
    params = new URLSearchParams({ code: 'code-1', state: 'https://evil.example' });
    exchange.mockResolvedValue({ success: true, redirect: '/dashboard/patients' });
    render(<GoogleCallbackPage />);

    await screen.findByText('Google Calendar connected successfully!');
    expect(exchange).toHaveBeenCalledWith('code-1', 'https://evil.example');
    act(() => jest.advanceTimersByTime(2000));
    expect(push).toHaveBeenCalledWith('/dashboard/patients');
    expect(push).not.toHaveBeenCalledWith('https://evil.example');
  });

  it('falls back to the appointments page when the server names no destination', async () => {
    params = new URLSearchParams({ code: 'code-2', state: 'nonce' });
    exchange.mockResolvedValue({ success: true });
    render(<GoogleCallbackPage />);

    await screen.findByText('Google Calendar connected successfully!');
    act(() => jest.advanceTimersByTime(2000));
    expect(push).toHaveBeenCalledWith('/dashboard/appointments');
  });

  it('shows the server error and goes back to appointments when the state is rejected', async () => {
    params = new URLSearchParams({ code: 'code-3', state: 'forged' });
    exchange.mockRejectedValue({ body: { message: 'The Google Calendar connection expired or was not started here.' } });
    render(<GoogleCallbackPage />);

    await waitFor(() => expect(screen.getByText(/expired or was not started here/)).toBeTruthy());
    act(() => jest.advanceTimersByTime(5000));
    expect(push).toHaveBeenCalledWith('/dashboard/appointments');
  });
});
