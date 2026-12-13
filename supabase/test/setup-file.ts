/** Writes supabase/setup.sql from the room files. */
import { writeFile } from "node:fs/promises";
import { SETUP, setupFile } from "./rooms.ts";

await writeFile(SETUP, await setupFile());
console.log("supabase/setup.sql written.");
