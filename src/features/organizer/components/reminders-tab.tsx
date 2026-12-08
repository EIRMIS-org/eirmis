import {
  AlertCircle,
  Bell,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useCreateReminderSchedule,
  useDeleteReminderSchedule,
  useReminderSchedules,
  useUpdateReminderSchedule,
} from "@/features/organizer/hooks/use-reminder-schedules";
import { ApiError, type ReminderScheduleUpsert } from "@/lib/api";
import { FormRow, reminderScheduleUpsertResolver } from "@/lib/forms";
import { reminderScheduleUpsertSchema } from "@/lib/forms/schemas/reminder-schedule";

type ReminderScheduleRow = NonNullable<
  ReturnType<typeof useReminderSchedules>["data"]
>[number];

type ReminderFormInput = z.input<typeof reminderScheduleUpsertSchema>;

export interface RemindersTabProps {
  eventId: string;
}

function isConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (err instanceof ApiError) {
    return err.status === 409 || err.code === "23505";
  }
  const candidate = err as { status?: unknown; code?: unknown };
  return candidate.status === 409 || candidate.code === "23505";
}

function getErrorToastPayload(error: unknown): {
  title: string;
  description?: string;
} {
  if (error instanceof ApiError) {
    const description =
      [error.details, error.hint].filter(Boolean).join(" - ") || undefined;
    return { title: error.message, description };
  }
  return {
    title: "Request failed",
    description: error instanceof Error ? error.message : undefined,
  };
}

