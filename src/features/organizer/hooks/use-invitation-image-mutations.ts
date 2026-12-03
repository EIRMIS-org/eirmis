import {
    addInvitationImage,
    deleteInvitationImage,
    updateInvitationImage,
} from '@/lib/api';
import { qk } from '@/lib/api/query-keys';
import { useApiMutation } from '@/lib/api/use-api-mutation';
import {
    deleteInvitationDesignImage,
    uploadInvitationDesignImage,
} from '@/lib/storage';

type UpdateVariables = {
    id: Parameters<typeof updateInvitationImage>[0];
    body: Parameters<typeof updateInvitationImage>[1];
};

type UploadVariables = {
    event_id: string;
    file: File;
    sort_order: number;
    caption: string | null;
};

type DeleteVariables =
    | Parameters<typeof deleteInvitationImage>[0]
    | {
          id: Parameters<typeof deleteInvitationImage>[0];
          storagePath?: string | null;
      };

export function useAddInvitationImage() {
    return useApiMutation(
        (body: Parameters<typeof addInvitationImage>[0]) =>
            addInvitationImage(body),
        [qk.listInvitationImagesPrefix()],
        'Invitation image added',
    );
}

export function useUploadInvitationImage() {
    return useApiMutation(
        async ({ event_id, file, sort_order, caption }: UploadVariables) => {
            const storagePath = await uploadInvitationDesignImage(event_id, file);
            try {
                return await addInvitationImage({
                    event_id,
                    storage_path: storagePath,
                    sort_order,
                    caption,
                });
            } catch (error) {
                await deleteInvitationDesignImage(storagePath).catch(() => undefined);
                throw error;
            }
        },
        [qk.listInvitationImagesPrefix()],
        'Invitation image uploaded',
    );
}

export function useUpdateInvitationImage() {
    return useApiMutation(
        ({ id, body }: UpdateVariables) => updateInvitationImage(id, body),
        [qk.listInvitationImagesPrefix()],
        'Invitation image updated',
    );
}

export function useDeleteInvitationImage() {
    return useApiMutation(
        async (variables: DeleteVariables) => {
            const id = typeof variables === 'string' ? variables : variables.id;
            const storagePath =
                typeof variables === 'string' ? undefined : variables.storagePath;
            await deleteInvitationImage(id);
            if (storagePath) {
                await deleteInvitationDesignImage(storagePath).catch(() => undefined);
            }
        },
        [qk.listInvitationImagesPrefix()],
        'Invitation image deleted',
    );
}
