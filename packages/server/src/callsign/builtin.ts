import model from './model.json' with { type: 'json' };

const basePattern = new RegExp(`^${model.basePattern}$`);
const bigrams = Buffer.from(model.bigrams, 'base64');
const trigrams = Buffer.from(model.trigrams, 'base64');

function matchesCallsignForm(callsign: string): boolean {
  const parts = callsign.split('/');
  if (parts.length > 1 && model.prefixes.includes(parts[0])) parts.shift();
  if (parts.length === 2 && model.suffixes.includes(parts[1])) parts.pop();
  return parts.length === 1 && basePattern.test(parts[0]);
}

// CountVectorizer(char_wb, binary=True) counts each padded feature once,
// including the slashes and decorations of the original call.
export function callsignDecisionScore(callsign: string): number {
  const word = ` ${callsign.toLowerCase()} `;
  const features = new Set<string>();
  for (const length of [2, 3]) {
    for (let start = 0; start + length <= word.length; start++) {
      features.add(word.slice(start, start + length));
    }
  }

  let score = model.intercept;
  for (const feature of features) {
    let index = 0;
    for (const letter of feature) {
      index = index * model.alphabet.length + model.alphabet.indexOf(letter);
    }
    const weights = feature.length === 2 ? bigrams : trigrams;
    score += weights.readFloatLE(index * Float32Array.BYTES_PER_ELEMENT);
  }
  return score;
}

export function checkBuiltinCallsign(callsign: string): 'plausible' | 'unusual' {
  const normalized = callsign.trim().toUpperCase();
  if (!matchesCallsignForm(normalized)) return 'unusual';
  // For log_loss, predict_proba(class=1) >= 0.5 iff the decision score is nonnegative.
  return callsignDecisionScore(normalized) >= 0 ? 'plausible' : 'unusual';
}
