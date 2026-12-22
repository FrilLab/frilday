import type { ReadingAcknowledgement, ReadingDue, ReadingItem } from '../../shared/types';

export function getReadingReviewContext(
  due: ReadingDue[],
  items: ReadingItem[],
  acknowledgements: ReadingAcknowledgement[],
  date: string,
): ReadingDue[] {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const acknowledged = acknowledgements
    .filter((entry) => entry.date === date && entry.readAtMillis != null)
    .flatMap((entry) => {
      const item = itemsById.get(entry.itemId);
      return item ? [{ item, isRead: true }] : [];
    });
  const acknowledgedIds = new Set(acknowledged.map(({ item }) => item.id));
  return [
    ...acknowledged,
    ...due.filter((entry) => !entry.isRead && !acknowledgedIds.has(entry.item.id)),
  ];
}
