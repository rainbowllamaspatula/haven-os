/** "YYYY-MM-DD" that is a real calendar date, or null. Never builds a local Date. */
export function validDate(value: string): string | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
	if (!m) return null;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const probe = new Date(Date.UTC(y, mo - 1, d));
	return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d
		? `${m[1]}-${m[2]}-${m[3]}`
		: null;
}
