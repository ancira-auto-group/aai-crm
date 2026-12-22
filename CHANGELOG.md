# Changelog

All notable changes to AAI for CRM. Versions follow [Semantic Versioning](https://semver.org/):
MAJOR for changes that need action from users or admins, MINOR for new features, PATCH for fixes.
The extension and the server share one version number; see "Versioning" in the README.

## [3.9.9] - 2026-12-22

- Vehicle features: trims that Edmunds describes by what they add to another trim were losing the other trim's features. A 2027 Ram 1500 Rebel ("combines the Warlock's off-road features with the Laramie's feature upgrades") came back with only 4x4 and its engine, without the Laramie's leather, heated and cooled seats, navigation and sound system or the base trim's CarPlay. The AI is now told that trims build on each other and has to name the trims a trim builds on ("builtOn") before listing features
- The vehicle's drivetrain is read from HomeNet's filled-in fields. Their names say nothing in HomeNet, so until now the drivetrain was only ever a loose match on the page text, which could take All-Wheel Drive or 4x4 away but never add them. A field holding nothing but a drivetrain ("4WD", "FWD") decides, ahead of the market class, which says "4WD Sport Utility Vehicles" of an AWD vehicle too
- Answers remembered by earlier versions are asked again
- Server only: the extension is unchanged apart from its version number

## [3.9.8] - 2026-12-22

- Vehicle features: a remembered answer now keeps what it was worked out from (the Edmunds page text, the HomeNet page text, the installed options and the drivetrain that was read), so a wrong list can be traced to the page or to the AI. It is stored in feature_cache only and never sent to the extension
- Vehicle features: a 2027 Frontier PRO-X was listed with Package - Bed Utility Group, which it doesn't have. The AI no longer decides the list's named packages. With installed options, a package is only listed when a checked option has its name (or the trim has it as standard); without, only when the Edmunds page names it. Tow Package is still worked out from what the vehicle has
- Server only: the extension is unchanged apart from its version number

## [3.9.7] - 2026-12-22

- Vehicle features: a front-wheel-drive 2027 Pathfinder SL was listed with All-Wheel Drive. The server now reads the vehicle's own drivetrain from HomeNet (the selected text, the drivetrain, style and trim fields, the page title) and decides All-Wheel Drive and 4x4 itself, whatever the AI answers
  - FWD, RWD, 2WD or 4x2: neither is listed. AWD: All-Wheel Drive, never 4x4. 4x4 or 4WD: 4x4, never All-Wheel Drive
  - The AI is told the drivetrain too
  - Vehicles of one trim only share a remembered answer when they have the same drivetrain; answers remembered by earlier versions are asked again
- Vehicle features on a vehicle with installed options: the trim's standard features are now worked out on their own and always kept. Asked for both at once, the AI sometimes left a standard feature out (Seats - Leather Synthetic on a 2027 Pathfinder SL)
  - Seats - Leather Synthetic isn't listed with Seats - Leather; Adaptive Cruise, Lane Keep Assist and Steering Assist aren't listed with ProPilot Assist
- The log line of a lookup names the list's features that the Edmunds page mentions word for word, to tell a feature Edmunds doesn't mention from one the AI passed over
- Server only: the extension is unchanged apart from its version number

## [3.9.6] - 2026-12-21

- Vehicle features: the server now sorts the list against the feature list on the Prompts tab and applies the limit itself, so the order no longer depends on the AI
  - The AI is asked for every feature that applies; names that aren't on the list are dropped
  - A 2027 Ram 1500 Laramie with "Laramie Level 2 Equipment Group" came back without the package: installed packages are now also matched to the list's packages by name on the server ("LARAMIE LEVEL 2 EQUIPMENT GROUP" is Package - Level 2 Equipment Group), whatever the AI answers
  - Seats - Heated and Seats - Cooled together become Seats - Heated & Cooled; Sunroof isn't listed with Sunroof - Pano; Hot is dropped when anything else applies
  - With installed options, standard features were sometimes left out (CarPlay on the Laramie): the AI no longer has to fit the limit, and is told to keep them
- Answers remembered by earlier versions are asked again
- Server only: the extension is unchanged apart from its version number

## [3.9.5] - 2026-12-21

- Vehicle features on a new vehicle: a 2027 Ram 1500 Big Horn with "Big Horn Level 2 Equipment" came back with an empty list
  - Installed packages are matched to the feature list's packages by name, loosely: "BIG HORN LEVEL 2 EQUIPMENT" is Package - Level 2 Equipment Group. 3.9.4 had made this too strict
  - The vehicle's own drivetrain in HomeNet (e.g. "Big Horn 4x4 Crew Cab") counts for 4x4 and All-Wheel Drive
- When Edmunds is read from a tab, the extension takes the page's whole content and not only what is drawn: the drawn text was leaving out most of the trims' feature lists, which made lists short or empty
- An answer with no features is no longer remembered, and ones remembered earlier are asked again
- Each lookup's log line records the vehicle and the sizes of what was sent (Edmunds text, page text, number of options, features picked)

## [3.9.4] - 2026-12-18

- Vehicle features on a new vehicle: with its installed options, a 2027 Ram 1500 lost its standard features (CarPlay, Blind Spot Monitor, Adaptive Cruise) from the list and gained package names that aren't on the feature list ("Package - Bed Utility Group"). The rules for options now say that options only add to the standard features, and that every name must come from the feature list: a package shows only when the list has that package, otherwise only the listed features it provides. Server only; answers remembered for vehicles with options start fresh

## [3.9.3] - 2026-12-18

- Vehicle features: two panels on top of each other, one of them with "Selection is required". Two copies of the extension's script were running on the page (the extension updated while the page stayed open, or the extension installed twice). Now only the newest copy acts, and opening a panel removes any other
- "Selection is required" can no longer happen: when the selected text doesn't arrive, the year, make, model and trim are used in its place, in the extension and on the server

## [3.9.2] - 2026-12-16

- Vehicle features: "Edmunds didn't let the extension read its page" although the link opened fine. When Edmunds refuses the extension's direct request, the page is read from a tab, and that read gave up too early. It now waits up to 12 seconds for the page to fill in (or for a browser check to pass), and reads the page's content even when a background tab hasn't drawn it
- If you already have the Edmunds trims page open in a tab, the extension reads that tab and leaves it open. So when the panel asks you to open the link yourself, selecting the vehicle again afterwards works

## [3.9.1] - 2026-12-16

- Vehicle features: "Edmunds has no trims page" for vehicles that have one (a 2027 Ram 1500). When Edmunds answers the extension with a nearly empty page, such as a browser check, that's now treated as Edmunds refusing: the page is read in a background tab instead, and if that fails too the panel says Edmunds didn't let it read the page, with the link
- Model names Edmunds doesn't have are only remembered next to the one it does have, so one bad answer from Edmunds can't make a vehicle "not found" for a month. Names remembered before this version are dropped
- The "no trims page" message also links to the page it tried

## [3.9.0] - 2026-12-16

- **Vehicle features: a new vehicle's options and packages count**
  - On a new vehicle in HomeNet IOL, the extension reads the options and packages checked on **Equipment > Installed Options** and sends them with the lookup. The AI translates their names to the feature list ("Bed Utility Group -inc: Spray In Bedliner" is a bedliner) and counts what they provide as well as what is standard on the trim
  - The list stays one list in priority order. A feature that comes from an option is marked **option**
  - HomeNet only loads that tab once it's opened. Select the vehicle anywhere on its page: the standard features show at once, and the list updates by itself when Installed Options is opened
  - Used vehicles are unchanged: standard features of the trim only
  - Answers are remembered per set of installed options; the rules for options are added by the server, so the Vehicle features prompt needs no edit

## [3.8.4] - 2026-12-16

- Vehicle features: a 2021 Tesla Model S was listed with CarPlay. The Vehicle features prompt now says CarPlay only counts when the Edmunds page lists it for the trim, never on a Tesla, and that no feature is added just because most vehicles of that year have it. The live prompt was updated the same way (see its History on the Prompts tab). Server only

## [3.8.3] - 2026-12-16

- Remembered vehicle-feature answers are kept with no time limit (3.8.2 dropped them after 30 days). To clear them, delete the rows in `feature_cache`; editing the Vehicle features prompt still starts fresh. Server only: the extension is unchanged apart from its version number

## [3.8.2] - 2026-12-16

- **Faster vehicle features in HomeNet IOL**
  - Answers are remembered on the server for 30 days. A year, make, model and trim that anyone has looked up before comes back at once, without asking the AI again (it still counts as a request, at no cost). Editing the Vehicle features prompt starts fresh
  - The extension remembers which model names Edmunds has, so a vehicle like one looked up before needs no Edmunds request when the answer is remembered, and one otherwise
  - For a new vehicle, the possible Edmunds pages ("Silverado 1500 LT", "Silverado 1500", "Silverado") are checked at the same time, not one after another
  - The AI is asked without the strict JSON mode, and each lookup records its timings (setup, first AI text, total) like Enhance and Reply
- Usage tab: **Results by button** shows feature lookups as "Asked the AI" or "Remembered answer"
- Server: new `feature_cache` table (run `npm run migrate`; until then lookups work, just without remembered answers)

## [3.8.1] - 2026-12-16

- Fixed "Can't reach the AAI server" in the HomeNet vehicle features panel: the server didn't allow the extension to call the new features address. Server fix; it applies to 3.8.0 installs too
- Fixed the English preview of Spanish texts (3.5.0), which was blocked the same way
- **The features panel opens by itself** when you select a vehicle's year, make and model in HomeNet IOL; there's no Features button to click. Selecting the same vehicle again on the page shows the earlier result without asking the AI twice

## [3.8.0] - 2026-12-16

- **Vehicle features in HomeNet IOL**: on a homenetiol.com vehicle page, select the year, make and model (and the trim, if it's there), then click **Features** or press Alt+Shift+F. A panel shows the link to the Edmunds trims page and up to 8 features that are standard on the vehicle's trim, in priority order, for picking a Vehicle Badge overlay. Multi-word models (Silverado 1500, Atlas Cross Sport) are found by checking Edmunds. If the trim isn't in the selection, it's read from the page. Options and packages added to a particular vehicle aren't included: Edmunds lists what's standard on the trim
- **Vehicle features prompt** on the admin Prompts tab: the feature list in priority order and the rules for picking from it (Gas Saver, Hot, Rawr...). Edit it like the Enhance and Reply prompts, with history and restore
- Usage tab: feature lookups count as requests, with a **Features** column per rooftop and per user
- The extension now asks for access to homenetiol.com and edmunds.com, so Chrome may ask people to accept the new permissions after the update. If Edmunds refuses the extension's request, it reads the page in a background tab that closes by itself
- Server: new `POST /api/features`; the `prompts` and `prompt_versions` tables accept the `features` prompt (run `npm run migrate`)

## [3.7.1] - 2026-12-11

- Fixed the placement of Dwight's rating buttons in the VinSolutions texting window. Each rating now appears directly below its message, even in long conversations.

## [3.7.0] - 2026-12-11

- **Rate Dwight's messages in VinSolutions (off until configured)**: BDAs at a configured store see **Rate Dwight's reply 👍 👎** next to Dwight's own verified texts and outbound emails, in the texting window and Notes & History. A thumbs down offers an optional "What should Dwight have said?". Votes are saved to Dwight's backend for managers to see in its Responses log. Only message ids leave the page, never message text. Needs Dwight's backend to add two routes first; see [docs/dwight-feedback.md](docs/dwight-feedback.md). Enhance and Reply are unchanged
- Server: new `POST /api/dwight/lookup` and `POST /api/dwight/feedback`, which relay to Dwight with the signed-in person's identity and only for their stores; `GET /api/me` returns `features.dwightFeedback`. New optional settings `DWIGHT_API_URL`, `DWIGHT_API_KEY`, `DWIGHT_FEEDBACK_DEALERS`

## [3.6.0] - 2026-12-11

- **Ancira Auth sign-in (off until configured)**: with `SSO_HUB_URL` and `SSO_APP_KEY` set, the extension's and admin page's sign-in form checks the email and password with Ancira Auth (auth.ancira.app), the one password for every Ancira app. Nothing changes in the extension. People sign in with the password they already use here, which then becomes their Ancira password
- Name, role and rooftops come from Ancira Auth (Ancira Admins and Super Admins are admins here). Sessions are re-checked every 5 minutes, so removing someone there signs them out here; existing extension sessions are linked without signing in again. If Ancira Auth can't be reached, signed-in people keep working
- Admin page with Ancira Auth on: people are added, edited, reset and removed in Ancira Auth (links on the Users tab); only each person's AI model and the developer setting are edited here. The extension's "change password" points to Ancira Auth
- Server: `users.hub_id` and `sessions.hub_checked_at` (run `npm run migrate`)
## [3.5.0] - 2026-12-07

- **English preview for Spanish texts**: when the selected customer message or the suggested result is in Spanish, the Enhance/Reply window shows an English translation under it, so people who don't read Spanish know what the customer asked and what they're about to send. Copy & Close still inserts the Spanish. After you edit a Spanish result, click **Update translation** to refresh the preview. Phone numbers, emails and SSNs are redacted before translating, as for every AI request
- Server: new `POST /api/translate`. Translations are recorded in usage with mode `translate`: their tokens and cost count toward the user and store, but they aren't counted as requests on the Usage tab or in the extension popup

## [3.4.1] - 2026-12-03

- Usage tab: request, result and token counts per rooftop are whole numbers (rounded), also in the CSV export. Requests split between stores before 3.3.1 no longer show as fractions; rooftop rows can now differ from the overall total by a request or so. Server only: the extension is unchanged, so there's nothing to upload

## [3.4.0] - 2026-11-25

- **Conversation context**: in the VinSolutions SMS window, Enhance and Reply now also send the last texts in the conversation (up to 10, oldest first, marked customer or dealership, with first names and times), so the AI knows what was already asked, answered or offered. If you select one of the texts, only that text and the ones before it are used. Phone numbers, emails and SSNs are redacted as before. The window shows "+ last N texts for context" when this is used
- Usage records how many texts were sent as context with each request (`usage_events.context_messages`)

## [3.3.1] - 2026-11-25

- **Every request counts toward one store**: for people at several stores, the request counts 100% toward the store chosen in the dropdown; if none was ever chosen, toward their first store (alphabetical), which the dropdowns now preselect. The "Not sure" option and the even split are gone; past requests keep how they were counted

## [3.3.0] - 2026-11-17

- Automated API tests (sign-in, roles, store details, multi-store attribution, outcomes, feedback, prompt history, version gate) run in CI on every pull request
- **Thumbs up / down** on each result in the Enhance/Reply window
- **Result tracking**: each result reports whether it was used (Copy & Close, and whether it was edited first) or closed without using, and which button produced it (first result, Shorter, Mix It Up, Add Some Flair, store change...)
- Usage tab: "Results used" rate and 👍/👎 overall, per rooftop and per user, plus a **Results by button** table showing how each tweak performs

## [3.2.0] - 2026-11-17

- **Store details on the Rooftops tab**: full name, address, phone and hours per store; the AI gets the sender's store details automatically, so the prompts no longer need a hand-kept store list
- **Prompt history**: every save of the Enhance and Reply prompts is kept, with who/when; view any version and restore it in one click
- **Adoption view** on the Users tab: requests in the last 7 and 30 days per person, "Never used" / "Idle 7+ days" badges, an Inactive filter, and how many people used AAI this week
- Admin site favicon matching the extension icon (browser tab, Apple home-screen icon, and `/favicon.ico`)
- **Feedback button** in the Enhance/Reply window (speech-bubble icon): users send a note, optionally with the message (PII-redacted, as sent to the AI) and the AI's suggestion. Mode, store, model and extension version are recorded
- **Feedback tab** on the admin page for developers (admins with the new Developer flag): new/read/resolved status, filters, new-item count on the tab, who resolved what and when

## [3.1.3] - 2026-11-10

- **The Enhance/Reply window fits small windows**, like the VinSolutions SMS pop-up: the result text box shrinks instead of the whole window scrolling, so the tweak buttons (Shorter, More formal…) and Copy & Close are always visible. Tighter spacing on short and narrow screens
- Server: the result is sent before usage is written to the database, so a slow or waking database never delays it; each request now records its timings (setup, first AI text, total) for troubleshooting

## [3.1.2] - 2026-11-10

- **Current store setting** for people at several stores: a dropdown in the extension popup and on the settings page (and in the Enhance/Reply window), remembered across sessions. The AI uses that store's details and requests count toward it. People at one store see no dropdown
- Removed automatic store detection from VinSolutions pages, which didn't work in the SMS pop-up, and the VinSolutions name field on the admin Rooftops tab

## [3.1.1] - 2026-11-06

- **Store detection works in the SMS pop-up**: the pop-up doesn't show the dealership, so the main VinSolutions window now reports the dealership in its header to the extension (on load, when you switch dealership, and when that window gets focus), and pop-ups use the most recently reported one

## [3.1.0] - 2026-11-06

- **Store picker for people at several rooftops**: the Enhance/Reply window shows a Store dropdown, preselected from the dealership VinSolutions shows in its header (else the last store used, else "Not sure"). The AI uses that store's name, address and phone, and the request counts 100% toward that store in usage reports. People at a single rooftop see no change
- Admin page: each rooftop has a **VinSolutions name** (the dealership name exactly as VinSolutions shows it) used to recognize the store
- The extension refreshes the user's rooftops every 10 minutes, so admin changes reach the store picker without signing out

## [3.0.0] - 2026-11-06

Requires the AAI for CRM server (in `server/`). Users sign in with an account instead of entering an OpenAI API key.

- **Accounts**: users sign in with an email and password created by an admin; temporary passwords must be changed on first sign-in
- **One server-side OpenAI key**: the key lives only on the server; the extension never sees it. Old API keys saved by 2.x are deleted from the browser on upgrade
- **Rooftops and usage tracking**: every request is logged with its user and rooftops (requests, tokens, estimated cost), with reports and CSV export on the admin page
- **Users can belong to several rooftops**: their requests are split evenly among their active rooftops, so rooftop totals still add up; disabling one rooftop only blocks users with no other active rooftop
- **The AI knows the sender's dealership**: each request tells the model which rooftop(s) the user works at, so it uses that store's name, address and phone (rooftop names should match the store abbreviations in the prompts). With no clear store, it adds no dealership details
- **Admin page** (`/admin`): manage rooftops and users (add, edit, disable, reset password, unlock), choose each user's AI model, edit the Enhance and Reply prompts
- **Prompts moved to the server**: the GitHub Gist prompts are imported once and then edited on the admin page; the daily Gist refresh is gone
- **Models**: GPT-6 Luna (default), GPT-6.1 Terra and GPT-6.1 Sol (replaces GPT-6 Sol), assigned per user by an admin
- Settings page replaced with sign-in, account details, this month's usage and password change; the popup shows who is signed in and their rooftop
- Server can require a minimum extension version (`MIN_EXTENSION_VERSION`) so outdated installs are asked to update
- Fixed: the "Open Settings" button in the in-page setup prompt did nothing (content scripts can't open the options page directly)
- Removed the `alarms` permission and the `api.openai.com` host permission
- Repository reorganized: extension in `extension/`, server in `server/`
- New icon: text lines with an AI sparkle, in the extension's purple (source in `docs/icon.svg`)

## [2.2.0]

- "Copy & Close" now inserts into the right place: replaces the selected text (Enhance) or inserts at the cursor of the last field you typed in (Reply), including in same-origin frames. It no longer pastes into the first text box on the page or wipes rich-text fields, and falls back to clipboard-only when there's no safe target
- Version history in the modal (‹ 1 / 3 ›), with edits kept per version
- Quick tweak chips: Shorter, More formal, Friendlier, Add call-to-action, Spanish
- Character and SMS segment counter
- Keyboard: Esc to close, Ctrl/⌘+Enter to insert, Enter to submit custom instructions, focus stays in the modal, screen-reader dialog labels
- Labeled "Enhance" / "Reply" floating buttons
- Keyboard shortcuts Alt+Shift+E / Alt+Shift+R
- Popup shows this month's usage and your shortcuts (replaces the "Visit Test Page" button)

## [2.1.1]

- Fixed the floating buttons reappearing behind the modal after clicking them, or when selecting text inside the modal

## [2.1.0]

- Switched to GPT-6 Luna (default) with GPT-6 Sol selectable in settings
- Fixed API parameters for GPT-6 (`max_completion_tokens`, `reasoning_effort: "none"`)
- Streaming responses in the modal; closing the modal cancels the request
- API key kept in session storage by default, with an opt-in "remember" setting
- Monthly usage and estimated cost on the settings page
- "Test Connection" now checks access to the selected model without spending tokens

## [1.0.0] - 2024

- Initial release
- Text selection detection and floating button
- OpenAI GPT-4o-mini integration
- Modal UI with regeneration options
- Settings page with API key management
- Daily system prompt refresh
- Comprehensive error handling
