/**
 * The rooms an owner picks from: at setup, and afterwards on the Fuse Box's Rooms
 * page. The Front Room isn't on the list, because a house always has it.
 *
 * Each one is a row in the drawer (`rows` in rooms.ts) and a file in
 * supabase/rooms, which makes its tables when it's added.
 */
export type HouseRoom = {
	/** Its row in the `rooms` table, and the name of its file. */
	id: string;
	name: string;
	icon: string;
	/** What it's for. */
	what: string;
	/** What it needs before it can do anything. */
	needs: string;
};

export const HOUSE_ROOMS: readonly HouseRoom[] = [
	{
		id: "noticeboard",
		name: "The Noticeboard",
		icon: "ti-pin",
		what: "Today at a glance, where the house opens: your companion's pinned note, what's on, tasks, meals and the latest journal entry.",
		needs: "Needs nothing. Each card shows what your other rooms have.",
	},
	{
		id: "workshop",
		name: "The Workshop",
		icon: "ti-tools",
		what: "Your projects, pages and lists from Notion, laid out how you like, with your calendar beside them.",
		needs: "Needs a Notion token.",
	},
	{
		id: "hearth",
		name: "The Hearth",
		icon: "ti-home",
		what: "Your lights, scenes, speakers and vacuum.",
		needs: "Needs Home Assistant, and an address and token for it.",
	},
	{
		id: "kitchen",
		name: "The Kitchen",
		icon: "ti-tools-kitchen-2",
		what: "Your recipes, what's in the cupboards, a meal plan and a shopping list, and what's for dinner tonight.",
		needs: "Needs nothing. With the Hearth, its shopping list is Home Assistant's too.",
	},
	{
		id: "wardrobe",
		name: "The Dressing Room",
		icon: "ti-hanger",
		what: "Your clothes, saved outfits and packing lists, and what to wear for the weather.",
		needs: "Needs nothing. With the Gallery, your companion can picture you in your own clothes.",
	},
	{
		id: "gallery",
		name: "The Gallery",
		icon: "ti-photo",
		what: "Pictures you and your companion make, kept in one place.",
		needs: "Needs a getimg key. Each picture costs a little.",
	},
];
