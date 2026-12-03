import { useInfiniteQuery, type InfiniteData } from '@tanstack/react-query';
import { listEventAuditEntries, type EventAuditCursor, type EventAuditPage } from '@/lib/api';
import { qk } from '@/lib/api/query-keys';
import { AUDIT_LOG_REFETCH_INTERVAL_MS } from './use-list-audit-log-entries';

export const EVENT_AUDIT_PAGE_SIZE = 50;
export const isValidActivityEventId = (eventId: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId);

export function useEventAuditLogEntries(eventId: string) {
    return useInfiniteQuery<EventAuditPage, Error, InfiniteData<EventAuditPage>, ReturnType<typeof qk.eventAudit>, EventAuditCursor | null>({
        queryKey: qk.eventAudit(eventId, EVENT_AUDIT_PAGE_SIZE),
        enabled: isValidActivityEventId(eventId),
        // Inactive event pages must not survive a workspace switch.
        gcTime: 0,
        initialPageParam: null as EventAuditCursor | null,
        getNextPageParam: (page) => page.next_cursor ?? undefined,
        refetchInterval: AUDIT_LOG_REFETCH_INTERVAL_MS,
        // Refresh rebuilds cursors from page one to avoid shifted pages.
        queryFn: ({ pageParam, signal }) => listEventAuditEntries({
            p_event_id: eventId,
            p_limit: EVENT_AUDIT_PAGE_SIZE,
            p_before_created_at: pageParam?.created_at,
            p_before_id: pageParam?.id,
        }, signal),
    });
}
