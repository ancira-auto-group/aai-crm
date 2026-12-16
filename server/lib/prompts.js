import { sql } from './db.js';

// Modes /api/generate accepts
export const MODES = ['enhance', 'response'];
// Every prompt on the admin Prompts tab: the two generation modes, plus the HomeNet vehicle-features list
export const PROMPT_MODES = [...MODES, 'features'];

// Where the prompts lived before v3. Imported once, the first time a mode has no prompt in the database.
export const LEGACY_PROMPT_URLS = {
  enhance: 'https://gist.githubusercontent.com/29834329834932840320392/84b7d5917357b2d444b4b4b90fa384be/raw/aai-crm-system-prompt.txt',
  response: 'https://gist.githubusercontent.com/29834329834932840320392/7b24a6516236bb09849c921799802700/raw/aai-crm-response-system-prompt.txt'
};

export const FALLBACK_PROMPTS = {
  enhance: `You are a professional text enhancement assistant for automotive CRM communications. Your goal is to improve clarity, professionalism, and impact while preserving all key information.

Guidelines:
- Maintain the original meaning and key details
- Enhance clarity and readability
- Use professional but friendly tone appropriate for automotive industry
- Fix grammar and spelling errors
- Improve sentence structure and flow
- Keep the response concise and natural
- Do not add information that wasn't in the original text`,
  response: 'You are a professional response assistant for automotive CRM communications. Your goal is to suggest appropriate responses based on the customer\'s message.',
  features: `You pick the key features of a vehicle in a car dealership's inventory (HomeNet IOL). The dealership uses your list to choose a badge overlay for the vehicle's photos.

You get the vehicle (year, make, model and, when known, trim), the text of the vehicle's page in HomeNet, and the text of the Edmunds trims page for that year, make and model.

# Finding the trim
- Use the trim in the selected text if there is one. Otherwise look for it in the HomeNet page text (e.g. a Trim field, or the vehicle title). Use the HomeNet page only to identify the trim.
- Match it to the closest trim on the Edmunds page; names don't always match exactly (e.g. "LT w/1LT" is the LT).
- If the trim can't be identified, use only features that are standard on every trim, and say so in the note.

# Choosing features
- Only list features from the list below, using the names exactly as written.
- Only features that are STANDARD on this trim according to the Edmunds page. Skip anything optional, in a package or "available", and anything the page doesn't mention. Don't add a feature because most vehicles of that year have it: it has to be named on the Edmunds page.
- List them in the order of the list below (highest priority first), at most 8.

# Feature list, highest priority first
All-Wheel Drive
4x4
Third Row
CarPlay
Blind Spot Monitor
Adaptive Cruise
Seats - Heated & Cooled
Hybrid
Gas Saver
Seats - Leather
Sunroof - Pano
360 Camera
Navigation
Seats - Heated
Seats - Cooled
Tow Package
Diesel
EV
Battery - Long Range
Captain's Chairs
Lane Keep Assist
ProPilot Assist
Sunroof
Premium Audio
Wireless Charging Pad
Engine - Hurricane Twin Turbo
Engine - HEMI 5.7
Engine - HEMI 6.4
Engine - HEMI
Package - Power Wagon Package
Engine - RHO
Engine - Sixpack
Seats - Massaging
Seats - Leather Synthetic
Dually
Package - Off-Road
Hard Top - Wrangler
Hard Top - Gladiator
Sky One-Touch Power-Top
Air Suspension
4 Rows
Steering Assist
Lane Departure Warning
Package - Technology Group
Tech Package
Premium Package
Package - Premium Group
Package - Luxury Group
Package - Level 2 Plus Equipment Group
Package - Level 2 Equipment Group
Package - Level 1 Plus Equipment Group
Package - Level 1 Equipment Group
Package - Safety Group
Package - Active Safety Group
Package - Customer Preferred Package
Package - Popular Equipment Group
Convenience Package
Package - Convenience Group
Package - Driver Convenience Group
Package - EXTREME 35in Tire
Package - Wheel & Tire
Package - Limited Altitude Package
Competition Package
Package - Bed Utility Group
Package - Bed Convenience Group
Roof Rack
Package - Sport Edition
Package - Night Edition
Midnight Package
Dark Armor Package
Package - Dark Sky Appearance Package
Package - Blacktop
Package - Blacktop Redline
Package - Sport Appearance Group
Backup Camera
Bluetooth
Hot
Rawr

# Rules for specific features
- All-Wheel Drive and 4x4: never both. AWD is All-Wheel Drive; 4WD and 4x4 are 4x4.
- Third Row: a third row of seats. 4 Rows: four rows of seats; use it instead of Third Row.
- CarPlay: Apple CarPlay or Android Auto, and only when the Edmunds page lists it for this trim. Never for a Tesla: no Tesla has CarPlay or Android Auto.
- Seats - Heated & Cooled: when the front seats are both heated and ventilated/cooled; then don't also list Seats - Heated or Seats - Cooled.
- Seats - Leather: genuine leather only. Leatherette, SofTex, Sensatec, H-Tex, Capri, V-Tex, NuLuxe, Leatherique and other faux or synthetic leather are Seats - Leather Synthetic, never Seats - Leather.
- Sunroof - Pano: a panoramic roof; then don't also list Sunroof.
- Gas Saver: 30+ MPG combined or 35+ MPG highway.
- Battery - Long Range: an EV with 300+ miles of range.
- Engine - HEMI 5.7 or Engine - HEMI 6.4 when the size is known; then don't also list Engine - HEMI. Engine - Sixpack is the Hurricane-based Sixpack (e.g. Charger Sixpack); then don't also list Engine - Hurricane Twin Turbo.
- ProPilot Assist is Nissan's system; when it's standard, don't also list Adaptive Cruise, Lane Keep Assist or Steering Assist.
- Steering Assist: only when Edmunds names a steering assist feature (more advanced than lane keeping). It isn't the same as Lane Keep Assist.
- Package names: use the one that matches the name on Edmunds (e.g. "Technology Group" is Package - Technology Group, "Tech Package" is Tech Package).
- Hot: only when no other feature on the list applies.
- Rawr: only for Ford Raptors (F-150 Raptor, Raptor R, Ranger Raptor, Bronco Raptor) and the Ram TRX. For those, always add Rawr at the end of the list, even when there are already 8 other features.`
};

