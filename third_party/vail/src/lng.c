/* SPDX-License-Identifier: GPL-3.0-or-later */
/* LNG — language model of the joint decoder (see lng.h).
 *
 * A mixture of two models. The first is a character n-gram with interpolated smoothing, kept as a trie: LNG_TRIE has its
 * entries breadth first, each entry's children together and in the order of their parents, so that only their number is
 * stored. An entry is a string of characters; as a context, which it is if it has children, it holds what is left for the next
 * shorter one (its string without the first character), as a character after its parent its own share of the probability. The
 * second model knows only the shape of the word so far: letter, digit, slash or stop for each of its last LNG_SHAPE_LEN characters.
 *
 * That is for text. In code groups any letter is as likely as any other, so there is a second mixture, of that and of a model
 * which has the shape's probability for the kind of character, and none is likelier than another of its kind. How much each
 * counts follows from the text so far: the state keeps the log-odds of groups against text, in LNG_ODDS steps. */
#include <math.h>
#include <string.h>
#include "lng.h"
#include "lng_table.h"

#define SYM(i)   ((int)(LNG_TRIE[i] & 63))
#define P(i)     (LNG_TRIE[i] >> 6 & 255)
#define REST(i)  (LNG_TRIE[i] >> 14 & 255)
#define KIDS(i)  ((int)(LNG_TRIE[i] >> 22))
#define START    (LNG_N)            /* the symbol before an over; only ever context */
#define SHAPE_TOP (1 << 2 * LNG_SHAPE_LEN)
#define STATE(node, shape) ((LngState)(node) << 8 | (shape))
#define NODE(s)  ((uint32_t)(s) >> 8 & 0x3FFFF)
#define ODDS(s)  ((s) >> 26 & 7)

#ifndef LNG_ODDS_LEAST
#define LNG_ODDS_LEAST -6.5f        /* those log-odds, nats: at least this, ... */
#endif
#ifndef LNG_ODDS_STEP
#define LNG_ODDS_STEP  1.5f         /* ... in steps of this, ... */
#endif
#define LNG_ODDS       8            /* ... so many, ... */
#ifndef LNG_ODDS_FIRST
#define LNG_ODDS_FIRST 1            /* ... from this one on as an over begins */
#endif

/* what the table leaves out: where the children of an entry begin, and of a context the next shorter one. For the first, and for how many
 * contexts there are before an entry, only every BLOCK-th is kept, and the lookup counts from there */
#define BLOCK    8
#define BLOCKS   ((LNG_INNER + BLOCK - 1) / BLOCK)
#if LNG_INNER > 65536
typedef uint32_t Entry;
#else
typedef uint16_t Entry;
#endif
static uint32_t firstAt[BLOCKS];
static Entry contextsAt[BLOCKS], shorter[LNG_CONTEXTS];
static uint8_t shapeNext[LNG_SHAPES][4];
static float shapeSum[LNG_SHAPES], expq[256];       /* what the probabilities of a shape in the table add up to; the table's values */
static float anyP[LNG_SHAPES][5];   /* of a character of each kind, and of the word's end, in code groups */
static float groupsP[LNG_ODDS];     /* how likely groups are at each of the log-odds */
static int ready;

typedef struct { uint32_t first, shorter; int kids; } Context;

static Context context(uint32_t i)
{
    Context c;
    uint32_t k = i / BLOCK, n = contextsAt[k];
    c.first = firstAt[k];
    for (k *= BLOCK; k < i; k++) { c.first += (uint32_t)KIDS(k); n += KIDS(k) > 0; }
    c.shorter = shorter[n];
    c.kids = KIDS(i);
    return c;
}

static int child(const Context *c, int sym)    /* -1: none; children stand in the order of their symbols */
{
    int lo = 0, hi = c->kids - 1;
    while (lo <= hi) {
        int m = (lo + hi) >> 1, s = SYM(c->first + (uint32_t)m);
        if (s == sym) return (int)c->first + m;
        if (s < sym) lo = m + 1; else hi = m - 1;
    }
    return -1;
}

/* the context after this one and a character: the longest end of that string which is one, as an entry that nothing follows says no more
 * than a shorter one */
static uint32_t after(Context c, int sym)
{
    for (;;) {
        const int k = child(&c, sym);
        if (k >= 0 && KIDS(k)) return (uint32_t)k;
        if (c.first == 1) return 0;                            /* that was the empty string */
        c = context(c.shorter);
    }
}

static float shape_p(int shape, int sym) { return expq[LNG_SHAPE_P[shape][sym]] / shapeSum[shape]; }
static int class_of(int sym) { return sym < 26 ? 0 : sym < 36 ? 1 : sym == 36 ? 2 : 3; }

/* a shape's code is its classes in base 4 behind a 1, or behind a 2 if the word began before them; a shape without a row of
 * its own is served by the same without its oldest class */