export function RemindersTab({ eventId }: RemindersTabProps) {
  const schedulesQuery = useReminderSchedules(eventId);
  const createSchedule = useCreateReminderSchedule();
  const updateSchedule = useUpdateReminderSchedule();
  const isSaving = createSchedule.isPending || updateSchedule.isPending;
  const deleteSchedule = useDeleteReminderSchedule();

  const [prevEventId, setPrevEventId] = useState(eventId);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] =
    useState<ReminderScheduleRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReminderScheduleRow | null>(
    null,
  );
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [conflictTarget, setConflictTarget] =
    useState<ReminderScheduleRow | null>(null);

  if (prevEventId !== eventId) {
    setPrevEventId(eventId);
    setIsDialogOpen(false);
    setEditingSchedule(null);
    setDeleteTarget(null);
    setConflictNotice(null);
    setConflictTarget(null);
  }

  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ReminderFormInput, unknown, ReminderScheduleUpsert>({
    resolver: reminderScheduleUpsertResolver,
    defaultValues: {
      event_id: eventId,
      days_before_event: 3,
      send_time_of_day: "09:00",
      enabled: true,
    },
  });

  const watchedDays = useWatch({ control, name: "days_before_event" });
  const schedules = schedulesQuery.data ?? [];
  const isAddDisabled = schedulesQuery.isPending || schedulesQuery.isError;

  const matchingExistingSchedule = !editingSchedule
    ? schedules.find(
        (item) =>
          item.event_id === eventId &&
          item.days_before_event === Number(watchedDays),
      ) ?? null
    : null;

  useEffect(() => {
    if (!isDialogOpen) return;
    if (editingSchedule) {
      reset({
        event_id: eventId,
        days_before_event: editingSchedule.days_before_event,
        send_time_of_day: editingSchedule.send_time_of_day,
        enabled: editingSchedule.enabled,
      });
    } else {
      reset({
        event_id: eventId,
        days_before_event: 3,
        send_time_of_day: "09:00",
        enabled: true,
      });
    }
  }, [editingSchedule, eventId, isDialogOpen, reset]);

  const clearConflictState = () => {
    setConflictNotice(null);
    setConflictTarget(null);
  };

  const handleDialogOpenChange = (open: boolean) => {
    clearConflictState();
    setIsDialogOpen(open);
    if (!open) {
      setEditingSchedule(null);
    }
  };

  const openCreateDialog = () => {
    clearConflictState();
    setEditingSchedule(null);
    setIsDialogOpen(true);
  };

  const openEditDialog = (schedule: ReminderScheduleRow) => {
    clearConflictState();
    setEditingSchedule(schedule);
    setIsDialogOpen(true);
  };

  const handleEditExistingSchedule = (existing: ReminderScheduleRow) => {
    openEditDialog(existing);
  };

  const activeDuplicate = matchingExistingSchedule ?? conflictTarget;
  const isSaveDisabled =
    isSubmitting || isSaving || (!editingSchedule && Boolean(activeDuplicate));

  const daysFieldRegistration = register("days_before_event", {
    valueAsNumber: true,
  });

  const onSubmit = async (values: ReminderScheduleUpsert) => {
    const body = {
      days_before_event: values.days_before_event,
      send_time_of_day: values.send_time_of_day ?? "09:00",
      enabled: values.enabled ?? true,
    };

    if (editingSchedule) {
      updateSchedule.mutate(
        { id: editingSchedule.id, body },
        {
          onSuccess: () => {
            clearConflictState();
            setIsDialogOpen(false);
            setEditingSchedule(null);
          },
        },
      );
      return;
    }

    const duplicate =
      schedules.find(
        (item) =>
          item.event_id === eventId &&
          item.days_before_event === values.days_before_event,
      ) ?? null;

    if (duplicate) {
      setConflictTarget(duplicate);
      setConflictNotice("A reminder already exists for this day.");
      return;
    }

    try {
      await createSchedule.mutateAsync({ event_id: eventId, ...body });
      clearConflictState();
      setIsDialogOpen(false);
      setEditingSchedule(null);
    } catch (error) {
      if (isConflictError(error)) {
        let latestSchedules = schedulesQuery.data ?? [];
        try {
          const refetched = await schedulesQuery.refetch();
          if (refetched.data) {
            latestSchedules = refetched.data;
          }
        } catch {
          // Keep existing form state and show conflict notice even if refetch fails.
        }
        const latestMatch =
          latestSchedules.find(
            (item) =>
              item.event_id === eventId &&
              item.days_before_event === values.days_before_event,
          ) ?? null;
        setConflictTarget(latestMatch);
        setConflictNotice("A reminder already exists for this day.");
        return;
      }

      const payload = getErrorToastPayload(error);
      toast.error(payload.title, { description: payload.description });
    }
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    deleteSchedule.mutate(deleteTarget.id, {
      onSuccess: () => {
        setDeleteTarget(null);
      },
    });
  };

  const renderContent = () => {
    if (schedulesQuery.isPending) {
      return (
        <div className="space-y-2" aria-label="Loading reminder schedules">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      );
    }

    if (schedulesQuery.isError) {
      return (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            Unable to load reminder schedules.
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void schedulesQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      );
    }

    if (schedules.length === 0) {
      return (
        <div className="rounded-xl border border-dashed border-border bg-muted/30 p-8 text-center">
          <Bell className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            No reminder schedules configured yet
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Add automated email reminders to notify accepted guests before the
            event starts.
          </p>
          <Button
            className="mt-4"
            size="sm"
            disabled={isAddDisabled}
            onClick={openCreateDialog}
          >
            <Plus className="h-4 w-4" />
            Add reminder schedule
          </Button>
        </div>
      );
    }

    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Timing</TableHead>
            <TableHead>Send time</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Last sent</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {schedules.map((schedule) => (
            <TableRow key={schedule.id}>
              <TableCell className="font-medium text-foreground">
                {`${schedule.days_before_event} ${schedule.days_before_event === 1 ? "day" : "days"} before`}
              </TableCell>
              <TableCell>{schedule.send_time_of_day}</TableCell>
              <TableCell>
                <Badge variant={schedule.enabled ? "success" : "secondary"}>
                  {schedule.enabled ? "Enabled" : "Disabled"}
                </Badge>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {schedule.last_sent_at
                  ? new Date(schedule.last_sent_at).toLocaleString()
                  : "Not sent yet"}
              </TableCell>
              <TableCell className="text-right">
                <div className="inline-flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openEditDialog(schedule)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:bg-destructive/10"
                    onClick={() => setDeleteTarget(schedule)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>Reminder schedules</CardTitle>
            <CardDescription>
              Configure automated reminders sent to accepted guests prior to the
              event.
            </CardDescription>
          </div>
          <Button disabled={isAddDisabled} onClick={openCreateDialog}>
            <Plus className="h-4 w-4" />
            Add schedule
          </Button>
        </CardHeader>
        <CardContent>{renderContent()}</CardContent>
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={handleDialogOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {editingSchedule
                ? "Edit reminder schedule"
                : "Add reminder schedule"}
            </DialogTitle>
            <DialogDescription>
              Choose how many days before the event and what local time the
              reminder should send.
            </DialogDescription>
          </DialogHeader>

          <form
            noValidate
            className="space-y-4"
            onSubmit={handleSubmit(onSubmit)}
          >
            <FormRow
              id="reminder-days-before"
              label="Days before event"
              type="number"
              min={1}
              max={365}
              error={errors.days_before_event?.message}
              {...daysFieldRegistration}
              onChange={(event) => {
                clearConflictState();
                void daysFieldRegistration.onChange(event);
              }}
            />

            {(conflictNotice || matchingExistingSchedule) && !editingSchedule && (
              <div
                role="alert"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
              >
                <p className="font-medium text-foreground">
                  {conflictNotice ?? "A reminder already exists for this day."}
                </p>
                {activeDuplicate && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Existing schedule: {activeDuplicate.days_before_event}{" "}
                    {activeDuplicate.days_before_event === 1 ? "day" : "days"}{" "}
                    before at {activeDuplicate.send_time_of_day}.
                  </p>
                )}
                {activeDuplicate && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => handleEditExistingSchedule(activeDuplicate)}
                    >
                      Edit existing reminder
                    </Button>
                  </div>
                )}
              </div>
            )}

            <FormRow
              id="reminder-send-time"
              label="Send time (24h HH:MM or HH:MM:SS)"
              placeholder="09:00"
              error={errors.send_time_of_day?.message}
              {...register("send_time_of_day")}
            />

            <div className="flex items-center justify-between rounded-lg border border-border p-3">
              <div>
                <Label htmlFor="reminder-enabled">Schedule enabled</Label>
                <p className="text-xs text-muted-foreground">
                  Disabled schedules are skipped when reminders dispatch.
                </p>
              </div>
              <Controller
                control={control}
                name="enabled"
                render={({ field }) => (
                  <Switch
                    id="reminder-enabled"
                    checked={Boolean(field.value)}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleDialogOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSaveDisabled}
              >
                {isSaving ? "Saving..." : "Save schedule"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete reminder schedule</DialogTitle>
            <DialogDescription>
              Remove the reminder scheduled for{" "}
              {deleteTarget
                ? `${deleteTarget.days_before_event} day(s) before the event at ${deleteTarget.send_time_of_day}`
                : "this event"}
              ? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteSchedule.isPending}
              onClick={confirmDelete}
            >
              {deleteSchedule.isPending ? "Deleting..." : "Delete schedule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
