import { useQuery } from '@tanstack/react-query'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { qk } from '@/lib/api/query-keys'
import { loadInvitationHtmlDocument } from '@/lib/storage'
import { cn } from '@/lib/utils'

const SIGNED_URL_STALE_TIME_MS = 240_000

export interface HtmlInvitationViewerProps {
    storagePath: string
    title?: string
    heightClassName?: string
    showRefreshButton?: boolean
    className?: string
}

export function HtmlInvitationViewer({
    storagePath,
    title = 'HTML Invitation Design',
    heightClassName = 'h-[480px]',
    showRefreshButton = false,
    className,
}: HtmlInvitationViewerProps) {
    const {
        data: htmlDocument,
        isPending,
        isError,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: qk.invitationHtmlSignedUrl(storagePath),
        queryFn: () => loadInvitationHtmlDocument(storagePath),
        enabled: storagePath.trim().length > 0,
        staleTime: SIGNED_URL_STALE_TIME_MS,
        gcTime: SIGNED_URL_STALE_TIME_MS,
        retry: false,
    })

    if (isPending) {
        return (
            <div
                className={cn('space-y-2', className)}
                aria-label="Loading HTML Invitation Design"
            >
                <Skeleton className={cn('w-full rounded-xl', heightClassName)} />
            </div>
        )
    }

    if (isError || !htmlDocument) {
        return (
            <div
                role="alert"
                className={cn(
                    'flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive',
                    className,
                )}
            >
                <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Unable to load HTML Invitation Design.</span>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isFetching}
                    onClick={() => void refetch()}
                >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                </Button>
            </div>
        )
    }

    return (
        <div className={cn('space-y-2', className)}>
            {showRefreshButton && (
                <div className="flex justify-end">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isFetching}
                        onClick={() => void refetch()}
                    >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        {isFetching ? 'Refreshing…' : 'Refresh preview'}
                    </Button>
                </div>
            )}
            <iframe
                title={title}
                srcDoc={htmlDocument}
                sandbox=""
                referrerPolicy="no-referrer"
                className={cn(
                    'w-full rounded-xl border border-border bg-white',
                    heightClassName,
                )}
            />
        </div>
    )
}
