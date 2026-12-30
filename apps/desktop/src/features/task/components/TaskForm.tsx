import { useContext, useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronDown, ChevronRight } from 'lucide-react';
import clsx from 'clsx';

import type { Category, DayOfWeek, Task } from '../types';
import { ALL_DAYS } from '../../../domain/schedule';
import type { ActivitySuggestion } from '../../../domain/activity/activityAutocomplete';
import { ActivityTitleAutocomplete } from '../../activity/components/ActivityTitleAutocomplete';
import { LocaleContext } from '../../../i18n/context';
import { isValidYmd, toYmd } from '../../../shared/utils/date';
import { formatTimeOfDay, parseTimeOfDay } from '../../../shared/utils/timeOfDay';
import { Button, Input, Select, Textarea } from '../../../shared/ui';

const CATEGORY_VALUES = [
  'weekday',
  'weekend',
  'daily',
  'custom',
] as const satisfies readonly Category[];
const DAY_VALUES = ALL_DAYS as readonly DayOfWeek[];

const toOptionalNumber = (v: unknown) => {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') return v.trim() === '' ? null : Number(v);
  return NaN;
};

const toNullablePositiveInteger = (v: unknown) => {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() === '' ? null : Number(v);
  if (typeof v === 'number') return v;
  return null;
};

const toNullableYmd = (v: unknown) => {
  if (v == null) return null;
  if (typeof v !== 'string') return null;
  const ymd = v.trim();
  if (ymd === '') return null;
  return ymd;
};

function createTaskInputSchema(
  t: (key: string, params?: Record<string, string | number>) => string,
  createdAtYmd: string,
  allowHistoricalStartDate: boolean,
) {
  return z
    .object({
      title: z
        .string()
        .trim()
        .min(1, t('task.validation.titleRequired'))
        .max(80, t('task.validation.titleTooLong')),

      description: z.string().max(2000).default(''),

      category: z.enum(CATEGORY_VALUES),

      noTargetDuration: z.boolean().default(false),

      durationMinutes: z.preprocess(
        toOptionalNumber,
        z.number().nullable(),
      ),

      scheduledTime: z.string().default(''),

      startYmd: z.preprocess(
        toNullableYmd,
        z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, t('task.validation.invalidDate'))
          .refine(isValidYmd, t('task.validation.invalidDate'))
          .nullable(),
      ),

      completionLimit: z.preprocess(
        toNullablePositiveInteger,
        z.number().int().min(1, t('task.validation.positiveLimit')).nullable(),
      ),

      occurrenceLimit: z.preprocess(
        toNullablePositiveInteger,
        z.number().int().min(1, t('task.validation.positiveLimit')).nullable(),
      ),

      customDays: z.array(z.enum(DAY_VALUES)).optional(),
    })
    .superRefine((val, ctx) => {
      if (!val.noTargetDuration) {
        if (
          val.durationMinutes == null ||
          !Number.isInteger(val.durationMinutes) ||
          val.durationMinutes < 1
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['durationMinutes'],
            message: t('task.validation.durationMin'),
          });
        } else if (val.durationMinutes > 720) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['durationMinutes'],
            message: t('task.validation.durationTooLarge'),
          });
        }
      }

      if (!allowHistoricalStartDate && val.startYmd && val.startYmd < createdAtYmd) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['startYmd'],
          message: t('task.validation.startDateBeforeCreatedAt'),
        });
      }

      if (val.category === 'custom') {
        const days = val.customDays ?? [];
        if (days.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['customDays'],
            message: t('task.validation.pickOneDay'),
          });
        }
      }
    });
}

type CreateTaskSchema = ReturnType<typeof createTaskInputSchema>;
type CreateTaskFormValues = z.input<CreateTaskSchema>;
type CreateTaskFormOutput = z.output<CreateTaskSchema>;
export type CreateTaskInput = Omit<
  CreateTaskFormOutput,
  'scheduledTime' | 'noTargetDuration'
