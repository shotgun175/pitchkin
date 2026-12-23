/**
 * Pitchkin's own category codes, parent.sub (spec 7.6; plan 1c settles spec 18.5's table). The
 * grouping and the words are Pitchkin's; the names people see are translated in the app. A bill
 * stores a subcategory code and the parent is derived. Codes are only ever added: a phone that
 * meets a code it does not know shows other.general, and the Worker refuses unknown codes.
 */
export const CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  food: ['groceries', 'eating_out', 'coffee', 'drinks', 'snacks'],
  home: ['rent', 'repairs', 'furniture', 'supplies', 'cleaning'],
  bills: ['power', 'water', 'heating', 'internet', 'phone', 'trash'],
  travel: ['flights', 'lodging', 'car_rental', 'fuel', 'transit', 'taxi', 'parking', 'tolls'],
  fun: ['events', 'games', 'sports', 'hobbies', 'streaming'],
  health: ['pharmacy', 'doctor', 'dental', 'fitness'],
  shopping: ['clothing', 'electronics', 'gifts', 'books'],
  family: ['childcare', 'school', 'pets'],
  money: ['fees', 'taxes', 'insurance'],
  other: ['general'],
};

/** The code for a bill with no better category, and for any code a phone does not know. */
export const DEFAULT_CATEGORY = 'other.general';

/** Every valid code. */
export const CATEGORY_CODES: ReadonlySet<string> = new Set(
  Object.entries(CATEGORIES).flatMap(([parent, subs]) => subs.map((sub) => `${parent}.${sub}`)),
);

/** Says whether a code is in the table. */
export function isCategory(code: string): boolean {
  return CATEGORY_CODES.has(code);
}

/** The code to show for a stored code: itself when known, other.general otherwise (spec 7.6). */
export function shownCategory(code: string): string {
  return isCategory(code) ? code : DEFAULT_CATEGORY;
}

/** The parent of the code to show, such as food for food.groceries. */
export function parentCategory(code: string): string {
  return shownCategory(code).split('.')[0] as string;
}
