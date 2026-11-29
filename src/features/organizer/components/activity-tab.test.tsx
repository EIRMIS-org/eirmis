// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRole, type EventAuditPage } from '@/lib/api';
import { qk } from '@/lib/api/query-keys';
import { server } from '@/mocks/server';
import { resetMockOrganizerState } from '@/mocks/handlers';
import { ActivityTab } from './activity-tab';

const EVENT = '55555555-5555-5555-5555-555555555555';
const OTHER = '55555555-5555-5555-5555-555555555599';
const endpoint = '*/rest/v1/rpc/list_event_audit_entries';
const page = (action: string, more = false): EventAuditPage => ({
  entries: [{ id: '26100000-0000-0000-0000-000000000001', actor_type: 'system',
    action, entity_type: 'event', entity_id: EVENT, created_at: '2026-11-01T00:00:00Z' }],
  next_cursor: more ? { created_at: '2026-11-01T00:00:00Z', id: '26100000-0000-0000-0000-000000000001' } : null,
});
function setup(initialEvent = EVENT) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (eventId: string) => <QueryClientProvider client={client}><ActivityTab eventId={eventId} /></QueryClientProvider>;
  const view = render(tree(initialEvent));
  return { client, switchEvent: (id: string) => view.rerender(tree(id)) };
}
beforeAll(() => server.listen());
beforeEach(() => { setRole('organizer'); resetMockOrganizerState(); });
afterEach(() => { cleanup(); server.resetHandlers(); resetMockOrganizerState(); setRole('organizer'); vi.useRealTimers(); });
afterAll(() => server.close());

