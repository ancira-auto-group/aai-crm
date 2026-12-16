/**
 * Vehicle text helpers for the HomeNet IOL Features button.
 * Shared by the HomeNet content script (homenet-features.js) and the background worker (importScripts).
 * No DOM or chrome.* here, so it also loads in Node for tests.
 */

// Makes as Edmunds spells them in its URLs: [url slug, names people write...]. Multi-word names must be
// listed, or "Land Rover Range Rover" would read as make "Land", model "Rover Range Rover".
const AAI_VEHICLE_MAKES = [
  ['acura'], ['alfa-romeo', 'alfa romeo', 'alfa'], ['aston-martin', 'aston martin'], ['audi'], ['bentley'], ['bmw'],
  ['buick'], ['cadillac'], ['chevrolet', 'chevy'], ['chrysler'], ['dodge'], ['ferrari'], ['fiat'], ['fisker'],
  ['ford'], ['genesis'], ['gmc'], ['honda'], ['hummer'], ['hyundai'], ['ineos'], ['infiniti'], ['isuzu'],
  ['jaguar'], ['jeep'], ['karma'], ['kia'], ['lamborghini'], ['land-rover', 'land rover', 'landrover'], ['lexus'],
  ['lincoln'], ['lotus'], ['lucid'], ['maserati'], ['mazda'], ['mclaren'],
  ['mercedes-benz', 'mercedes-benz', 'mercedes benz', 'mercedes', 'mb'], ['mercury'], ['mini'], ['mitsubishi'],
  ['nissan'], ['oldsmobile'], ['polestar'], ['pontiac'], ['porsche'], ['ram'], ['rivian'],
  ['rolls-royce', 'rolls-royce', 'rolls royce'], ['saab'], ['saturn'], ['scion'], ['smart'], ['subaru'], ['suzuki'],
  ['tesla'], ['toyota'], ['vinfast'], ['volkswagen', 'vw'], ['volvo']
];

const AAI_MAX_MODEL_WORDS = 4; // "Grand Cherokee L", "Atlas Cross Sport", "F-250 Super Duty"

