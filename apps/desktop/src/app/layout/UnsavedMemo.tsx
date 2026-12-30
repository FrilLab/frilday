import { useState } from 'react';
import { useLocale } from '../../i18n/useLocale';
import type { TaskDailyMemo } from '../../shared/types';
import { Button, Dialog, Textarea } from '../../shared/ui';
import { useFrilDayStore } from '../store/useFrilDayStore';

type Props = { onSave: (memo: TaskDailyMemo) => Promise<boolean> };

/** A failed blur save stays accessible after leaving Today or crossing midnight. */
export function UnsavedMemo({ onSave }: Props) {
  const { t } = useLocale();
  const memo = useFrilDayStore((state) => state.failedMemos[0]);
  const title = useFrilDayStore((state) => memo && (
    state.tasks.find((task) => task.id === memo.taskId)?.title ??
    state.plans.find((plan) => plan.id === memo.taskId)?.title
  ));
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!memo) return null;

  const retry = async () => {
    setSaving(true);
    try {
      if (await onSave(memo)) setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (!window.confirm(t('common.confirmDiscard'))) return;
    useFrilDayStore.setState((state) => ({
      failedMemos: state.failedMemos.filter((item) => item !== memo),
      errorMsg: state.failedMemos.length === 1 && state.errorMsg.startsWith(t('error.saveMemo'))
        ? '' : state.errorMsg,
    }));
    setOpen(false);
  };

  return (
    <div className="shrink-0 bg-[var(--status-warning-bg)] px-4 py-1.5">
      <Button size="sm" onClick={() => setOpen(true)}>
        {t('task.unsavedMemo')} · {memo.date}
      </Button>
      <Dialog
        open={open}
        title={t('task.unsavedMemo')}
        description={[title, memo.date].filter(Boolean).join(' · ')}
        closeLabel={t('common.close')}
        onClose={() => setOpen(false)}
        footer={<>
          <Button disabled={saving} onClick={discard}>{t('task.discardMemo')}</Button>
          <Button disabled={saving} variant="primary" onClick={retry}>{t('web.start.retry')}</Button>
        </>}>
        <p className="mb-2 text-xs text-[var(--status-danger-fg)]">{t('error.saveMemo')}</p>
        <Textarea aria-label={t('task.memo')} value={memo.text} readOnly rows={4} />
      </Dialog>
    </div>
  );
}
