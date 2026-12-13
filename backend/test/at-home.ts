/**
 * Every test runs in our house: the dates they pin are Singapore dates
 * (shared/place.ts) and the names are ours. A test about another house settles
 * its own.
 */
import { beforeEach } from "vitest";
import { settleHere } from "../src/house-place";

const home = () => settleHere({ house_name: "Lantern House", companion_name: "Robin", user_name: "Alex", companion_role: "companion", timezone: "Asia/Singapore" }, Infinity);
home();
beforeEach(home);
