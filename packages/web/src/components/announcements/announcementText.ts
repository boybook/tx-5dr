/** When an announcement was published, in the reader's language and time zone. */
export function formatAnnouncementTime(ms: number, language: string): string {
  try {
    return new Date(ms).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(ms).toLocaleString();
  }
}
