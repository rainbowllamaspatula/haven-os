/**
 * Every room's stylesheet, in one fixed order.
 *
 * A room's code arrives when it's first opened, but its styles come with the
 * app. If each sheet came with its room they'd be added in whatever order the
 * rooms were opened, and where two sheets style the same thing the later one
 * wins: the same room could look different depending on where you'd been.
 *
 * A new sheet goes here as well as in its own file; test/roomStyles.test.ts
 * fails if one is missing.
 */
import './notion.css';
// The Fuse Box's.
import './hearth/house.css';
import './kitchen/kitchen.css';
import './wardrobe/dressing.css';
import './noticeboard.css';
import './houseKeeping.css';
import './brainPicker.css';
// Last: this house's own look has the final word.
import './lantern.css';
