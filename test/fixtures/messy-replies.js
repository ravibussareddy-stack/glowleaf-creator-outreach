// Realistic, messy creator replies: typos, slang, Hinglish, Indian amounts, vague phrasing.
// [reply, expected intent, expected amount (or null), expected topic/optout flag]
// Used by test/messy.test.js (keyword rules, offline) and scripts/eval-classifier.mjs (live Gemini).
export const MESSY = [
  // --- yes ---
  ['yesss pls', 'accept', null],
  ['ok kool 👍', 'accept', null],
  ['haan theek hai', 'accept', null],
  ['chalega', 'accept', null],
  ['lgtm', 'accept', null],
  ['sounds gud, done', 'accept', null],
  ['Ys, deal', 'accept', null],
  ['okie dokie', 'accept', null],
  ['sure thing!!', 'accept', null],
  ['yes no problem', 'accept', null],
  ['Thik h, done', 'accept', null],
  ['acepted, thnx', 'accept', null],
  ["i'm in", 'accept', null],
  ['perfect, go ahead', 'accept', null],
  ['yup works for me', 'accept', null],
  // --- asks for a fee ---
  ['can u do 12k?', 'counter', 12000],
  ['need 12,000/- min', 'counter', 12000],
  ['Rs.12000 pls', 'counter', 12000],
  ['my rate is twelve thousand', 'counter', 12000],
  ['1.2L for this', 'counter', 120000],
  ['would 12.5k work', 'counter', 12500],
  ['INR 15000 and we have a deal', 'counter', 15000],
  ['yes if 12k', 'counter', 12000],
  ['thoda badhao, 11k chalega?', 'counter', 11000],
  ['12000 se kam nahi', 'counter', 12000],
  ['₹ 13,500 works for me', 'counter', 13500],
  // --- wants more, no figure ---
  ['can u do better?', 'counter', null],
  ['bit low, can u increase', 'counter', null],
  ['thoda zyada karo', 'counter', null],
  ['why would I agree for such a low price', 'counter', null], // from the live test
  ['this offer is too low', 'counter', null],
  // --- no ---
  ['nahi yaar', 'decline', null],
  ['nope', 'decline', null],
  ['not intrested', 'decline', null],
  ['cant do it rn', 'decline', null],
  ['pass for now', 'decline', null],
  ['no thx', 'decline', null],
  ['not ok with this', 'decline', null],
  ['doesnt work for me', 'decline', null],
  ['maybe next time', 'decline', null],
  ['busy this month sorry', 'decline', null],
  // --- vague ---
  ['hmm', 'unclear', null],
  ['maybe', 'unclear', null],
  ['let me think', 'unclear', null],
  ['will check n revert', 'unclear', null],
  ['depends', 'unclear', null],
  ['not sure tbh', 'unclear', null],
  ['ok let me check and get back to you', 'unclear', null],
  ['idk', 'unclear', null],
  // --- outside the brief (exclusivity / ads) ---
  ['is it exclusive?', 'question', null, 'exclusivity'],
  ['will u use it for ads', 'question', null, 'ad_reuse'],
  ['ok but no exclusivity pls', 'question', null, 'exclusivity'],
  // --- opt-out ---
  ['pls dont mail me', 'decline', null, 'optout'],
  ['unsubscribe', 'decline', null, 'optout'],
  ['stop msging me', 'decline', null, 'optout'],
];
