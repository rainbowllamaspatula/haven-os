/**
 * What the Kitchen's shopping list says in a house without Home Assistant. It
 * isn't a failure: the Kitchen's own list is the only one. The Worker says it
 * (backend/src/kitchen/shopping.ts), and the app knows it when it sees it.
 */
export const NO_HOME_ASSISTANT = "Home Assistant isn't set up, so the list lives only in the Kitchen.";