static int shape_row(int code)
{
    for (;;) {
        int lo = 0, hi = LNG_SHAPES - 1, n = 1;
        while (lo <= hi) {
            int m = (lo + hi) >> 1;
            if (LNG_SHAPE[m] == code) return m;
            if (LNG_SHAPE[m] < code) lo = m + 1; else hi = m - 1;
        }
        while (code >= 8 * n || (code >= 4 * n && code < 8 * n)) n *= 4;     /* n: the weight of the mark */
        if (n == 1) return 0;                                                 /* row 0 is the empty shape, code 1 */
        code = code % (n / 4) + 2 * (n / 4);
    }
}

void lng_init(void)
{
    uint32_t i, next = 1, n = 0, made = 1;                     /* shorter[0]: of the empty string, which has none */
    int k, c;
    if (ready) return;
    for (i = 0; i < 256; i++) expq[i] = i == 255 ? 0.0f : expf(-(float)i / 16.0f);
    for (i = 0; i < LNG_INNER; i++) {                          /* a context comes after its parent and the next shorter one */
        if (i % BLOCK == 0) { firstAt[i / BLOCK] = next; contextsAt[i / BLOCK] = (Entry)n; }
        if (KIDS(i)) {
            const Context up = context(shorter[n++]);
            for (c = KIDS(i); c > 0; c--, next++) if (KIDS(next)) shorter[made++] = (Entry)(i ? after(up, SYM(next)) : 0);
        }
    }
    for (k = 0; k < LNG_SHAPES; k++) {
        for (c = 0; c < 4; c++) {
            int code = LNG_SHAPE[k] * 4 + c;
            if (code >= 2 * SHAPE_TOP) code = code % SHAPE_TOP + 2 * SHAPE_TOP;
            shapeNext[k][c] = (uint8_t)shape_row(code);
        }
        for (c = 0; c < LNG_N; c++) shapeSum[k] += expq[LNG_SHAPE_P[k][c]];
        for (c = 0; c < LNG_N; c++) {
            const int of = c == LNG_END || class_of(c) == 2 ? 1 : c < 26 ? 26 : c < 36 ? 10 : LNG_END - 37;     /* its class */
            anyP[k][c == LNG_END ? 4 : class_of(c)] += shape_p(k, c) / (float)of;
        }
    }
    for (k = 0; k < LNG_ODDS; k++) groupsP[k] = 1.0f / (1.0f + expf(-(LNG_ODDS_LEAST + LNG_ODDS_STEP * (float)k)));
    ready = 1;
}

int lng_symbol(char c)
{
    const char *p = c ? strchr(LNG_SYMS, c) : NULL;
    return p ? (int)(p - LNG_SYMS) : -1;
}

/* the probability of a character in text; next: the context after it */
static float in_text(LngState s, int sym, uint32_t *next)
{
    uint32_t x = NODE(s);
    float p = 0.0f, left = 1.0f, w = LNG_SHAPE_W[s & 255] / 255.0f;
    *next = 0;
    for (;;) {
        const Context c = context(x);
        const int k = child(&c, sym);
        if (k >= 0) {
            p += left * expq[P(k)];
            if (!*next && KIDS(k)) *next = (uint32_t)k;
        }
        left *= expq[REST(x)];
        if (!x) break;
        x = c.shorter;
    }
    return w * shape_p(s & 255, sym) + (1.0f - w) * (p + left / LNG_N);
}

LngState lng_start(void)
{
    return STATE(after(context(0), START), 0) | (LngState)LNG_ODDS_FIRST << 26;
}

float lng_text(LngState s, int sym)
{
    uint32_t next;
    return in_text(s, sym, &next);
}

LngState lng_next(LngState s, int sym)
{
    uint32_t next;
    const float p = in_text(s, sym, &next), odds = LNG_ODDS_LEAST + LNG_ODDS_STEP * (float)ODDS(s)
                                                   + logf(anyP[s & 255][sym == LNG_END ? 4 : class_of(sym)] / p);
    int o = (int)floorf((odds - LNG_ODDS_LEAST) / LNG_ODDS_STEP + 0.5f);
    o = o < 0 ? 0 : o > LNG_ODDS - 1 ? LNG_ODDS - 1 : o;
    return STATE(next, sym == LNG_END ? 0 : shapeNext[s & 255][class_of(sym)]) | (LngState)o << 26;
}

void lng_probs(LngState s, float p[LNG_N])
{
    uint32_t x = NODE(s);
    const float *any = anyP[s & 255];
    float left = 1.0f, w = LNG_SHAPE_W[s & 255] / 255.0f, sum = 0.0f, groups = groupsP[ODDS(s)];
    int i;
    memset(p, 0, LNG_N * sizeof *p);
    for (;;) {
        const Context c = context(x);
        for (i = 0; i < c.kids; i++) {
            const uint32_t k = c.first + (uint32_t)i;
            if (SYM(k) < LNG_N) p[SYM(k)] += left * expq[P(k)];
        }
        left *= expq[REST(x)];
        if (!x) break;
        x = c.shorter;
    }
    for (i = 0; i < LNG_N; i++) sum += p[i] = w * shape_p(s & 255, i) + (1.0f - w) * (p[i] + left / LNG_N);
    for (i = 0; i < LNG_N; i++)                                /* the table is rounded */
        p[i] = (1.0f - groups) * p[i] / sum + groups * any[i == LNG_END ? 4 : class_of(i)];
}