/** "Silverado 1500" -> "silverado-1500"; "CR-V" -> "cr-v"; "Model 3" -> "model-3" */
function aaiSlug(text) {
  return String(text || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9.\- ]+/g, ' ')
    .replace(/\./g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Read "2021 Chevrolet Silverado 1500 LT Trail Boss" into
 *   { year: 2021, make: 'Chevrolet', makeSlug: 'chevrolet', words: ['Silverado', '1500', 'LT', 'Trail', 'Boss'] }
 * words are the model followed by the trim; where the model ends is only known once Edmunds is checked
 * (see aaiModelCandidates). Returns null when the text doesn't start with a year, a make and a model.
 */
function aaiParseVehicle(text) {
  const clean = String(text || '').replace(/[\u2010-\u2015]/g, '-').replace(/[^\w\s.&'\/+-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const match = clean.match(/^(?:.{0,20}?\s)?((?:19[89]|20[0-4])\d)\s+(.+)$/);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const rest = match[2];
  const lower = rest.toLowerCase();

  // Longest written name first, so "mercedes-benz" wins over "mercedes"
  let found = null;
  for (const [slug, ...names] of AAI_VEHICLE_MAKES) {
    for (const name of names.length ? names : [slug]) {
      if ((lower === name || lower.startsWith(`${name} `)) && (!found || name.length > found.name.length)) {
        found = { slug, name };
      }
    }
  }

  let make;
  let makeSlug;
  let after;
  if (found) {
    make = rest.slice(0, found.name.length);
    makeSlug = found.slug;
    after = rest.slice(found.name.length).trim();
  } else {
    // A make that isn't on the list: take the first word
    [make] = rest.split(' ');
    makeSlug = aaiSlug(make);
    after = rest.slice(make.length).trim();
  }

  let words = after.split(' ').filter(Boolean);
  if (!makeSlug || words.length === 0) {
    return null;
  }

  // Edmunds quirks
  if (makeSlug === 'mazda') {
    // "Mazda3", "MAZDA6" are models "3" and "6"
    words[0] = words[0].replace(/^mazda(?=\d)/i, '');
  }
  if (makeSlug === 'ford' && /^super$/i.test(words[0]) && /^duty$/i.test(words[1] || '') && /^f-?\d50$/i.test(words[2] || '')) {
    // "Super Duty F-250" is "F-250 Super Duty"
    words = [words[2], words[0], words[1], ...words.slice(3)];
  }
  if (makeSlug === 'ford') {
    // "F150", "F 150" are "F-150"
    if (/^f$/i.test(words[0]) && /^\d50$/.test(words[1] || '')) {
      words = [`F-${words[1]}`, ...words.slice(2)];
    }
    words[0] = words[0].replace(/^f(\d50)$/i, 'F-$1');
  }
  words = words.filter(Boolean);
  if (words.length === 0) {
    return null;
  }
  return { year, make, makeSlug, words };
}

/**
 * Where the model could end, longest first:
 *   ['Silverado', '1500', 'LT'] -> silverado-1500-lt, silverado-1500, silverado
 * Each has the model as written, its URL slug, the leftover trim words and the Edmunds trims page to try.
 * Longest first, because "Atlas" and "Atlas Cross Sport" are both models.
 */
function aaiModelCandidates(vehicle) {
  const candidates = [];
  const seen = new Set();
  for (let count = Math.min(vehicle.words.length, AAI_MAX_MODEL_WORDS); count >= 1; count--) {
    const model = vehicle.words.slice(0, count).join(' ');
    const modelSlug = aaiSlug(model);
    if (!modelSlug || seen.has(modelSlug)) {
      continue;
    }
    seen.add(modelSlug);
    candidates.push({
      model,
      modelSlug,
      trim: vehicle.words.slice(count).join(' '),
      url: `https://www.edmunds.com/${vehicle.makeSlug}/${modelSlug}/${vehicle.year}/trims/`
    });
  }

  // Makes whose listings name the engine variant, not the Edmunds model: "GLE 350" is the GLE-Class,
  // "330i" is the 3 Series. Tried last; the whole text after the make stays as the trim.
  const first = aaiSlug(vehicle.words[0]);
  let family = null;
  if (vehicle.makeSlug === 'mercedes-benz' && /^[a-z]{1,3}$/.test(first)) {
    family = `${first}-class`;
  } else if (vehicle.makeSlug === 'bmw' && /^m?[1-8]\d\d[a-z]{0,2}$/.test(first)) {
    family = `${first.replace(/^m/, '')[0]}-series`;
  }
  if (family && !seen.has(family)) {
    candidates.push({
      model: family.replace(/-/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()),
      modelSlug: family,
      trim: vehicle.words.join(' '),
      url: `https://www.edmunds.com/${vehicle.makeSlug}/${family}/${vehicle.year}/trims/`
    });
  }
  return candidates;
}

/** Readable text from a page's HTML, for the AI: no scripts, styles, menus or footers */
function aaiHtmlToText(html) {
  let body = String(html || '');
  const main = body.match(/<main\b[\s\S]*<\/main>/i);
  if (main) {
    body = main[0];
  }
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', '#39': '\'', '#x27': '\'', '#34': '"', '#38': '&' };
  return body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head|nav|footer|iframe|select|button)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|ul|ol|tr|table|section|article|h[1-6]|dt|dd|header|details|summary)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
      const key = code.toLowerCase();
      if (entities[key] !== undefined) {
        return entities[key];
      }
      if (key[0] === '#') {
        const point = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
        return Number.isFinite(point) && point > 31 && point < 0x10ffff ? String.fromCodePoint(point) : ' ';
      }
      return ' ';
    })
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/(?:\| ?)+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// For tests (Node); ignored in the browser
if (typeof module !== 'undefined') {
  module.exports = { aaiSlug, aaiParseVehicle, aaiModelCandidates, aaiHtmlToText };
}
