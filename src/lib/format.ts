/** Space number format ('IT' | 'EN') → Intl locale. */
export const localeFor = (format: string | null | undefined) =>
	format === 'EN' ? 'en-US' : 'it-IT';

/** Pure DATE (YYYY-MM-DD) → DD/MM/YYYY, without timezone shifts from `new Date()`. */
export function formatDate(dateStr: string): string {
	const [y, m, d] = dateStr.split('-');
	return `${d}/${m}/${y}`;
}

/** Timestamp → DD/MM/YYYY · HH:MM in local time. */
export function formatDateTime(isoStr: string): string {
	const d = new Date(isoStr);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
