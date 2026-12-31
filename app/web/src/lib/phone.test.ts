import { describe, expect, it } from 'vitest';

import { isWholePhone, phoneText } from './phone';

/** What the field shows after the last of these keys. */
const typing = (keys: string) => [...keys].reduce((shown, key) => phoneText(shown + key), '');

describe('the phone number on the booking form', () => {
  it('writes itself while it is typed', () => {
    expect(['2', '212', '2125', '2125550', '212555012345'].map(phoneText)).toEqual([
      '2', '212', '(212) 5', '(212) 555-0', '(212) 555-0123',
    ]);
    expect(typing('2125550123')).toBe('(212) 555-0123');
  });

  it('can be taken back a key at a time', () => {
    let shown = '(212) 555-0123';
    for (let i = 0; i < 20; i += 1) shown = phoneText(shown.slice(0, -1));
    expect(shown).toBe('');
  });

  it.each(['+1 (212) 555-0123', '+12125550123', ' +1 212 555 0123', '1-212-555-0123', '12125550123', '212.555.0123'])(
    'takes %s for a number from here',
    (filled) => {
      expect(phoneText(filled)).toBe('(212) 555-0123');
      expect(typing(filled)).toBe('(212) 555-0123');
      expect(isWholePhone(phoneText(filled))).toBe(true);
    },
  );

  it.each(['+44 20 7946 0958', '+33 1 23 45 67 89', '+47 22 12 34 56', '020 7946 0958', '0113 496 0000'])(
    'leaves %s as it is',
    (filled) => {
      expect(phoneText(filled)).toBe(filled);
      expect(typing(filled)).toBe(filled);
      expect(isWholePhone(filled)).toBe(true);
    },
  );

  it('writes 00 as +', () => {
    expect(phoneText('0044 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(typing('0044 20 7946 0958')).toBe('+44 20 7946 0958');
  });

  it('is never longer than a booking takes', () => {
    expect(phoneText(`+44 ${'1 '.repeat(40)}`)).toHaveLength(30);
  });

  it.each(['212', '(212) 555-012', '+', '+1', '+1212555012', '(121) 255-5012', '+44 20 79', '020 79'])(
    'knows that %s is not a whole number',
    (phone) => expect(isWholePhone(phone)).toBe(false),
  );
});
