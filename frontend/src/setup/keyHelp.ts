/**
 * What each key is for and how to get one, in the words of the page it's made on.
 * Checked against those pages in December 2026. If a site changes its buttons,
 * this is the place to change.
 */
export type Field = { key: string; label: string; placeholder: string; secret: boolean };
export type KeyHelp = {
  /** Whose key it is. */
  name: string;
  /** What it does for the house. */
  what: string;
  /** Where to make it. */
  link: { to: string; says: string };
  /** What to do there, one thing at a time. **Bold** is what it says on the page. */
  steps: string[];
  /** What it costs, said before they've made an account. */
  cost: string;
  fields: Field[];
};

export const KEY_HELP: Record<string, KeyHelp> = {
  ANTHROPIC_API_KEY: {
    name: 'Anthropic',
    what: "This is how your companion thinks and talks. It's the only key your house can't open without.",
    link: { to: 'https://platform.claude.com/settings/keys', says: 'your Anthropic keys' },
    steps: [
      'Sign in, or make an account.',
      'Press **Create key**, and name it Haven.',
      'Copy the key, and paste it here.',
      "Under **Billing**, add some credit. Without any, the key works but your companion can't answer.",
    ],
    cost: 'You pay Anthropic for what you use.',
    fields: [{ key: 'ANTHROPIC_API_KEY', label: 'Anthropic key', placeholder: 'sk-ant-…', secret: true }],
  },
  OPENROUTER_API_KEY: {
    name: 'OpenRouter',
    what: 'With it, your companion keeps memories, and finds the right one again later.',
    link: { to: 'https://openrouter.ai/settings/keys', says: 'your OpenRouter keys' },
    steps: ['Sign in, or make an account.', 'Make a new key, and name it Haven.', 'Copy the key, and paste it here.', 'Under **Credits**, add a little credit.'],
    cost: 'Keeping memories costs very little.',
    fields: [{ key: 'OPENROUTER_API_KEY', label: 'OpenRouter key', placeholder: 'sk-or-…', secret: true }],
  },
  ELEVENLABS_API_KEY: {
    name: 'ElevenLabs',
    what: 'With it, your companion can send you voice notes.',
    link: { to: 'https://elevenlabs.io/app/developers/api-keys', says: 'your ElevenLabs keys' },
    steps: [
      'Sign in, or make an account.',
      'Make a new key, and name it Haven. If it asks what the key may do, allow **Text to Speech**, and **Voices** to read.',
      'Copy the key, and paste it here.',
    ],
    cost: 'ElevenLabs has a free plan to try it with.',
    fields: [{ key: 'ELEVENLABS_API_KEY', label: 'ElevenLabs key', placeholder: 'sk_…', secret: true }],
  },
  NOTION_TOKEN: {
    name: 'Notion',
    what: 'This lets your house read and add to the Notion pages you choose, and no others.',
    link: { to: 'https://app.notion.com/developers/connections', says: "Notion's connections page" },
    steps: [
      'Press **New connection**, and name it Haven.',
      'Under **Authentication method**, choose **API token**. Press **Create connection**.',
      'On the **Content access** tab, choose the pages and databases your house may use.',
      'On the **Configuration** tab, copy the **API token**, and paste it here.',
    ],
    cost: "It's free.",
    fields: [{ key: 'NOTION_TOKEN', label: 'Notion token', placeholder: 'ntn_…', secret: true }],
  },
  GETIMG_API_KEY: {
    name: 'getimg',
    what: 'This makes the pictures.',
    link: { to: 'https://getimg.ai/app/developer/api-keys', says: 'your getimg keys' },
    steps: ['Sign in, or make an account.', 'Make a new key, and name it Haven.', 'Copy the key, and paste it here.'],
    cost: 'Each picture costs a little.',
    fields: [{ key: 'GETIMG_API_KEY', label: 'getimg key', placeholder: 'key-…', secret: true }],
  },
  HA_MCP_URL: {
    name: 'Home Assistant',
    what: 'This lets your house see and use your lights, speakers and vacuum.',
    link: { to: 'https://www.home-assistant.io/integrations/mcp_server/', says: "Home Assistant's own guide" },
    steps: [
      'In Home Assistant, open **Settings**, then **System**, then **AI**. If **Model Context Protocol** has an **Enable** button, press it.',
      'Next to **Main URL**, press **Copy URL**, and paste it here. It has to be one that works when you are away from home, so it starts with https.',
      'For the token, press your name, then **Security**. Under **Long-lived access tokens**, press **Create token**, and copy it.',
    ],
    cost: "It's free, if you already have Home Assistant.",
    fields: [
      { key: 'HA_MCP_URL', label: 'Main URL', placeholder: 'https://…/api/mcp', secret: false },
      { key: 'HA_TOKEN', label: 'Long-lived access token', placeholder: 'paste the token', secret: true },
    ],
  },
};
