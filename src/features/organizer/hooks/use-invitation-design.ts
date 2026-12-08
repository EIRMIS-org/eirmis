import { useQuery } from '@tanstack/react-query';
import {
    createInvitationDesign,
    listInvitationDesigns,
} from '@/lib/api';
import { qk } from '@/lib/api/query-keys';
import { useApiMutation } from '@/lib/api/use-api-mutation';

export function useInvitationDesign(eventId: string) {
    return useQuery({
        queryKey: qk.getInvitationDesign(eventId),
        queryFn: () => listInvitationDesigns(eventId),
        refetchInterval: (query) => {
            const designs = query.state.data;
            const hasPendingHtml = designs?.some(
                (design) =>
                    design.design_type === 'html' &&
                    design.validation_status === 'pending',
            );
            return hasPendingHtml ? 5000 : false;
        },
    });
}

export function useCreateInvitationDesign() {
    return useApiMutation(
        (body: Parameters<typeof createInvitationDesign>[0]) =>
            createInvitationDesign(body),
        [qk.getInvitationDesignPrefix()],
        'Invitation design saved',
    );
}
