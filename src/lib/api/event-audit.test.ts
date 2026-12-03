import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '@/mocks/server';
import { resetMockOrganizerState } from '@/mocks/handlers';
import api, { listAuditLogEntries, listEventAuditEntries, setRole, updateOrganizerStatus } from './index';

const event = '55555555-5555-5555-5555-555555555555';
beforeAll(() => server.listen());
beforeEach(() => { setRole('organizer'); resetMockOrganizerState(); });
afterEach(() => { server.resetHandlers(); setRole('organizer'); resetMockOrganizerState(); });
afterAll(() => server.close());
describe('event audit API', () => {
    it('exposes event audit reads through the default client', () => {
        expect(api.listEventAuditEntries).toBe(listEventAuditEntries);
    });
    it('keeps profile updates in the general feed but out of event history, and resets mutations', async () => {
        const original = await listAuditLogEntries();
        await updateOrganizerStatus('11111111-1111-1111-1111-111111111111', 'active');
        const general = await listAuditLogEntries();
        expect(general).toHaveLength(original.length + 1);
        expect(general.find((row) => row.action === 'organizer.status_updated')).toMatchObject({
            event_id: null, entity_type: 'organizer_profile',
        });
        const scoped = await listEventAuditEntries({ p_event_id: event });
        expect(scoped.entries.every((row) => row.entity_type !== 'organizer_profile')).toBe(true);
        resetMockOrganizerState();
        expect(await listAuditLogEntries()).toEqual(original);
    });
    it('returns exclusive ordered pages scoped to the event', async () => {
        setRole('organizer');
        const first = await listEventAuditEntries({ p_event_id: event, p_limit: 1 });
        expect(first.entries).toHaveLength(1);
        expect(first.entries[0].event_id).toBe(event);
        expect(first.next_cursor).not.toBeNull();
        const second = await listEventAuditEntries({ p_event_id: event, p_limit: 1,
            p_before_created_at: first.next_cursor!.created_at, p_before_id: first.next_cursor!.id });
        expect(second.entries[0].id).not.toBe(first.entries[0].id);
        expect(Date.parse(second.entries[0].created_at)).toBeLessThanOrEqual(Date.parse(first.entries[0].created_at));
    });
    it('rejects invalid input and inaccessible events', async () => {
        await expect(listEventAuditEntries({ p_event_id: 'invalid' })).rejects.toMatchObject({ status: 400 });
        await expect(listEventAuditEntries({ p_event_id: event, p_limit: 101 })).rejects.toMatchObject({ status: 400 });
        await expect(listEventAuditEntries({ p_event_id: event, p_before_id: event })).rejects.toMatchObject({ status: 400 });
        await expect(listEventAuditEntries({ p_event_id: '26100000-0000-0000-0000-000000000099' })).rejects.toMatchObject({ status: 403 });
    });
    it('rejects guest and anonymous callers', async () => {
        setRole('guest');
        await expect(listEventAuditEntries({ p_event_id: event })).rejects.toMatchObject({ status: 403 });
        setRole('public');
        await expect(listEventAuditEntries({ p_event_id: event })).rejects.toMatchObject({ status: 401 });
    });
});
