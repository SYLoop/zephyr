import { when } from '../src/time';

describe('when', () => {
  const now = new Date(2026, 11, 8, 14, 0).getTime(); // Tue 8 Dec 2026, 2:00 PM local
  it('today: the time alone', () => expect(when(new Date(2026, 11, 8, 9, 5).getTime(), now)).toBe('9:05 AM'));
  it('within a week, either way: weekday and time', () => {
    expect(when(new Date(2026, 11, 9, 9, 5).getTime(), now)).toBe('Wed 9:05 AM');
    expect(when(new Date(2026, 11, 4, 18, 30).getTime(), now)).toBe('Fri 6:30 PM');
  });
  it('no time: Soon, in sentence case', () => expect(when(undefined, now)).toBe('Soon'));
  it('further: month and day', () => expect(when(new Date(2026, 2, 3, 9, 0).getTime(), now)).toBe('Mar 3'));
});
