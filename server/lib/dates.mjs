const vietnam = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });

export const vietnamDay = date => vietnam.format(date);

export function shiftDay(day, offset) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export const dayStart = day => new Date(`${day}T00:00:00+07:00`).toISOString();

export function dayWindow(day) {
  return {
    startDate: dayStart(day),
    endDate: new Date(Date.parse(dayStart(shiftDay(day, 1))) - 1).toISOString(),
  };
}