> & {
  durationMinutes: number | null;
  scheduledMinute: number | null;
};

export interface TaskFormProps {
  initialTask?: Task;
  suggestions?: readonly ActivitySuggestion[];
  onCreate?: (input: CreateTaskInput) => void | Promise<boolean>;
  onUpdate?: (input: {
    taskId: string;
    title: string;
    description: string;
    category: Task['category'];
    durationMinutes: number | null;
    scheduledMinute: number | null;
    startYmd: string | null;
    completionLimit: number | null;
    occurrenceLimit: number | null;
    customDays: DayOfWeek[];
  }) => boolean | Promise<boolean>;
  onCancel?: () => void;
  onSuccess?: () => void;
  saveError?: string;
}

export function TaskForm({
  initialTask,
  suggestions = [],
  onCreate,
  onUpdate,
  onCancel,
  onSuccess,
  saveError,
}: TaskFormProps) {
  const { t } = useContext(LocaleContext);
  const isEditing = Boolean(initialTask);
  const createdAtYmd = useMemo(() => toYmd(new Date()), []);
  const schema = useMemo(
    () => createTaskInputSchema(t, createdAtYmd, isEditing),
    [t, createdAtYmd, isEditing],
  );

  const hasInitialAdvanced = Boolean(
    initialTask &&
      (initialTask.startYmd != null ||
        initialTask.completionLimit != null ||
        initialTask.occurrenceLimit != null),
  );
  const [advancedOpen, setAdvancedOpen] = useState(hasInitialAdvanced);

  const {
    control,
    register,
    handleSubmit,
    setValue,
    reset,
    formState: { errors, isSubmitting, isValid, submitCount },
  } = useForm<CreateTaskFormValues, unknown, CreateTaskFormOutput>({
    resolver: zodResolver(schema),
    defaultValues: initialTask
      ? {
          title: initialTask.title,
          description: initialTask.description ?? '',
          category: initialTask.category,
          noTargetDuration: initialTask.durationMinutes == null,
          durationMinutes: initialTask.durationMinutes ?? 30,
          scheduledTime:
            initialTask.scheduledMinute == null
              ? ''
              : formatTimeOfDay(initialTask.scheduledMinute),
          startYmd: initialTask.startYmd ?? null,
          completionLimit: initialTask.completionLimit ?? null,
          occurrenceLimit: initialTask.occurrenceLimit ?? null,
          customDays: [...initialTask.daysOfWeek],
        }
      : {
          title: '',
          description: '',
          category: 'weekday',
          noTargetDuration: false,
          durationMinutes: 30,
          scheduledTime: '',
          startYmd: null,
          completionLimit: null,
          occurrenceLimit: null,
          customDays: ['Mon'],
        },
    mode: 'onChange',
  });

  const titleValue = useWatch({ control, name: 'title' }) ?? '';
  const noTargetDuration =
    useWatch({ control, name: 'noTargetDuration' }) ?? false;
  const scheduledTimeValue = useWatch({ control, name: 'scheduledTime' }) ?? '';
  const category = useWatch({ control, name: 'category' });
  const customDays = useWatch({ control, name: 'customDays' }) ?? [];

  const hasAdvancedError = Boolean(
    errors.startYmd || errors.completionLimit || errors.occurrenceLimit,
  );
  const showAdvanced = advancedOpen || hasAdvancedError;

  const canSubmit = useMemo(() => {
    if (!isValid) return false;
    if (category === 'custom' && customDays.length === 0) return false;
    return true;
  }, [isValid, category, customDays.length]);

  const toggleDay = (d: DayOfWeek) => {
    const next = customDays.includes(d)
      ? customDays.filter((x) => x !== d)
      : [...customDays, d];

    setValue('customDays', next, { shouldValidate: true, shouldDirty: true });
  };

  const submit = handleSubmit(async (data) => {
    const resolvedDuration = data.noTargetDuration
      ? null
      : data.durationMinutes;

    if (initialTask && onUpdate) {
      const saved = await onUpdate({
        taskId: initialTask.id,
        title: data.title,
        description: data.description,
        category: data.category,
        durationMinutes: resolvedDuration,
        scheduledMinute: parseTimeOfDay(data.scheduledTime),
        startYmd: data.startYmd,
        completionLimit: data.completionLimit,
        occurrenceLimit: data.occurrenceLimit,
        customDays: data.category === 'custom' ? data.customDays ?? [] : [],
      });
      if (saved) onSuccess?.();
      return;
    }

    if (onCreate) {
      const { scheduledTime, noTargetDuration: _noTarget, ...fields } = data;
      void _noTarget;
      const payload: CreateTaskInput = {
        ...fields,
        durationMinutes: resolvedDuration,
        scheduledMinute: parseTimeOfDay(scheduledTime),
        customDays: data.category === 'custom' ? data.customDays : undefined,
      };
      if (await onCreate(payload) === false) return;
      reset({
        title: '',
        description: '',
        category: 'weekday',
        noTargetDuration: false,
        durationMinutes: 30,
        scheduledTime: '',
        startYmd: null,
        completionLimit: null,
        occurrenceLimit: null,
        customDays: ['Mon'],
      });
      onSuccess?.();
    }
  });

  return (
    <form onSubmit={submit} className="space-y-3.5" inert={isSubmitting} aria-busy={isSubmitting}>
      <div>
        <label
          htmlFor="routine-title"
          className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
          {t('task.title')}
        </label>
        <ActivityTitleAutocomplete
          id="routine-title"
          value={titleValue}
          onChange={(nextValue) =>
            setValue('title', nextValue, {
              shouldValidate: true,
              shouldDirty: true,
            })
          }
          placeholder={t('task.titlePlaceholder')}
          autoFocus
          suggestions={suggestions}
          excludeRoutineId={initialTask?.id}
          allowRoutineLink={false}
          onSelectSuggestion={(suggestion) => {
            setValue('title', suggestion.title, {
              shouldValidate: true,
              shouldDirty: true,
            });
            if (suggestion.durationMinutes == null) {
              setValue('noTargetDuration', true, {
                shouldValidate: true,
                shouldDirty: true,
              });
            } else {
              setValue('noTargetDuration', false, {
                shouldValidate: true,
                shouldDirty: true,
              });
              setValue('durationMinutes', suggestion.durationMinutes, {
                shouldValidate: true,
                shouldDirty: true,
              });
            }
            if (!scheduledTimeValue && suggestion.scheduledMinute != null) {
              setValue(
                'scheduledTime',
                formatTimeOfDay(suggestion.scheduledMinute),
                { shouldDirty: true },
              );
            }
          }}
        />
        {errors.title && (
          <p className="mt-1 text-xs text-[var(--status-danger-fg)]" role="alert">
            {errors.title.message}
          </p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label
            htmlFor="routine-duration"
            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
            {t('task.defaultDuration')}
          </label>
          <Input
            id="routine-duration"
            type="number"
            min={1}
            max={720}
            disabled={noTargetDuration}
            {...register('durationMinutes')}
            className="tabular-nums"
          />
          <label className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <input
              id="routine-no-target"
              type="checkbox"
              checked={noTargetDuration}
              onChange={(event) => {
                const checked = event.target.checked;
                setValue('noTargetDuration', checked, {
                  shouldValidate: true,
                  shouldDirty: true,
                });
                if (!checked) {
                  setValue(
                    'durationMinutes',
                    initialTask?.durationMinutes ?? 30,
                    { shouldValidate: true, shouldDirty: true },
                  );
                }
              }}
            />
            <span>{t('task.noTargetDuration')}</span>
          </label>
          {!noTargetDuration && errors.durationMinutes && (
            <p className="mt-1 text-xs text-[var(--status-danger-fg)]" role="alert">
              {errors.durationMinutes.message}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="routine-scheduled-time"
            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
            {t('plan.oneOff.time')}
          </label>
          <Input
            id="routine-scheduled-time"
            type="time"
            {...register('scheduledTime')}
            className="tabular-nums"
          />
        </div>

        <div>
          <label htmlFor="routine-recurrence" className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
            {t('task.recurrence')}
          </label>
          <Select id="routine-recurrence" {...register('category')}>
            <option value="weekday">{t('task.addScheduleWeekday')}</option>
            <option value="weekend">{t('task.addScheduleWeekend')}</option>
            <option value="daily">{t('task.addScheduleDaily')}</option>
            <option value="custom">{t('task.addScheduleCustom')}</option>
          </Select>
        </div>
      </div>

      {category === 'custom' && (
        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
          <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
            {t('task.pickDays')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {ALL_DAYS.map((d) => {
              const checked = customDays.includes(d);
              return (
                <Button
                  key={d}
                  size="xs"
                  variant="secondary"
                  active={checked}
                  onClick={() => toggleDay(d)}
                  aria-pressed={checked}
                  className={clsx('min-w-9')}>
                  {t(`time.day.${d}`)}
                </Button>
              );
            })}
          </div>
          {errors.customDays && (
            <p className="mt-1.5 text-xs text-[var(--status-danger-fg)]" role="alert">
              {String(errors.customDays.message)}
            </p>
          )}
        </div>
      )}

      <div>
        <label htmlFor="routine-description" className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
          {t('task.description')}
        </label>
        <Textarea id="routine-description"
          {...register('description')}
          rows={2}
          placeholder={t('task.descriptionPlaceholder')}
        />
      </div>

      {/* Collapsed Advanced Options */}
      <div className="border-t border-[var(--border-subtle)] pt-2.5">
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          aria-expanded={showAdvanced}
          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]">
          {showAdvanced ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
          {t('task.advancedOptions')}
        </button>

        {showAdvanced && (
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="routine-start-date" className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                {t('task.startDate')}
              </label>
              <Input id="routine-start-date"
                type="date"
                {...register('startYmd')}
                className="tabular-nums"
              />
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                {t('task.startDateHint')}
              </p>
              {errors.startYmd && (
                <p className="mt-1 text-xs text-[var(--status-danger-fg)]" role="alert">
                  {errors.startYmd.message}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="routine-completion-limit" className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                {t('task.autoArchiveAfter')}
              </label>
              <Input id="routine-completion-limit"
                type="number"
                min={1}
                step={1}
                {...register('completionLimit')}
                placeholder={t('task.unlimited')}
                className="tabular-nums"
              />
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                {t('task.autoArchiveAfterHint')}
              </p>
              {errors.completionLimit && (
                <p className="mt-1 text-xs text-[var(--status-danger-fg)]" role="alert">
                  {errors.completionLimit.message}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="routine-occurrence-limit" className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                {t('task.repeatCount')}
              </label>
              <Input id="routine-occurrence-limit"
                type="number"
                min={1}
                step={1}
                {...register('occurrenceLimit')}
                placeholder={t('task.unlimited')}
                className="tabular-nums"
              />
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                {t('task.repeatCountHint')}
              </p>
              {errors.occurrenceLimit && (
                <p className="mt-1 text-xs text-[var(--status-danger-fg)]" role="alert">
                  {errors.occurrenceLimit.message}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {submitCount > 0 && saveError && (
        <p role="alert" className="text-xs text-[var(--status-danger-fg)]">{saveError}</p>
      )}
      {/* Stays in view while the fields scroll, as on a phone. */}
      <div className="sticky bottom-0 -mx-4 -mb-3.5 flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-4 py-2.5">
        {onCancel && (
          <Button variant="secondary" size="sm" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!canSubmit || isSubmitting}>
          {isEditing ? t('common.save') : t('common.add')}
        </Button>
      </div>
    </form>
  );
}
