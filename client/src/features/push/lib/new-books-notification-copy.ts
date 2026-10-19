import { NotificationType, type NotificationItem } from '@bookorbit/types'

/** The bell entry for a push that announced several books, titled like the page it opens. Its message names the series, so it stays as stored. */
export function newBooksNotificationCopy(
  item: Pick<NotificationItem, 'type' | 'message'>,
  t: (key: string) => string,
): { title: string; message: string | null } | null {
  return item.type === NotificationType.NewBooks ? { title: t('newArrivals.title'), message: item.message } : null
}
