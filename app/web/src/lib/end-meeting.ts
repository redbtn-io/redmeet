/** What every place says that asks for the end and does not get it. */
export const NOT_ENDED = 'The meeting has not ended';

/**
 * Ends a meeting for everyone, from the host's browser. Null
 * once it has ended, else why it has not, in words: until
 * then everybody else goes on talking, and the host must not
 * be left to think otherwise.
 */
export async function endMeeting(bookingId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/v0/bookings/${bookingId}/moderate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'end' }),
      // Longer than the server takes to stop a recording first.
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return null;
    const { error } = (await res.json().catch(() => ({}))) as { error?: unknown };
    return typeof error === 'string' ? error : 'Something went wrong on our side.';
  } catch {
    return 'The server did not answer. Check your connection.';
  }
}
