/**
 * What each key is for and how to get one, in the words of the page it's made on.
 * Walked on the real pages on 19 December 2026 (Scratch Test 4), all but Home Assistant. If a site changes its buttons,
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
  /** What to do there, one thing at a time, as Step.tsx shows it. **Bold** is what it says on the page. */
  steps: string[];
  /** What it costs, said before they've made an account. */
  cost: string;
  fields: Field[];
};

export const KEY_HELP: Record<string, KeyHelp> = {
  ANTHROPIC_API_KEY: {
    name: 'Anthropic',
    what: 'This is how your companion thinks and talks.',
    link: { to: 'https://platform.claude.com/settings/keys', says: 'your Anthropic keys' },
    steps: [
      "Sign in, or make an account.",
      "Press **Create key**. If it asks where your code runs, choose **Somewhere else**.",
      "Name it Haven. Change **Expires** to **Never**, or your companion goes quiet on the day it runs out. The yellow warning is normal.",
      "Press **Create key**, copy the key, and paste it here.",
      "On the [billing page](https://platform.claude.com/settings/billing), add some credit. Without any, the key works but your companion can't answer.",
    ],
    cost: 'You pay Anthropic for what you use.',
    fields: [{ key: 'ANTHROPIC_API_KEY', label: 'Anthropic key', placeholder: 'sk-ant-…', secret: true }],
  },
  OPENROUTER_API_KEY: {
    name: 'OpenRouter',
    what: 'With it, your companion keeps memories, and finds the right one again later.',
    link: { to: 'https://openrouter.ai/settings/keys', says: 'your OpenRouter keys' },
    steps: [
      "Sign in, or make an account. If you end up on their front page, open the link above again.",
      "Press **New key**, and name it Haven.",
      "For **Expiration**, choose **No expiration**. For **Credit limit**, choose **$50**. That's the most it may ever use, not what you pay.",
      "Press **Create**, copy the key, and paste it here.",
      "On the [credits page](https://openrouter.ai/settings/credits), add the smallest amount you can.",
    ],
    cost: "Memories cost next to nothing, so a little credit lasts a very long time.",
    fields: [{ key: 'OPENROUTER_API_KEY', label: 'OpenRouter key', placeholder: 'sk-or-…', secret: true }],
  },
  ELEVENLABS_API_KEY: {
    name: 'ElevenLabs',
    what: 'With it, your companion can send you voice notes.',
    link: { to: 'https://elevenlabs.io/app/developers/api-keys', says: 'your ElevenLabs keys' },
    steps: [
      "Sign in, or make an account.",
      "Press **Create Key**, and name it Haven. Leave **Expire After** on **Never**.",
      "It shows a long list, and you only need two things from it. Set **Text to Speech** to **Access**. Further down, set **Voices** to **Read**. Leave the rest on **No Access**.",
      "Press **Create Key**, copy the key, and paste it here.",
    ],
    cost: 'ElevenLabs has a free plan to try it with.',
    fields: [{ key: 'ELEVENLABS_API_KEY', label: 'ElevenLabs key', placeholder: 'sk_…', secret: true }],
  },
  NOTION_TOKEN: {
    name: 'Notion',
    what: 'This lets your house read and add to the Notion pages you choose, and no others.',
    link: { to: 'https://app.notion.com/developers/connections', says: "Notion's connections page" },
    steps: [
      "Sign in, or make an account.",
      "Press **New connection**, and name it Haven. Check that the workspace it shows is the one you want, because that can't be changed later.",
      "Leave **API token** and **No expiration** as they are, and press **Create connection**.",
      "On the **Content access** tab, press **Edit access**. Choose the pages and databases your house may use, and press **Save**.",
      "On the **Configuration** tab, copy the **API token**, and paste it here.",
    ],
    cost: "It's free.",
    fields: [{ key: 'NOTION_TOKEN', label: 'Notion token', placeholder: 'ntn_…', secret: true }],
  },
  GETIMG_API_KEY: {
    name: 'getimg',
    what: 'This makes the pictures.',
    link: { to: 'https://getimg.ai/app/developer/api-keys', says: 'your getimg keys' },
    steps: [
      "Sign in, or make an account.",
      "Press **Create key**, and name it Haven. Leave the date empty.",
      "Press **Create secret key**, copy the key, and paste it here.",
      "Under **Billing**, add some credit for the pictures.",
    ],
    cost: 'Each picture costs a little.',
    fields: [{ key: 'GETIMG_API_KEY', label: 'getimg key', placeholder: 'sk_…', secret: true }],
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

/**
 * The same OpenRouter key, when the companion thinks with it as well. It's used with every message, so a limit that never
 * starts again would stop it for good one day. Read off their page on 20 December 2026.
 */
export const OPENROUTER_TO_THINK: Pick<KeyHelp, 'steps' | 'cost'> = {
  steps: [
    'Sign in, or make an account. If you end up on their front page, open the link above again.',
    'Press **New key**, and name it Haven.',
    'For **Expiration**, choose **No expiration**.',
    'For **Credit limit**, choose **$50**, or more if you plan to talk a lot. For **Reset limit every...**, choose **Monthly**. That is the most the key may use in a month, not what you pay. If it runs out, your companion goes quiet until the next month, or until you raise the limit. You can do that at any time.',
    'Press **Create**, copy the key, and paste it here.',
    'On the [credits page](https://openrouter.ai/settings/credits), add some credit. Without any, the key works but your companion can\'t answer.',
  ],
  cost: 'You pay OpenRouter for what you use. You will see about what a message costs when you choose a model.',
};
