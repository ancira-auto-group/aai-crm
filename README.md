# AAI for CRM

A Chrome extension that improves and drafts messages on **VinSolutions CRM** pages with AI. Select text, click **Enhance** or **Reply**, and get a suggestion that you can tweak, regenerate and insert back into the CRM. In **HomeNet IOL**, it looks up a vehicle's key features on Edmunds.

Users sign in with an account their administrator creates. The OpenAI key, AI instructions (prompts) and usage tracking all live on a small server, so admins can see usage by **rooftop** and by **user**.

```
extension/   Chrome extension (Manifest V3, plain JavaScript, no build step)
server/      Accounts, admin page, usage tracking and OpenAI relay (Next.js on Vercel + Neon Postgres)
docs/        Prompt-writing guide, sample prompt, screenshots
scripts/     Repository tooling (version check)
```

## For users

1. Install the extension. Your administrator gives you the package, or for testing: `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose the `extension` folder.
2. Click the extension icon → **Sign In**, and sign in with the email and temporary password from your administrator.
3. Choose a new password when asked.
4. On a VinSolutions page, select at least 10 characters of text and click **Enhance** (improve your own text) or **Reply** (draft an answer to a customer's message). Shortcuts: **Alt+Shift+E** and **Alt+Shift+R**.
5. Tweak the result with **Mix It Up**, the quick tone buttons, or **Add Some Flair**, then **Copy & Close** (Ctrl/⌘+Enter) to put it back in the CRM.

In the VinSolutions SMS window, the AI also sees the last few texts in the conversation ("+ last N texts for context" appears in the window), so it knows what was already said. Select one of the texts to reply to it; only that text and the ones before it are used.

When the customer's message or the AI's suggestion is in Spanish, the window also shows an **English** translation under it, for people who don't read Spanish. It's a preview only: Copy & Close inserts the Spanish. If you edit a Spanish suggestion, click **Update translation** to refresh the preview.

Phone numbers, email addresses and Social Security numbers are replaced with placeholders before text leaves the browser. This applies to the conversation texts too.

At stores where it's turned on, Dwight's own texts and emails in VinSolutions show **Rate Dwight's reply 👍 👎**. Click one to rate the message; after a thumbs down you can say what Dwight should have said. Your manager sees it in Dwight. See [docs/dwight-feedback.md](docs/dwight-feedback.md).

### Vehicle features in HomeNet IOL

On a vehicle page in HomeNet IOL (homenetiol.com), select the vehicle's year, make and model, for example `2021 Chevrolet Silverado 1500 LT`. A panel opens by itself in the top right (**Alt+Shift+F** opens it again for the current selection) and shows:

- the link to the **Edmunds trims page** for that year, make and model
- the **trim** it used: the one you selected or entered when the panel asked
- up to 8 **features that are standard on that trim**, in your dealership's priority order, with **Copy list**
- on a **new vehicle**, the options and packages checked on **Equipment > Installed Options** count too, marked **option** in the list. HomeNet loads that tab only when it's opened: open it and the list updates by itself

Use the list to pick the Vehicle Badge overlay. On a used vehicle it covers what Edmunds lists as standard on the trim; options and packages added to that vehicle aren't included, so check the vehicle for those. If the trim can't be identified, the panel asks you for it. The lookup sends structured vehicle details and the checked installed options, not the raw selection, surrounding HomeNet page text, or unrelated form fields.

Forgot your password? Ask your administrator to reset it.

## For administrators

Open the admin page at [aai-crm.ancira.app/admin](https://aai-crm.ancira.app/admin) and sign in with an admin account.

| Tab | What it's for |
|---|---|
| **Usage** | Requests, active users, tokens and estimated cost for any date range, broken down by rooftop and by user. Click a rooftop to filter the users. Export either table to CSV. |
| **Users** | Add users (they get a temporary password to change on first sign-in), assign each to one or more rooftops and an AI model, reset passwords, unlock accounts after too many failed sign-ins, disable or re-enable access. |
| **Rooftops** | Add, edit, disable or re-enable rooftops, with each store's full name, address, phone and hours. The AI uses these for the sender's store. Disabling one blocks users who have no other active rooftop. |
| **Prompts** | Edit the instructions the AI follows for Enhance and Reply, and the **Vehicle features** prompt: the feature list in priority order for HomeNet IOL, with the rules for picking from it. Changes apply to everyone within about a minute; **History** lists every saved version, with one-click restore. The server adds a line naming the sender's rooftop(s), so a store directory in the prompt keyed by rooftop name (e.g. `AWC: Ancira-Winton Chevrolet, 6111 Bandera Rd…`) lets the AI use the right address and phone. See [docs/writing-prompts.md](docs/writing-prompts.md). |
| **Feedback** | Developers only (admins with **Developer** ticked on the Users tab). Notes people send with the feedback button in the Enhance/Reply window, with who, when, store, and optionally the message and AI suggestion. Mark items read or resolved. |

People at several rooftops get a **Current store** dropdown in the extension popup and settings page (also shown in the Enhance/Reply window). It starts on their first store (alphabetical) and remembers their choice. The AI uses that store's details, and each request counts fully toward it.

Each request is recorded with the rooftop it counted toward at the time, so moving someone to another rooftop doesn't rewrite past reports. (Requests made before 3.3.1 by people at several stores without a store chosen were split evenly among their stores. Rooftop counts are rounded to whole numbers, so for older date ranges the rooftop rows can differ from the overall total by a request or so.)

### AI models

| Model | Price per 1M tokens (input / output) | Use |
|---|---|---|
| GPT-6 Luna | $0.10 / $0.50 | Default. Fast and very cheap; fine for most CRM messages |
| GPT-6.1 Terra | $1.00 / $5.00 | Better writing for about 10× Luna's cost |
| GPT-6.1 Sol | $2.00 / $10.00 | Highest quality |

A typical message costs well under a cent even on Sol. English previews of Spanish texts use the same model and add their cost to the user and store, but aren't counted as requests. Costs on the admin page are estimates from list prices; your OpenAI billing dashboard has the exact amounts. Prices are set in `server/lib/models.js`.

## For developers

- **Server**: setup, deployment, environment variables and local development are in [server/README.md](server/README.md).
- **Extension**: edit files in `extension/`, then click the reload icon on `chrome://extensions` and refresh the CRM tab. To use a local or test server, open the extension settings → **Advanced** → **Server URL**. The production URL is `AAI_DEFAULT_SERVER_URL` in `extension/config.js`.
- **HomeNet features**: `extension/homenet-features.js` (the button and panel, homenetiol.com only), `extension/vehicle.js` (reading "2021 Chevrolet Silverado 1500 LT" and building Edmunds URLs) and the Edmunds lookup in `extension/background.js`.
- **Debugging**: the content script logs to the page's console; the background worker has an **Inspect views: service worker** link on `chrome://extensions`.

### Versioning

The extension and the server share one version number in `MAJOR.MINOR.PATCH` form ([Semantic Versioning](https://semver.org/)):

- **MAJOR**: users or admins must do something (e.g. 3.0.0 replaced API keys with accounts)
- **MINOR**: new features
- **PATCH**: bug fixes

`extension/manifest.json` is the source of truth. To release:

1. Set the same version in `extension/manifest.json` and `server/package.json`.
2. Add a `## [X.Y.Z] - YYYY-MM-DD` section at the top of [CHANGELOG.md](CHANGELOG.md).
3. Run `node scripts/check-version.mjs` (CI runs it on every push and pull request).
4. After merging, tag the release `vX.Y.Z` and push the tag. CI then builds the extension zip as a downloadable artifact.

The extension shows its version on the settings page and in the popup, and sends it to the server with every request. When an old extension must stop working (e.g. after a breaking API change), set `MIN_EXTENSION_VERSION` on the server and users of older versions are asked to update.

See [CHANGELOG.md](CHANGELOG.md) for the release history.