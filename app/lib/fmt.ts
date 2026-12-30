// Czech formatting for every number the app shows: a no-break space between thousands
// (1 280 kcal), a decimal comma (47,5 kg), a plain hyphen for ranges and minus (355-590).
// The data module has no clock: times come from the server's ISO strings, which carry
// their offset, or from the view.

const NBSP = ' ';

/** A whole number, grouped by thousands: 1280 is "1 280". */
export function int(n: number): string {
  const r = Math.round(n);
  const digits = String(Math.abs(r));
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += NBSP;
    out += digits[i];
  }
  return (r < 0 ? '-' : '') + out;
}

/** A decimal with a comma, its trailing zeros dropped: 47.5 is "47,5", 45 is "45". */
export function dec(n: number, digits = 1): string {
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  const whole = Math.trunc(Math.abs(r));
  let frac = Math.round((Math.abs(r) - whole) * f);
  let fracText = frac === 0 ? '' : String(frac).padStart(digits, '0').replace(/0+$/, '');
  if (frac === f) { frac = 0; fracText = ''; }
  return (r < 0 ? '-' : '') + int(whole) + (fracText ? ',' + fracText : '');
}

/** A change with its sign: "+0,3", "-0,3", "0". */
export function signed(n: number, digits = 1): string {
  const text = dec(n, digits);
  return n > 0 && text !== '0' ? '+' + text : text;
}

export const kcal = (n: number) => `${int(n)}${NBSP}kcal`;
export const grams = (n: number) => `${int(n)}${NBSP}g`;
export const kg = (n: number) => `${dec(n)}${NBSP}kg`;
export const span = (lo: number, hi: number) => (Math.round(lo) === Math.round(hi) ? int(lo) : `${int(lo)}-${int(hi)}`);

/** Money in dollars with a comma: 3.9 is "3,90 $". */
export function usd(n: number): string {
  const cents = Math.round(n * 100);
  return `${int(Math.trunc(cents / 100))},${String(Math.abs(cents % 100)).padStart(2, '0')}${NBSP}$`;
}

/** The wall time an ISO string with offset names, "21:04" or "1:30". */
export function hm(iso: string | undefined): string {
  if (!iso || iso.length < 16) return '';
  const h = Number(iso.slice(11, 13));
  return `${h}:${iso.slice(14, 16)}`;
}

export function ms(iso: string | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}

const WEEKDAYS = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];

/** "neděle 14. 12." for a day key. */
export function dayLabel(dayKey: string): string {
  const t = Date.parse(`${dayKey}T12:00:00Z`);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}. ${d.getUTCMonth() + 1}.`;
}

/** "14. 12." from an ISO date or day key. */
export function dateShort(isoOrDay: string | undefined): string {
  if (!isoOrDay || isoOrDay.length < 10) return '';
  return `${Number(isoOrDay.slice(8, 10))}. ${Number(isoOrDay.slice(5, 7))}.`;
}

/** A length in m:ss, "0:12". */
export function clock(durationMs: number | undefined): string {
  const s = Math.max(0, Math.round((durationMs ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** An instant from the view (epoch ms and its zone's offset in minutes east of UTC) as
 * ISO 8601 with that offset: "2026-12-14T21:04:00+01:00". */
export function isoWithOffset(epochMs: number, offsetMin: number): string {
  const local = new Date(epochMs + offsetMin * 60000).toISOString().slice(0, 19);
  const sign = offsetMin >= 0 ? '+' : '-';
  const a = Math.abs(Math.round(offsetMin));
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** Czech plural: 1 den, 2 dny, 5 dní. */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n);
  return a === 1 ? one : a >= 2 && a <= 4 ? few : many;
}

/** "Sonnet 5.5" for "claude-sonnet-5-5", "GPT-6.2 Sol" for "gpt-6.2-sol". */
export function modelLabel(id: string, known?: { id: string; label: string }[]): string {
  const hit = known?.find((m) => m.id === id);
  if (hit) return hit.label;
  if (id.startsWith('claude-')) {
    const parts = id.slice(7).split('-');
    const name = parts.filter((p) => !/^\d+$/.test(p)).map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');
    const version = parts.filter((p) => /^\d+$/.test(p)).join('.');
    return version ? `${name} ${version}` : name;
  }
  if (id.startsWith('gpt-')) {
    const [, version, ...rest] = id.split('-');
    return `GPT-${version}${rest.length ? ' ' + rest.map((p) => p[0].toUpperCase() + p.slice(1)).join(' ') : ''}`;
  }
  return id;
}

/** A fraction as the sheet's quarter: "½". */
export function quarter(f: number): string {
  if (f <= 0) return '0';
  if (Math.abs(f - 0.25) < 0.01) return '¼';
  if (Math.abs(f - 0.5) < 0.01) return '½';
  if (Math.abs(f - 0.75) < 0.01) return '¾';
  if (f >= 0.99) return '1';
  return `${Math.round(f * 100)}${NBSP}%`;
}