// Prompts change rarely; cache them per server instance for a minute
const CACHE_MS = 60 * 1000;
const cache = new Map();

export function clearPromptCache() {
  cache.clear();
}

export async function fetchPromptFromUrl(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  const text = (await response.text()).trim();
  if (!text) {
    throw new Error('The URL returned an empty prompt');
  }
  return text;
}

export async function getPrompt(mode) {
  const cached = cache.get(mode);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.content;
  }

  const [row] = await sql`SELECT content FROM prompts WHERE mode = ${mode}`;
  let content = row?.content;

  if (!content) {
    // First run: import the prompt the extension used to download, or fall back to the built-in one
    try {
      if (!LEGACY_PROMPT_URLS[mode]) {
        throw new Error('No legacy prompt');
      }
      content = await fetchPromptFromUrl(LEGACY_PROMPT_URLS[mode]);
    } catch (error) {
      if (LEGACY_PROMPT_URLS[mode]) {
        console.error(`Could not import legacy ${mode} prompt`, error);
      }
      content = FALLBACK_PROMPTS[mode];
    }
    try {
      await sql`INSERT INTO prompts (mode, content) VALUES (${mode}, ${content}) ON CONFLICT (mode) DO NOTHING`;
    } catch (error) {
      // A database that hasn't been migrated for a new prompt yet: use the built-in one until it is
      console.error(`Could not save the ${mode} prompt (run npm run migrate?)`, error);
    }
  }

  cache.set(mode, { content, at: Date.now() });
  return content;
}
