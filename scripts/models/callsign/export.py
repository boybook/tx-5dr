"""Export the trusted training artifact for the Node server. Run with Python, joblib and scikit-learn."""

import base64
import hashlib
import itertools
import json
from pathlib import Path

import joblib
import numpy as np

from callsign_forms import CALLSIGN_PATTERN, PREFIXES, SUFFIXES

SOURCE = Path(__file__).with_name('callsign_authenticity_model.joblib')
TARGET = SOURCE.parents[3] / 'packages/server/src/callsign/model.json'
ALPHABET = ' /0123456789abcdefghijklmnopqrstuvwxyz'


def export() -> None:
    pipeline = joblib.load(SOURCE)
    vectorizer, classifier = pipeline.steps[0][1], pipeline.steps[1][1]
    if (len(pipeline.steps) != 2 or vectorizer.analyzer != 'char_wb'
            or vectorizer.ngram_range != (2, 3) or not vectorizer.binary
            or not vectorizer.lowercase or classifier.loss != 'log_loss'
            or classifier.classes_.tolist() != [0, 1]):
        raise ValueError('Unsupported callsign pipeline')

    # Dense tables cover only the route's input alphabet plus word boundaries.
    # Each n-gram's base-N index is its position in the Cartesian product.
    coefficients = classifier.coef_[0]
    tables = {}
    for length, name in [(2, 'bigrams'), (3, 'trigrams')]:
        weights = np.zeros(len(ALPHABET) ** length, dtype='<f4')
        for index, letters in enumerate(itertools.product(ALPHABET, repeat=length)):
            feature = vectorizer.vocabulary_.get(''.join(letters))
            if feature is not None:
                weights[index] = coefficients[feature]
        tables[name] = base64.b64encode(weights).decode('ascii')

    model = {
        'sourceSha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
        'basePattern': CALLSIGN_PATTERN.pattern,
        'prefixes': PREFIXES,
        'suffixes': SUFFIXES,
        'alphabet': ALPHABET,
        'intercept': float(classifier.intercept_[0]),
        **tables,
    }
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps(model, indent=2) + '\n', encoding='ascii', newline='\n')


if __name__ == '__main__':
    export()
