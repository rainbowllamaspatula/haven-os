import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inFormWords, notionIdIn } from '../src/fusebox/notionIds.ts';

const ID = '0a1b2c3d4e5f40718293a4b5c6d7e8f9';

describe('a Notion id pasted into the Workshop mappings', () => {
  it('is kept as it is when it is just the id, with or without dashes', () => {
    assert.equal(notionIdIn(ID), ID);
    assert.equal(notionIdIn('0a1b2c3d-4e5f-4071-8293-a4b5c6d7e8f9'), '0a1b2c3d-4e5f-4071-8293-a4b5c6d7e8f9');
  });

  it('is taken out of a copied Notion link', () => {
    assert.equal(notionIdIn(`https://www.notion.so/My-HQ-${ID}?pvs=4`), ID);
    // A database's link ends with its view: the database is the one wanted.
    assert.equal(notionIdIn(`https://www.notion.so/space/${ID}?v=0123456789abcdef0123456789abcdef`), ID);
  });

  it('loses a stray space or an invisible character', () => {
    assert.equal(notionIdIn(` ${ID}\u200B `), ID);
    assert.equal(notionIdIn(`\uFEFF${ID}`), ID);
  });

  it('is left alone when there is no id in it, for the house to say why', () => {
    assert.equal(notionIdIn('not an id'), 'not an id');
  });
});

describe("the house's message about a mapping", () => {
  it('names the field the way the form does', () => {
    const fields = [
      { key: 'jayhq_page', label: "The companion's HQ root (page)" },
      { key: 'snugglezone_page', label: 'Workspace root (page)' },
    ];
    assert.equal(
      inFormWords('jayhq_page must be a Notion id (uuid, dashes optional)', fields),
      `"The companion's HQ root (page)" must be a Notion id (uuid, dashes optional)`,
    );
    assert.equal(inFormWords('Something else went wrong.', fields), 'Something else went wrong.');
  });
});
