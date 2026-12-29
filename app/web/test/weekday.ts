/**
 * A weekday at least `days` from now, as the date in New York,
 * where the test hosts are. Picked at midday there: the clock of the
 * machine may already be a day ahead, and its Monday a Sunday in New York.
 */
export function weekdayAhead(days: number): string {
  const day = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  day.setUTCHours(17, 0, 0, 0);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
  return day.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}
