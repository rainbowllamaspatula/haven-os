/**
 * A recipe's form, in its two shapes (RecipeForm in parts.tsx is the screen):
 *
 *   RecipeValues  what the form holds (amounts are the text in their boxes)
 *   RecipeBody    what a save sends
 *
 * The form sends only what she changed (changedFields.ts), worked out by
 * comparing two RecipeBodys: the one the form opened with and the one it
 * holds now. So an untouched form must come out the same both ways, or it
 * would send parts she never touched. The ingredients are one part: the
 * Worker replaces the whole list when it is sent, so before this an
 * untouched list was sent back over whatever Jay had added to it.
 *
 * No screen in this file, so it can be tested.
 */
import type { RecipeDetail, RecipeSlot, Tracking } from './data';

export type IngDraft = { item: string; amount: string; is_sprinkle: boolean; newTracking?: Tracking };

export type RecipeValues = {
  name: string;
  spoons: number;
  minutes: number;
  slots: RecipeSlot[];
  workLunch: boolean;
  steps: string;
  notes: string;
  ings: IngDraft[];
};

export type IngBody = { item: string; amount: number | null; is_sprinkle: boolean; tracking?: Tracking };

export type RecipeBody = {
  name: string;
  spoons: number;
  minutes: number;
  slots: RecipeSlot[];
  work_lunch: boolean;
  steps: string;
  notes: string;
  ingredients: IngBody[];
};

/** The form for a recipe, or a blank one. */
export const valuesOfRecipe = (recipe: RecipeDetail | null): RecipeValues => ({
  name: recipe?.name ?? '',
  spoons: recipe?.spoons ?? 2,
  minutes: recipe?.minutes ?? 15,
  slots: recipe?.slots ?? ['dinner'],
  workLunch: recipe?.work_lunch ?? false,
  steps: recipe?.steps ?? '',
  notes: recipe?.notes ?? '',
  ings: recipe?.ingredients.map((i) => ({ item: i.name, amount: i.amount === null ? '' : String(i.amount), is_sprinkle: i.is_sprinkle })) ?? [],
});

/**
 * What a save sends for that form. `known` says whether the pantry already
 * has an item by that name; one it doesn't have is sent with how to track it,
 * so the Worker can add it alongside.
 */
export const bodyOf = (v: RecipeValues, known: (name: string) => boolean): RecipeBody => ({
  name: v.name.trim(),
  spoons: v.spoons,
  minutes: v.minutes,
  slots: v.slots,
  work_lunch: v.workLunch,
  steps: v.steps,
  notes: v.notes,
  ingredients: v.ings
    .filter((i) => i.item.trim())
    .map((i) => ({
      item: i.item.trim(),
      amount: i.amount.trim() === '' ? null : Number(i.amount),
      is_sprinkle: i.is_sprinkle,
      ...(known(i.item) ? {} : { tracking: i.newTracking ?? 'servings' }),
    })),
});

/** A recipe as the house holds it, in the terms a save is sent in. */
export const bodyOfRecipe = (recipe: RecipeDetail, known: (name: string) => boolean): RecipeBody => bodyOf(valuesOfRecipe(recipe), known);

/** Back into the form (after she has chosen between hers and the latest). */
export const valuesOfBody = (b: RecipeBody): RecipeValues => ({
  name: b.name,
  spoons: b.spoons,
  minutes: b.minutes,
  slots: b.slots,
  workLunch: b.work_lunch,
  steps: b.steps,
  notes: b.notes,
  ings: b.ingredients.map((i) => ({
    item: i.item,
    amount: i.amount === null ? '' : String(i.amount),
    is_sprinkle: i.is_sprinkle,
    ...(i.tracking ? { newTracking: i.tracking } : {}),
  })),
});

/** Each part in plain words, for "… changed while you had it open". */
export const RECIPE_WORDS: Record<keyof RecipeBody, string> = {
  name: 'the name',
  spoons: 'the spoons',
  minutes: 'the rough time',
  slots: 'what it is good for',
  work_lunch: 'work lunch',
  steps: 'the steps',
  notes: 'the notes',
  ingredients: 'the ingredients',
};