describe('Activity audit feed', () => {
  it('loads event-scoped pages without fetching membership or broad audit feeds', async () => {
    const requests: Record<string, unknown>[] = [];
    const broad = vi.fn(() => HttpResponse.json([]));
    server.use(http.get('*/rest/v1/audit_log_entries', broad),
      ...['invitations', 'attendees', 'headcount_increase_requests', 'reminder_schedules', 'invitation_designs', 'checkin_assignments']
        .map((table) => http.get(`*/rest/v1/${table}`, broad)),
      http.post(endpoint, async ({ request }) => {
        const body = await request.json() as Record<string, unknown>;
        requests.push(body);
        const next = body.p_before_id != null;
        const data = page(next ? 'second.page' : 'first.page', !next);
        if (next) data.entries[0].id = '26100000-0000-0000-0000-000000000002';
        return HttpResponse.json(data);
      }));
    setup();
    expect(screen.getByLabelText('Loading audit log entries')).toBeInTheDocument();
    await screen.findByText('first.page');
    await userEvent.click(screen.getByRole('button', { name: 'Load more activity' }));
    await screen.findByText('second.page');
    expect(screen.getByText('first.page')).toBeInTheDocument();
    expect(requests).toEqual([
      { p_event_id: EVENT, p_limit: 50 },
      { p_event_id: EVENT, p_limit: 50, p_before_created_at: '2026-11-01T00:00:00Z', p_before_id: '26100000-0000-0000-0000-000000000001' },
    ]);
    expect(broad).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Load more activity' })).not.toBeInTheDocument();
  });

  it('retries initial errors and renders empty history', async () => {
    let fail = true;
    server.use(http.post(endpoint, () => fail
      ? HttpResponse.json({ message: 'Unavailable' }, { status: 500 })
      : HttpResponse.json({ entries: [], next_cursor: null })));
    setup();
    await screen.findByText('Unable to load audit log entries.');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('No audit log entries recorded yet');
  });

  it('evicts previous event data and starts a fresh first page on return', async () => {
    const requests: string[] = [];
    server.use(http.post(endpoint, async ({ request }) => {
      const body = await request.json() as { p_event_id: string };
      requests.push(body.p_event_id);
      return HttpResponse.json(page(body.p_event_id === EVENT ? 'event.a' : 'event.b'));
    }));
    const view = setup();
    await screen.findByText('event.a');
    view.switchEvent(OTHER);
    expect(screen.queryByText('event.a')).not.toBeInTheDocument();
    await screen.findByText('event.b');
    await waitFor(() => expect(view.client.getQueryData(qk.eventAudit(EVENT, 50))).toBeUndefined());
    view.switchEvent(EVENT);
    expect(screen.queryByText('event.b')).not.toBeInTheDocument();
    await screen.findByText('event.a');
    expect(requests).toEqual([EVENT, OTHER, EVENT]);
  });

  it('ignores and aborts an old in-flight event request', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let oldSignal: AbortSignal | undefined;
    server.use(http.post(endpoint, async ({ request }) => {
      const body = await request.json() as { p_event_id: string };
      if (body.p_event_id === EVENT) { oldSignal = request.signal; await pending; }
      return HttpResponse.json(page(body.p_event_id === EVENT ? 'stale.a' : 'current.b'));
    }));
    const view = setup();
    try {
      await waitFor(() => expect(oldSignal).toBeDefined());
      view.switchEvent(OTHER);
      await screen.findByText('current.b');
      expect(oldSignal?.aborted).toBe(true);
    } finally { await act(async () => release()); }
    expect(screen.queryByText('stale.a')).not.toBeInTheDocument();
  });

  it('retains valid rows on refresh failure and retries', async () => {
    let fail = false;
    server.use(http.post(endpoint, () => fail
      ? HttpResponse.json({ message: 'Unavailable' }, { status: 500 }) : HttpResponse.json(page('valid.history'))));
    const view = setup();
    await screen.findByText('valid.history');
    fail = true;
    await act(async () => { await view.client.invalidateQueries({ queryKey: qk.eventAuditPrefix() }); });
    await screen.findByText('Unable to refresh audit history. Previously loaded entries are still shown.');
    expect(screen.getByText('valid.history')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Previously loaded entries/)).not.toBeInTheDocument());
  });

  it('preserves loaded rows after a later-page failure and retries that cursor', async () => {
    let fail = true;
    const cursors: unknown[] = [];
    server.use(http.post(endpoint, async ({ request }) => {
      const body = await request.json() as { p_before_id?: string };
      cursors.push(body.p_before_id);
      if (!body.p_before_id) return HttpResponse.json(page('first.valid', true));
      if (fail) return HttpResponse.json({ message: 'Unavailable' }, { status: 500 });
      const data = page('second.valid');
      data.entries[0].id = '26100000-0000-0000-0000-000000000002';
      return HttpResponse.json(data);
    }));
    setup();
    await screen.findByText('first.valid');
    await userEvent.click(screen.getByRole('button', { name: 'Load more activity' }));
    await screen.findByText('Unable to load more audit entries. Previously loaded entries are still shown.');
    expect(screen.getByText('first.valid')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('second.valid');
    expect(screen.getAllByText('first.valid')).toHaveLength(1);
    expect(cursors).toEqual([undefined, page('', true).next_cursor!.id, page('', true).next_cursor!.id]);
  });

  it.each(['', 'invalid'])('shows an invalid-event state on initial mount for "%s"', async (eventId) => {
    const request = vi.fn(() => HttpResponse.json(page('valid')));
    server.use(http.post(endpoint, request));
    setup(eventId);
    expect(screen.getByRole('alert')).toHaveTextContent('Select a valid event');
    expect(screen.queryByLabelText('Loading audit log entries')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Loading email logs')).not.toBeInTheDocument();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['', 'invalid'])('replaces old history with an invalid-event state for "%s"', async (eventId) => {
    const request = vi.fn(() => HttpResponse.json(page('valid')));
    server.use(http.post(endpoint, request));
    const view = setup();
    await screen.findByText('valid');
    view.switchEvent(eventId);
    expect(screen.getByRole('alert')).toHaveTextContent('Select a valid event');
    expect(screen.queryByLabelText('Loading audit log entries')).not.toBeInTheDocument();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('valid')).not.toBeInTheDocument();
  });

  it('polls every 30 seconds using the active event', async () => {
    const requests: string[] = [];
    server.use(http.post(endpoint, async ({ request }) => {
      requests.push((await request.json() as { p_event_id: string }).p_event_id);
      return HttpResponse.json(page('polled.history'));
    }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const view = setup();
    await screen.findByText('polled.history');
    view.switchEvent(OTHER);
    await waitFor(() => expect(requests).toEqual([EVENT, OTHER]));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await waitFor(() => expect(requests).toEqual([EVENT, OTHER, OTHER]));
  });
});

describe('Activity email delivery logs', () => {
  it('shows loading then renders delivery rows', async () => {
    setup();
    expect(screen.getByLabelText('Loading email logs')).toBeInTheDocument();
    const recipient = await screen.findByText('guest@example.com');
    const row = within(recipient.closest('tr')!);
    expect(row.getByText('rsvp_confirmation')).toBeInTheDocument();
    expect(row.getByText('sent')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading email logs')).not.toBeInTheDocument();
  });

  it('shows an email error and retries successfully without hiding audit history', async () => {
    let fail = true;
    server.use(http.get('*/rest/v1/email_logs', () => fail
      ? HttpResponse.json({ message: 'Unavailable' }, { status: 500 })
      : HttpResponse.json([])));
    setup();
    await screen.findByText('Unable to load email delivery logs.');
    await screen.findByText('attendee.approved');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('No emails sent for this event yet');
    expect(screen.queryByText('Unable to load email delivery logs.')).not.toBeInTheDocument();
    expect(screen.getByText('attendee.approved')).toBeInTheDocument();
  });

  it('shows the empty state for a successful empty email response', async () => {
    server.use(http.get('*/rest/v1/email_logs', () => HttpResponse.json([])));
    setup();
    await screen.findByText('No emails sent for this event yet');
    expect(screen.queryByLabelText('Loading email logs')).not.toBeInTheDocument();
    expect(screen.queryByText('Unable to load email delivery logs.')).not.toBeInTheDocument();
  });
});
