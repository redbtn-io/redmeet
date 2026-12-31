/** The phone number on the booking form. */

/** The longest number the booking takes. */
const MAX = 30;

const digitsOf = (phone: string) => phone.replace(/\D/g, '');

/** From another country, or written the way another country writes its own. */
const isForeign = (phone: string) => /^(\+(?!1)|0)/.test(phone);

/**
 * A number as it is typed, pasted, or filled in by the browser.
 * One from North America is written (212) 555-0123, and loses
 * the +1 that a contact card has. Any other stays as it came,
 * with + for the 00 that many write instead.
 */
export function phoneText(value: string): string {
  const typed = value.trimStart().replace(/^00/, '+');
  if (isForeign(typed)) return typed.slice(0, MAX);
  const digits = digitsOf(typed);
  // Not known yet whether it goes on as +1 or as +44, or a + that is on its way out.
  if (typed.startsWith('+') && digits.length < 11) return typed.slice(0, MAX);
  const ours = digits.length > 10 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ours.length <= 3) return ours;
  return `(${ours.slice(0, 3)}) ${ours.slice(3, 6)}${ours.length > 6 ? `-${ours.slice(6, 10)}` : ''}`;
}

/** Whether nothing is missing from it, as far as that can be told. */
export function isWholePhone(phone: string): boolean {
  const digits = digitsOf(phone);
  if (isForeign(phone)) return digits.length >= 8;
  // Still with its country code, it lacks a digit at the end.
  return !phone.startsWith('+') && !digits.startsWith('1') && digits.length === 10;
}
