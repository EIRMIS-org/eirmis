import { useContext } from 'react';
import {
    useMutation,
    useQueryClient,
    type MutationFunction,
    type QueryKey,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { SessionContext } from '@/app/providers/use-session';
import { ApiError } from './index';

function errorDescription(error: unknown): string | undefined {
    if (!(error instanceof ApiError)) {
        return error instanceof Error ? error.message : undefined;
    }

    return [error.details, error.hint].filter(Boolean).join(' — ') || undefined;
}

interface UseApiMutationOptions<TData, TVariables> {
    onSuccess?: (data: TData, variables: TVariables) => void | Promise<void>;
    onError?: (error: unknown, variables: TVariables) => void | Promise<void>;
    /** Whether to display a global error toast on failure (defaults to `true`). */
    showErrorToast?: boolean;
}

export function useApiMutation<TData, TVariables>(
    mutationFn: MutationFunction<TData, TVariables>,
    invalidationKeys: readonly QueryKey[],
    successMessage?: string,
    options?: UseApiMutationOptions<TData, TVariables>,
) {
    const queryClient = useQueryClient();
    const session = useContext(SessionContext);

    return useMutation({
        mutationFn,
        onSuccess: async (data, variables) => {
            if (successMessage) {
                toast.success(successMessage);
            }
            await Promise.all(
                invalidationKeys.map((queryKey) =>
                    queryClient.invalidateQueries({ queryKey }),
                ),
            );
            await options?.onSuccess?.(data, variables);
        },
        onError: async (error, variables) => {
            if (error instanceof ApiError && error.status === 401) {
                toast.error('Your session has expired. Please sign in again.');
                try {
                    await session?.signOut();
                } catch {
                    // Ignore sign-out errors when session is already expired.
                }
                await options?.onError?.(error, variables);
                return;
            }
            if (options?.showErrorToast !== false) {
                toast.error(
                    error instanceof ApiError ? error.message : 'Request failed',
                    { description: errorDescription(error) },
                );
            }
            await options?.onError?.(error, variables);
        },
    });
}
