/** The models there are to choose from, as the Fuse Box shows them (BrainPicker.tsx). */
export type ModelChoice = { id: string; name: string; sees: boolean; message: number | null; tried: boolean; leaves: string | null };

/** What one message costs, rounded the way a person would say it. */
export function costWords(dollars: number | null): string {
  if (dollars === null) return 'cost not known';
  if (dollars === 0) return 'free';
  const cents = dollars * 100;
  if (cents < 0.1) return 'under 0.1¢ a message';
  return `about ${cents < 0.95 ? cents.toFixed(1) : Math.round(cents)}¢ a message`;
}

/** Those we haven't tried, by any words of their name, in any order. The first twenty. */
export function find(models: ModelChoice[], search: string): ModelChoice[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return models.filter((m) => !m.tried && words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w))).slice(0, 20);
}
