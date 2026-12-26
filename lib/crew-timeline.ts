// All widths are CSS pixels. Give desktop users whole weeks between the
// frozen columns, including the weekly totals. Touch grids can pan by day.
export function timelineLayout(width: number, mobile: boolean) {
  const compact = mobile || width < 720;
  const name = compact ? 136 : width < 1100 ? 188 : 216;
  const totals = compact ? 0 : 192;
  const space = Math.max(1, width - name - totals);
  const count = Math.max(1, Math.floor(space / 308));
  const week = compact ? 356 : Math.floor(space / count);
  const day = compact ? 44 : Math.floor(week / 8);
  return { compact, name, totals, space, week, day, summary: week - day * 7 };
}
