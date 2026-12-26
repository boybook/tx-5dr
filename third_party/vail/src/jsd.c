/* SPDX-License-Identifier: GPL-3.0-or-later */
/* JSD — joint sequence decoder (see jsd.h). */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "vail_internal.h"
#include "jsd.h"
#include "lng.h"

/* ---- tuning */
#ifndef JSD_BEAM
#define JSD_BEAM         12.0f      /* hypotheses this far (nats) below the best are dropped */
#endif
#ifndef JSD_MAX
#define JSD_MAX          3000       /* and at most this many are kept */
#endif
#ifndef JSD_FAR
#define JSD_FAR          40.0f      /* a few are kept up to this far below: so clear is no signal that what the model does not know, such as
                                     * the echo of a room, could not cost the right one more than the beam for a while (jsd_effort) */
#endif
#define JSD_LEAST        48         /* that limit is no lower than this (jsd_effort) */
#ifndef JSD_RUN_ON
#define JSD_RUN_ON       0.25f      /* part of the words that are followed by a letter gap: 5NN4 */
#endif
#ifndef JSD_STRAY
#define JSD_STRAY        0.001f     /* and part of the letters in a word that are followed by a word gap: N H7T */
#endif
#ifndef JSD_START
#define JSD_START        -5.5f      /* log probability per step that a transmission starts */
#endif
#ifndef JSD_Q_FADE
#define JSD_Q_FADE       1e-5f      /* fading: variance the carrier's change per step gains in a step, x the sender's power, ... */
#endif
#ifndef JSD_FADE_FORGET
#define JSD_FADE_FORGET  0.06f      /* ... and the part of that change that is gone after a step */
#endif
#ifndef JSD_FADE_SD
#define JSD_FADE_SD      0.02f      /* that change at first, standard deviation over the amplitude */
#endif
#ifndef JSD_LEARN
#define JSD_LEARN        0.05f      /* how fast a hypothesis learns the rate of the fading */
#endif
#ifndef JSD_QUICK_MAX
#define JSD_QUICK_MAX    1000.0f    /* which is at most this many times, and at least a quarter of, the usual */
#endif
#ifndef JSD_FORGET
#define JSD_FORGET       0.0004f    /* part of the carrier's estimate that is forgotten per step */
#endif
#ifndef JSD_Q_ROT
#define JSD_Q_ROT        5e-6f      /* variance the carrier's rotation per step gains in a step */
#endif
#ifndef JSD_ROT_SD
#define JSD_ROT_SD       0.05f      /* that rotation at first, standard deviation in rad: 0.75 Hz */
#endif
#ifndef JSD_LOOSE
#define JSD_LOOSE        0.15f      /* the level of a mark is judged by itself if the carrier was less certain than this */
#endif
#ifndef JSD_RESET
#define JSD_RESET        5.0f       /* cost of a jump of the carrier's phase, at the same strength */
#endif
#ifndef JSD_JUMP_VAR
#define JSD_JUMP_VAR     0.15f      /* variance of the sample's power then, x its power */
#endif
#ifndef JSD_STEP
#define JSD_STEP         5.0f       /* cost of a step of its amplitude alone, as a receiver's gain control makes them, ... */
#endif
#ifndef JSD_STEP_WIDTH
#define JSD_STEP_WIDTH   1.15f      /* ... by at most this either way, natural logarithm of the amplitude: 10 dB */
#endif
#ifndef JSD_LOST
#define JSD_LOST         12.0f      /* cost of a sample that has nothing to do with the carrier */
#endif
#ifndef JSD_QRM
#define JSD_QRM          9.0f       /* cost of something else that begins to be heard while the key is up; 0: there is no such thing */
#endif
#ifndef JSD_QRM_LEVEL
#define JSD_QRM_LEVEL    0.10f      /* its power is at most this part of the sender's */
#endif
#ifndef JSD_QRM_IIR
#define JSD_QRM_IIR      0.3f       /* how fast it is followed */
#endif
#ifndef JSD_HUM
#define JSD_HUM          10.0f      /* cost of noise that is louder than it is known to be while there is no signal, ... */
#endif
#ifndef JSD_HUM_IIR
#define JSD_HUM_IIR      0.08f      /* ... and how fast its level is followed */
#endif
#ifndef JSD_CLICK
#define JSD_CLICK        6.0f       /* cost of a click while there is no signal, besides the log of its power */
#endif
#ifndef JSD_ANEW
#define JSD_ANEW         5.0f       /* cost of a sender whose every mark starts at a phase of its own */
#endif
#ifndef JSD_WIDE
#define JSD_WIDE         4.5f       /* cost of a sender who sets the letters apart (Farnsworth spacing), ... */
#endif
#ifndef JSD_WIDE_BY
#define JSD_WIDE_BY      0.80f      /* ... which makes the gaps after letters and after words longer by this factor, its log, ... */
#endif
#ifndef JSD_WIDE_SD
#define JSD_WIDE_SD      0.35f      /* ... give or take */
#endif
#ifndef JSD_BRIEF
#define JSD_BRIEF        5.0f       /* cost of a sender with a hand for short dashes, ... */
#endif
#ifndef JSD_BRIEF_BY
#define JSD_BRIEF_BY     -0.46f     /* ... 1.9 dots long, ... */
#endif
#ifndef JSD_BRIEF_SD
#define JSD_BRIEF_SD     0.18f      /* ... give or take */
#endif
#ifndef JSD_ROOM
#define JSD_ROOM         6.0f       /* cost of an echo after every mark ... */
#endif
#ifndef JSD_ROOM_HEARD
#define JSD_ROOM_HEARD   15.0f      /* ... of a signal this much stronger than the noise, weaker ones do not let it be heard, ... */
#endif
#ifndef JSD_ECHO
#define JSD_ECHO         0.48f      /* ... its amplitude in the first step, x the mark's, before it is learned, ... */
#endif
#ifndef JSD_ECHO_SD
#define JSD_ECHO_SD      0.28f      /* ... give or take, ... */
#endif
#ifndef JSD_ECHO_LEAST
#define JSD_ECHO_LEAST   0.08f      /* ... and at least this much when it is known, ... */
#endif
#ifndef JSD_ECHO_LEFT
#define JSD_ECHO_LEFT    0.80f      /* ... and what is left of it a step later, ... */
#endif
#ifndef JSD_ECHO_VAR
#define JSD_ECHO_VAR     0.03f      /* ... which has this variance, x its power, ... */
#endif
#ifndef JSD_ECHO_NEW
#define JSD_ECHO_NEW     0.010f     /* ... and this, x the mark's power, ... */
#endif
#ifndef JSD_ECHO_FALL
#define JSD_ECHO_FALL    0.85f      /* ... which falls by this factor per step */
#endif
#ifndef JSD_ECHO_RISE
#define JSD_ECHO_RISE    0.40f      /* a mark is weaker as it begins, by this part of its echo to come, ... */
#endif
#ifndef JSD_ECHO_ATTACK
#define JSD_ECHO_ATTACK  0.50f      /* ... and what it lacks falls by this factor per step */
#endif
#ifndef JSD_CHIRP_SD
#define JSD_CHIRP_SD     0.35f      /* chirp: spread of senders' swings of phase at a mark's start (JsdTok.swing), rad */
#endif
#ifndef JSD_CHIRP
#define JSD_CHIRP        6.0f       /* a step costs a swing that does not fit it no more than this, nats */
#endif
#ifndef JSD_CHIRP_FALL
#define JSD_CHIRP_FALL   0.57f      /* what is yet to come of the swing falls by this factor per step: 19 ms */
#endif
#ifndef JSD_CHIRP_SLIP
#define JSD_CHIRP_SLIP   0.20f      /* and is uncertain by this part, as the edge's time and the factor are */
#endif
#ifndef JSD_CHIRP_VARY
#define JSD_CHIRP_VARY   0.15f      /* as is the swing itself from one mark to the next, at least */
#endif
#define JSD_CHIRP_TOP    12.0f      /* and no larger than this */
#define JSD_CHIRP_EDGE   0.85f      /* that part in a mark's first step, which it begins in */
#ifndef JSD_ODD
#define JSD_ODD          7.0f       /* cost of an edge with any phase, as clicks and chirps make them; 0: there is no such thing */
#endif
#ifndef JSD_MODEL
#define JSD_MODEL        0.015f     /* variance of a key-down sample not explained by noise, x its power */
#endif
#ifndef JSD_AMP_VAR
#define JSD_AMP_VAR      0.05f      /* variance of a mark's log power about its sender's level ... */
#endif
#ifndef JSD_AMP_FADE
#define JSD_AMP_FADE     0.004f     /* ... plus this per step since the last mark: fading, at first; every hypothesis learns its own */
#endif
#ifndef JSD_AMP_FADE_N
#define JSD_AMP_FADE_N   12.0f      /* weight of what is known of the fading, in marks */
#endif
#ifndef JSD_AMP_FADE_MIN
#define JSD_AMP_FADE_MIN 0.002f
#endif
#ifndef JSD_AMP_FADE_MAX
#define JSD_AMP_FADE_MAX 0.30f
#endif
#ifndef JSD_AMP_FIRST
#define JSD_AMP_FIRST    1.0f       /* the same for the first mark of a transmission, about the band's level */
#endif
#ifndef JSD_JIT0
#define JSD_JIT0         0.10f      /* prior element jitter (standard deviation of a dot's log length) ... */
#endif
#ifndef JSD_JIT_N
#define JSD_JIT_N        5.0f       /* ... and its weight in elements */
#endif
#ifndef JSD_JIT_MAX
#define JSD_JIT_MAX      0.30f      /* no more than this: a sender whose lengths are at random explains anything */
#endif
#ifndef JSD_JIT_MIN
#define JSD_JIT_MIN      0.03f
#endif
#ifndef JSD_WT_SD
#define JSD_WT_SD        0.15f      /* prior standard deviations of the timing state: weight, ... */
#endif
#ifndef JSD_RD_SD
#define JSD_RD_SD        0.10f      /* ... dash, ... */
#endif
#ifndef JSD_RL_SD
#define JSD_RL_SD        0.22f      /* ... letter gap, ... */
#endif
#ifndef JSD_RW_SD
#define JSD_RW_SD        0.30f      /* ... word gap ... */
#endif
#ifndef JSD_RLW
#define JSD_RLW          0.5f       /* ... and the correlation of the last two */
#endif
#ifndef JSD_RL_MEAN
#define JSD_RL_MEAN      0.05f
#endif
#ifndef JSD_RW_MEAN
#define JSD_RW_MEAN      0.05f
#endif
#ifndef JSD_WPM_MIN
#define JSD_WPM_MIN      6.0
#endif
#ifndef JSD_WPM_MAX
#define JSD_WPM_MAX      100.0
#endif
#ifndef JSD_WPM_OVER
#define JSD_WPM_OVER     0.06f      /* a sender's learned speed goes no farther above that, in its logarithm, and 3 times below */
#endif
#ifndef JSD_SEEDS
#define JSD_SEEDS        18
#endif
#ifndef JSD_WPM0
#define JSD_WPM0         23.0       /* prior of the speed: log-normal */
#endif
#ifndef JSD_WPM_SD
#define JSD_WPM_SD       0.40
#endif
#ifndef JSD_PROSIGN_P
#define JSD_PROSIGN_P    0.008
#endif
#ifndef JSD_CUT
#define JSD_CUT          7.0f       /* cost of an input that ends within a code */
#endif
#ifndef JSD_TRIM
#define JSD_TRIM         1024       /* a decoder gives back the memory it no longer needs every so many steps: 11 s */
#endif
#ifndef JSD_FIT_STEPS
#define JSD_FIT_STEPS    940.0f     /* the timing score forgets over this many steps: 10 s */
#endif
#ifndef JSD_FIT_START
#define JSD_FIT_START    3.0f       /* what the beginning of a transmission takes off it, besides its speed's prior */
#endif
/* how sure it is that it is Morse (jsd_sure): */
#define JSD_SURE_FIT     15.0f      /* the timing score counts up to this, ... */
#define JSD_SURE_SPEED   0.5f       /* ... less how unlikely the speed is, x the square of its distance, ... */
#define JSD_SURE_GAPS    0.4f       /* ... and this part of how much better Morse explains the gaps than other keying, ... */
#define JSD_SURE_GAPS_MOST 6.0f     /* ... at most this, either way */
#define JSD_SURE_ALL     12.0f      /* and up to this more when all speak for Morse at length, as they do for a weak station in time: ... */
#define JSD_SURE_ALL_FIT 60.0f      /* ... that timing score, from this on, ... */
#define JSD_SURE_ALL_OVER 100.0f    /* ... and wholly when it is so much higher, ... */
#define JSD_SURE_ALL_GAPS 6.0f      /* ... the gaps, unless other keying explains them better by so much, ... */
#define JSD_SURE_ALL_HELD 40.0f     /* ... and what it is better by than a carrier that nobody keys (still_step), from this to twice that */
#define JSD_SURE_STILL   20.0f      /* but up to this against it when it is hardly better than such a carrier, ... */
#define JSD_SURE_HELD    15.0f      /* ... by less than this: in a faint steady one the search sees words */
/* keying that is not Morse (key_step), which that is measured against */
#ifndef JSD_KEY_MAX
#define JSD_KEY_MAX      40         /* hypotheses of it */
#endif
#ifndef JSD_KEY_BEAM
#define JSD_KEY_BEAM     9.0f
#endif
#ifndef JSD_KEY_VAR
#define JSD_KEY_VAR      0.30f      /* variance of the log lengths of marks, and of gaps, before any is known, ... */
#endif
#define JSD_KEY_VAR_N    6.0f       /* ... which counts for this many */
#define JSD_KEY_MEAN     2.1f       /* their mean, ... */
#define JSD_KEY_MEAN_N   0.4f       /* ... which counts for this many */
#define JSD_KEY_LEARN    24.0f      /* the most the last ones count for */
#ifndef JSD_KEY_LEAST
#define JSD_KEY_LEAST    0.6f       /* the least that mean may become: no key is faster */
#endif
#define JSD_KEY_LEAST_LEN 3.5f      /* and the least mean length of the marks and gaps of data */
#define JSD_KEY_FLOOR    0.75f      /* data keeps its state for this part of a bit at least */
#ifndef JSD_KEY_WEAK
#define JSD_KEY_WEAK     0.5f       /* its marks are at least this strong, of the noise ... */
#endif
#define JSD_KEY_WEAKER   0.03f      /* ... and of how strong marks are here */
#ifndef JSD_KEY_OVER
#define JSD_KEY_OVER     40.0f      /* steps without a mark after which the transmission may be over ... */
#endif
#define JSD_KEY_LONG     300.0f     /* ... and after which it is */
#ifndef JSD_KEY_END
#define JSD_KEY_END      6.0f       /* what it costs that it is over with any mark */
#endif

#ifndef JSD_WEAKER
#define JSD_WEAKER       2.0f       /* cost of a transmission that begins at any other strength than the loudest of late */
#endif
#ifndef JSD_BREAK
#define JSD_BREAK        8.0f       /* cost of a gap that ends the transmission before that, ... */
#endif
#ifndef JSD_BREAK_UNITS
#define JSD_BREAK_UNITS  3.0f       /* ... after this many dots: another station answers */
#endif
#ifndef JSD_BREAK_EARLY
#define JSD_BREAK_EARLY  2.5f       /* ... and for each dot it is shorter than this, so much more: a sender's own letter gap */
#endif
#define JSD_BREAK_LATE   5.0f
#ifndef JSD_NET
#define JSD_NET          20.0f      /* a new transmission can always begin, at this cost, whatever else was heard */
#endif
#ifndef JSD_IDLE_UNITS
#define JSD_IDLE_UNITS   16.0f      /* a gap this many dots long ends the transmission */
#endif

#define STEP_MS          10.625f
#define NEG              (-1e30f)
#ifndef JSD_POOL
#define JSD_POOL         8192       /* characters and spaces a decoder can hold in all its hypotheses, at most 32767 */
#endif
#ifdef JSD_LAB
#define JSD_KEEP         1024
#else
#define JSD_KEEP         80         /* of the text all hypotheses share, this many characters and spaces are kept */
#endif
#define LUB_WIDTH        0.08f
#define LMS              4096        /* the most language model states kept, a power of 2: the table grows to it only when it must */
#define WAYS             16384       /* segments that can start in one step */

#if defined(__GNUC__)
#define FAST static inline __attribute__((always_inline))
#else
#define FAST static inline
#endif

#define JSD_NODES        81          /* CVD's trie: 64 codes */
#define JSD_LUB          34          /* bins of the logarithm of the dot length, for recombination */

/* ---- a hypothesis: what it is worth and what it reads (Tok), what it knows of the sender's timing (Tim), and of the carrier and the
 * segment that runs (Car). Very many differ only in the text, or in that and the timing, so they share the rest: a step is worked out
 * once for each carrier, and what a hypothesis adds is little */

/* the timing state: log of the steps per unit; weight, by which every mark is longer and every gap shorter, in units; log
 * deviations of dash, letter gap and word gap from 3, 3 and 7 units */
enum { JSD_LU, JSD_WT, JSD_RD, JSD_RL, JSD_RW, JSD_NX };
#define JSD_NC (JSD_NX * (JSD_NX + 1) / 2)

typedef struct { float mu, is, root, lc; } Len;     /* of the lengths of a class: log mean, inverse variance, its root, log norm */
typedef struct { float mu, v, e; } Lens;            /* the same but for what the edges add: log mean, variance, exp(-mu) */

typedef struct {                    /* as it was learned up to the segment that runs */
    float x[JSD_NX], C[JSD_NC];     /* timing (JSD_LU..) and the lower triangle of its covariance */
    float jit, nj;                  /* element jitter variance, its weight in elements */
    Len m[3];                       /* of the segment that runs: a mark as a dot or a dash; a gap in a letter, after it, or after a word */
    float unit, wide;               /* 1 / dot length, and the same for a sender who sets the letters apart */
    Lens brief;                     /* a dash, if the sender's turn out to be short */
    uint8_t has;                    /* which of m there are, a bit each; the last goes for unit and wide as well; and then brief */
    uint8_t lub;                    /* the dot length for the key */
    int16_t link;                   /* the next free one, if this is, -1: none */
} Tim;
enum { TIM_NONE = JSD_SEEDS, TIM_OWN };              /* the first of every decoder: one for each seed, and that of nobody */

typedef struct {
    float cr, ci, dr, di, w;        /* carrier: the complex amplitude expected, its change per step (fading), its rotation */
    float Pa, Da, Ca;               /* variances of the first two and their covariance along the carrier ... */
    float Px, Dx, Cx;               /* ... and across it */
    float Vw, Cw, Dw;               /* variance of the rotation, and its covariances with the last two, x the amplitude */
    float lev, loose;               /* the marks' power; how little the carrier's estimate said of the running one's, 0 to 1 */
    float amp, back, fade;          /* log of that power, exp of this, which is not quite the same, and the variance it gains per step */
    float phi;                      /* part of the running segment's first step that belongs to it */
    int32_t start, lastMark;        /* start: of the running segment (the next free one, if this is); lastMark: the step the last
                                     * finished mark ended */
    float quick;                    /* how fast the carrier fades, times JSD_Q_FADE: learned from how well it is foreseen */
    float busy;                     /* power of something else that is heard while the key is up, 0: there is none; in JSD_IDLE
                                     * the level of the noise if it is louder than known, ... */
    float hum;                      /* ... and how much better that explains it, at most 0 */
    float er, ei, Ve, Ne;           /* the echo that is heard of the last mark, its variance, and what that gains in a step */
    float gr, gi, Vg;               /* what the first step after a mark has of it, over the mark's carrier, and the variance */
    float lr, li;                   /* that carrier */
    float miss;                     /* the part of that by which the mark that is sent is weaker yet; in that first step 1, then 0 */
    float swing, Vs;                /* chirp: how far the carrier's phase swings after the key goes down, rad, and the variance */
    float ahead;                    /* the part of the swing that is yet to come */
    float hp, hw;                   /* by how much phase and rotation of the carrier are wrong for each rad the swing is wrong */
    uint8_t phase;                  /* JSD_MARK .. */
    uint8_t anew, room;             /* JSD_RUNS_ON .., JSD_USUAL .. */
} Car;

typedef struct {
    float score;                    /* log likelihood ratio against "no signal", priors included, without the running
                                     * segment's duration */
    float rank;                     /* score with the running segment's survival probability: what the beam compares */
    float fit;                      /* how much better Morse explains its lengths than lengths at random would, leaky */
    int32_t hist;                   /* its text, in the pool */
    int16_t lm, lmEnd;              /* the language model after the text so far; if the word ends here as well (after a letter) */
    uint16_t car, tim;
    uint8_t node;                   /* in the trie of codes; 0 in a gap: the letter is over */
    uint8_t wide, brief;            /* JSD_USUAL .. */
} Tok;

enum { JSD_MARK, JSD_GAP, JSD_IDLE, JSD_FREE };        /* the last: a carrier nobody has */
/* the carrier's phase from one mark to the next: a transmitter's runs on, a keyed oscillator's or a program's may start anew
 * with every mark. That is settled when the first mark of a sender ends */
enum { JSD_RUNS_ON, JSD_STARTS_ANEW, JSD_NOT_SETTLED };
/* the gaps after letters and words: as is usual, or wider, the letters set apart for a learner (settled when the first letter of
 * a sender ends). And the dashes: as is usual, or much shorter (settled when the first of them ends). And the room it is heard
 * in, if there is one between a loudspeaker and the microphone: with an echo after every mark (a sender may be found to have
 * that at the end of any mark) */
enum { JSD_USUAL, JSD_SPECIAL };

typedef struct {
    int32_t step;                   /* the end of the code; for a space, the start of the next mark */
    int16_t parent;
    int16_t chr;                    /* table index, JSD_SPACE or JSD_NEW: what follows the parent's code */
} JsdNode;
enum { JSD_SPACE = -1, JSD_NEW = -2 };   /* a space, a new transmission */

/* duration classes: 0 dot, 1 dash, 2 element gap, 3 letter gap, 4 word gap */
static const float NOMINAL[5] = { 1.0f, 3.0f, 1.0f, 3.0f, 7.0f };
static const float SIDE[5] = { 1.0f, 1.0f, -1.0f, -1.0f, -1.0f };    /* a mark is longer by the weight, a gap shorter */
static const int8_t DEV[5] = { -1, JSD_RD, -1, JSD_RL, JSD_RW };      /* the class' own deviation */
static const float JMUL[5] = { 1.0f, 0.65f, 1.2f, 1.3f, 2.0f };      /* jitter of the log length relative to a dot's */
/* what follows a code, besides a letter gap (3) in a word and a word gap (4) at its end */
enum { CLS_RUN = -3, CLS_STRAY = -4 };                                /* a letter gap at its end, a word gap in it */
static float gapLp[4];                                                 /* log probabilities, given that the word ends or not */
#define LP_GO    gapLp[0]
#define LP_STRAY gapLp[1]
#define LP_RUN   gapLp[2]
#define LP_END   gapLp[3]
#define CI(i, j) ((i) >= (j) ? (i) * ((i) + 1) / 2 + (j) : (j) * ((j) + 1) / 2 + (i))

/* ---- tables, shared by every instance: built by jsd_new, only read after */
typedef struct { int16_t child[2], parent, chr; int8_t elem, depth; } Node;
static Node T[JSD_NODES];
static int nT;
static int8_t symOf[CHR_TABLE_LEN]; /* the language model's symbol of a code, -1 if it has none */
static float share[CHR_TABLE_LEN];  /* of several codes for one symbol; without a symbol, of all those */
static float logQ[1200];            /* log of the normal survival function at -4 + i / 100 */
static float lutLog[1025];          /* log2 mantissa table */
static float seedLu[JSD_SEEDS], seedLp[JSD_SEEDS];         /* dot lengths a transmission is tried at, and their prior */
static Tim FIXED[TIM_OWN];                                 /* what is known of a sender's timing before anything is */
static float luLeast, luMost;                              /* and between which one is learned */
static int ready;

FAST float flog(float x)          /* natural logarithm, relative error below 1e-4 */
{
    union { float f; uint32_t i; } u;
    int e, k;
    float m;
    u.f = x;
    e = (int)(u.i >> 23) - 127;
    u.i = (u.i & 0x7fffffu) | 0x3f800000u;
    m = (u.f - 1.0f) * 1024.0f;
    k = (int)m;
    return ((float)e + lutLog[k] + (lutLog[k + 1] - lutLog[k]) * (m - k)) * 0.69314718f;
}

/* cos and sin of |x| < 2, for the carrier's rotation in a step */
FAST void rot(float x, float *c, float *s)
{
    float q = x * x;
    *c = 1.0f - q * (0.5f - q * (1.0f / 24.0f - q * (1.0f / 720.0f - q * (1.0f / 40320.0f))));
    *s = x * (1.0f - q * (1.0f / 6.0f - q * (1.0f / 120.0f - q * (1.0f / 5040.0f))));
}

FAST float survival(float x)      /* log P(normal > x) */
{
    float p = (x + 4.0f) * 100.0f;
    int k;
    if (p <= 0.0f) return 0.0f;
    if (p >= 1198.0f) return logQ[1198] - (x - 7.98f) * 8.5f;
    k = (int)p;
    return logQ[k] + (logQ[k + 1] - logQ[k]) * (p - k);
}

/* ---- timing */
static int lub_of(float lu)
{
    int b = (int)((lu - 0.4f) / LUB_WIDTH);                    /* 0.4: 75 WPM */
    return b < 0 ? 0 : (b >= JSD_LUB ? JSD_LUB - 1 : b);
}

/* the expected log length of class cls and its derivatives by the timing state: that by JSD_LU is 1, h: by JSD_WT and by the class'
 * own deviation, if it has one; the others are 0 */
FAST float expect(const Tim *t, int cls, float h[2])
{
    const int dev = DEV[cls];
    const float n = NOMINAL[cls] * (dev >= 0 ? expf(t->x[dev]) : 1.0f);
    float m = n + SIDE[cls] * t->x[JSD_WT];
    if (m < 0.3f) m = 0.3f;
    h[0] = SIDE[cls] / m;
    h[1] = dev >= 0 ? n / m : 0.0f;
    return t->x[JSD_LU] + flog(m);
}

/* a component of C h ... */
FAST float gain_of(const Tim *t, int i, int dev, const float h[2])
{
    const float g = t->C[CI(i, JSD_LU)] + t->C[CI(i, JSD_WT)] * h[0];
    return dev >= 0 ? g + t->C[CI(i, dev)] * h[1] : g;
}

/* ... and h' C h, given those that count: by JSD_LU, JSD_WT and the class' own */
FAST float spread(float lu, float wt, float own, int dev, const float h[2])
{
    const float v = lu + wt * h[0];
    return dev >= 0 ? v + own * h[1] : v;
}

/* prepares the length model of a segment of class cls */
static Lens lens_of(const Tim *t, int cls)
{
    const int dev = DEV[cls];
    float h[2];
    Lens r;
    r.mu = expect(t, cls, h);
    r.e = expf(-r.mu);
    r.v = spread(gain_of(t, JSD_LU, dev, h), gain_of(t, JSD_WT, dev, h), dev >= 0 ? gain_of(t, dev, dev, h) : 0.0f, dev, h)
          + t->jit * JMUL[cls] * JMUL[cls];
    return r;
}

FAST Len between(const Lens *a, float quant)                   /* the edges, which are known to a part of a step */
{
    const float v = a->v + quant * a->e * a->e;
    Len r;
    r.mu = a->mu;
    r.is = 1.0f / v;
    r.root = sqrtf(r.is);
    r.lc = -0.5f * flog(6.2831853f * v) - a->mu;               /* density per step near the mean */
    return r;
}

static Len model(const Tim *t, int cls, float quant)
{
    const Lens a = lens_of(t, cls);
    return between(&a, quant);
}

/* log density of a length (steps), which is log-normal */
FAST float len_ll(float loglen, const Len *m)
{
    const float x = loglen - m->mu, q = x * x * m->is;
    return m->lc - 0.5f * q - x;
}

/* learns a segment of class cls that lasted exp(loglen) steps */
static void learn(Tim *t, int cls, float loglen, float quant)
{
    const int dev = DEV[cls];
    float h[2], g[JSD_NX], mu = expect(t, cls, h), e = expf(-mu), R = t->jit * JMUL[cls] * JMUL[cls] + quant * e * e;
    float is, r = loglen - mu, r2;
    int i, j, k;
    for (i = 0; i < JSD_NX; i++) g[i] = gain_of(t, i, dev, h);
    is = 1.0f / (spread(g[JSD_LU], g[JSD_WT], dev >= 0 ? g[dev] : 0.0f, dev, h) + R);
    if (r * r * is > 9.0f) r *= 3.0f / sqrtf(r * r * is);      /* an outlier moves it no more than a 3 sigma one */
    for (i = k = 0; i < JSD_NX; i++) {
        t->x[i] += g[i] * is * r;
        for (j = 0; j <= i; j++) t->C[k++] -= g[i] * g[j] * is;
    }
    if (t->x[JSD_LU] < luLeast) t->x[JSD_LU] = luLeast;
    else if (t->x[JSD_LU] > luMost) t->x[JSD_LU] = luMost;
    t->C[CI(JSD_LU, JSD_LU)] += 0.0001f;
    t->C[CI(JSD_WT, JSD_WT)] += 0.0001f;
    t->C[CI(JSD_RD, JSD_RD)] += 0.0001f;
    t->C[CI(JSD_RL, JSD_RL)] += 0.0002f;
    t->C[CI(JSD_RW, JSD_RW)] += 0.0004f;
    if (cls < 3) {                                             /* the jitter of dots, dashes and element gaps */
        r2 = (r * r * R * is - quant * e * e) / (JMUL[cls] * JMUL[cls]);
        if (r2 < 0.0f) r2 = 0.0f;
        t->jit = (t->jit * t->nj + r2) / (t->nj + 1.0f);
        if (t->jit < JSD_JIT_MIN * JSD_JIT_MIN) t->jit = JSD_JIT_MIN * JSD_JIT_MIN;
        if (t->jit > JSD_JIT_MAX * JSD_JIT_MAX) t->jit = JSD_JIT_MAX * JSD_JIT_MAX;
        if (t->nj < 24.0f) t->nj += 1.0f;
    }
}

/* a sender whose dashes turn out to be short */
static void short_dashes(Tim *t)
{
    t->x[JSD_RD] += JSD_BRIEF_BY;
    t->C[CI(JSD_RD, JSD_RD)] += JSD_BRIEF_SD * JSD_BRIEF_SD;
}

static const Lens *brief_dash(Tim *t)
{
    if (!(t->has & 8)) {
        Tim v = *t;
        short_dashes(&v);
        t->brief = lens_of(&v, 1);
        t->has |= 8;
    }
    return &t->brief;
}

/* a sender who turns out to set the letters apart: both kinds of gaps are longer by the same factor */
static void set_apart(Tim *t)
{
    const float v = JSD_WIDE_SD * JSD_WIDE_SD;
    t->x[JSD_RL] += JSD_WIDE_BY; t->x[JSD_RW] += JSD_WIDE_BY;
    t->C[CI(JSD_RL, JSD_RL)] += v; t->C[CI(JSD_RW, JSD_RW)] += v; t->C[CI(JSD_RL, JSD_RW)] += v;
}

/* the models of a mark at a node, of a gap in a letter, and of one after it, for a segment that begins at an edge of that uncertainty */
static void for_mark(Tim *t, int elem, float quant)
{
    if (!(t->has >> elem & 1)) t->m[elem] = model(t, elem, quant);
    t->has |= (uint8_t)(1 << elem);
}

static void for_gap(Tim *t, int over, float quant)
{
    if (t->has >> over & 1) return;
    t->has |= (uint8_t)(1 << over);
    if (!over) { t->m[0] = model(t, 2, quant); return; }
    t->m[1] = model(t, 3, quant);
    t->m[2] = model(t, 4, quant);
    t->unit = expf(-t->x[JSD_LU]);
    t->wide = expf(JSD_RL_MEAN - t->x[JSD_RL]);
}

#define Q1 (1.0f / 12.0f)
#define QUANT(part) (2.0f * Q1 * (part) + 0.003f)              /* the variance of a length by its two edges, in steps */

static void build_timing(void)                                 /* that of a sender of whom nothing is known, at each speed */
{
    const float g = (float)((log(JSD_WPM_MAX / JSD_WPM_MIN)) / (JSD_SEEDS - 1));
    int i;
    memset(FIXED, 0, sizeof FIXED);
    for (i = 0; i < JSD_SEEDS; i++) {
        Tim *t = &FIXED[i];
        t->x[JSD_LU] = seedLu[i];
        t->x[JSD_RL] = JSD_RL_MEAN;
        t->x[JSD_RW] = JSD_RW_MEAN;
        t->C[CI(JSD_LU, JSD_LU)] = g * g / 8.0f;
        t->C[CI(JSD_WT, JSD_WT)] = JSD_WT_SD * JSD_WT_SD;
        t->C[CI(JSD_RD, JSD_RD)] = JSD_RD_SD * JSD_RD_SD;
        t->C[CI(JSD_RL, JSD_RL)] = JSD_RL_SD * JSD_RL_SD;
        t->C[CI(JSD_RW, JSD_RW)] = JSD_RW_SD * JSD_RW_SD;
        t->C[CI(JSD_RL, JSD_RW)] = JSD_RLW * JSD_RL_SD * JSD_RW_SD;
        t->jit = JSD_JIT0 * JSD_JIT0;
        t->nj = JSD_JIT_N;
        t->lub = (uint8_t)lub_of(seedLu[i]);
        for_mark(t, 0, QUANT(1.0f));
        for_mark(t, 1, QUANT(1.0f));
    }
    FIXED[TIM_NONE].x[JSD_LU] = NEG;
}

static void build(void)
{
    float bySym[LNG_N] = { 0 }, others = 0.0f;
    int i, n;
    if (ready) return;
    lng_init();
    for (i = 0; i <= 1024; i++) lutLog[i] = (float)log2(1.0 + i / 1024.0);
    for (i = 0; i < 1200; i++) logQ[i] = (float)log(0.5 * erfc((-4.0 + i / 100.0) / sqrt(2.0)));
    LP_GO = logf(1.0f - JSD_STRAY); LP_STRAY = logf(JSD_STRAY); LP_RUN = logf(JSD_RUN_ON); LP_END = logf(1.0f - JSD_RUN_ON);
    nT = 1;
    T[0].child[0] = T[0].child[1] = -1; T[0].parent = -1; T[0].chr = -1; T[0].elem = -1; T[0].depth = 0;
    for (i = 0; i < chr_table_size(); i++) {
        const char *p = chr_table_pattern(i), *o = chr_table_out(i);
        int cur = 0;
        for (; *p; p++) {
            int e = *p == '-';
            if (T[cur].child[e] < 0) {
                n = nT++;
                T[n].child[0] = T[n].child[1] = -1;
                T[n].parent = (int16_t)cur; T[n].chr = -1; T[n].elem = (int8_t)e; T[n].depth = (int8_t)(T[cur].depth + 1);
                T[cur].child[e] = (int16_t)n;
            }
            cur = T[cur].child[e];
        }
        T[cur].chr = (int16_t)i;
        symOf[i] = (int8_t)(o[0] && !o[1] ? lng_symbol(o[0]) : -1);
        share[i] = (float)chr_table_weight(i);
        if (symOf[i] >= 0) bySym[symOf[i]] += share[i]; else others += share[i];
    }
    for (i = 0; i < chr_table_size(); i++) share[i] /= symOf[i] >= 0 ? bySym[symOf[i]] : others;
    {
        double lo = log(1200.0 / STEP_MS / JSD_WPM_MAX), hi = log(1200.0 / STEP_MS / JSD_WPM_MIN), z = 0.0;
        luLeast = (float)lo - JSD_WPM_OVER; luMost = (float)hi + 3.0f * JSD_WPM_OVER;
        for (i = 0; i < JSD_SEEDS; i++) {
            double lu = lo + (hi - lo) * i / (JSD_SEEDS - 1), x = (lu - log(1200.0 / STEP_MS / JSD_WPM0)) / JSD_WPM_SD;
            seedLu[i] = (float)lu;
            seedLp[i] = (float)(-0.5 * x * x);
            z += exp(seedLp[i]);
        }
        for (i = 0; i < JSD_SEEDS; i++) seedLp[i] -= (float)log(z);
    }
    build_timing();
    ready = 1;
}

/* ---- decoder */
typedef struct {                    /* the language model after some text, laid out over the trie of codes */
    LngState state;
    LngState ended;                 /* the state after the word's end, -1: not looked up yet */
    float end, pEnd;                /* log P(the word ends), and P */
    float word;                     /* P(the gap after the letter is one after a word) */
    float early;                    /* what that gap's survival counts while it is too short to end */
    int16_t link;                   /* another one with the same hash, or the next free one; -1: none */
    uint8_t used;
    float mass[JSD_NODES];          /* log P(one of the codes below the node comes next) */
    float code[CHR_TABLE_LEN];      /* log P(the code comes next) */
    LngState next[CHR_TABLE_LEN];   /* the state after the code, -1: not looked up yet */
} Lm;

typedef struct {                    /* the best way into a segment starting now */
    uint64_t key;                   /* what the segment is and what was heard before it; two ways into the same are merged */
    float score;
    uint16_t src;
    int8_t cls;
} Way;

typedef struct { float score, rank; int src; } On;             /* a hypothesis whose segment goes on */

typedef struct {                    /* what a step is to a carrier */
    float le;                       /* it is an edge: log likelihood, ... */
    float phi;                      /* ... the part of the step in which the key was down, ... */
    float endLog, power;            /* ... the log of the ended segment's length, log likelihood of its power if it is a mark, ... */
    float gain;                     /* it is none: the gain of log likelihood, ... */
    float len, lenLog;              /* ... the length of the segment, and its log */
    float quant, cutPhi, cutLen, cutLog;                       /* the edge as those segments see it that begin with it, see cut() */
    uint8_t ends, loud;             /* an edge: whether the segment is long enough for that, and whether an echo of it would be heard */
    uint8_t cut;                    /* whether cutPhi .. are there */
    uint8_t phase, anew, room;      /* those of the carrier */
    int16_t cars, tims;             /* the last carrier and the last timing made of it in this step, -1: none */
} Now;

typedef struct {                    /* how a carrier or a timing was made in this step, so that it is made only once */
    int16_t next;                   /* the one made before of the same carrier, -1: none */
    uint8_t how;                    /* MADE_.. */
    uint16_t of;                    /* the timing it was learned from, ... */
    float ll;                       /* ... and the log density of the length that was learned */
} Made;

typedef struct {                    /* keying that is not Morse (key_step) */
    Car c;
    float score, rank;
    int way;                        /* KEY_BROAD or KEY_DATA */
    float mean[2], var[2], n[2];    /* of a mark's and of a gap's log length, and how many of them that is from; ... */
    float each, bits;               /* ... or the mean length of either, and from how many */
    float mu, is, root, lc, rise;   /* the length model of the segment that runs */
} Key;
typedef struct { float score, all, phi, quant, len, p2; int src; } KeyWay;    /* the best way into a segment, and all together */
enum { KEY_BROAD, KEY_DATA, KEY_WAYS };
enum { TO_GAP, TO_MARK, TO_NEW, TO_AGAIN, TO };                /* the last two: a mark that begins a transmission, or a new carrier */

#ifdef JSD_LAB
/* lab only: hypotheses whose codes are not a prefix of this sequence of table indices are dropped (spaces are free) */
int jsd_force[1024], jsd_nforce = 0;
static int forced(int depth, int chr) { return !jsd_nforce || (depth < jsd_nforce && jsd_force[depth] == chr); }
static int depth_of(const struct Jsd *d, int32_t h);
#endif

struct JsdShared {                  /* all of it grows with what the decoders need */
    /* a step's work: */
    On *on;
    Now *now;                       /* for each carrier ... */
    Car *was;                       /* ... that, and the carrier itself before it has learned from the step */
    Made *carOf, *timOf;            /* how the new carriers and timings were made */
    Tok *fresh;                     /* the new hypotheses */
    uint8_t *carHas, *timHas;       /* whether there is a hypothesis with it */
    uint16_t *list;                 /* numbers of carriers or timings: a place for each, for one of each kind; see hear() and sweep() */
    int onCap, nowCap, wasCap, carOfCap, timOfCap, freshCap, carHasCap, timHasCap, listCap;
    int sender;                     /* the carrier of a new sender, -1: none yet */
    Way *way;                       /* in the order they were found in, ... */
    uint16_t *find;                 /* ... and by their keys: 1 + the place there, 0: empty */
    int nWay, wayCap, findCap, findBits;
    Key key[JSD_KEY_MAX + KEY_WAYS * TO + 1];
    /* the language model's states in use: */
    Lm *lm;                         /* [0]: the beginning of an over */
    int16_t *lmHead;                /* by their hash */
    int lmCap, nLmFree, lmFree;
    int16_t *kid, *kids;            /* pool_gc: one that has this as parent, and how many do; the end of a text counts as two */
    int kidCap, kidsCap;
    Jsd *first;
};

struct Jsd {
    JsdShared *s;
    Jsd *next;
    Tok *tok;                       /* the hypotheses, ... */
    Car *car;                       /* ... their carriers, ... */
    Tim *tim;                       /* ... and timings, after TIM_OWN that never change */
    int n, nCar, nTim, tokCap, carCap, timCap, best;           /* nCar, nTim: with the free ones among them */
    int carFree, timFree;           /* the first free ones, -1: none */
    int most, few;                  /* no more than this many are kept, and beyond the beam no more than this with those in it */
    int near;                       /* so many are in the beam */
    double base;                    /* subtracted from every score so far */
    int32_t step;
    float rot0;                     /* carrier offset new transmissions start from */
    float hum;                      /* what louder noise than is known costs (hum_ll) */
    float gaps;                     /* how much better Morse explains the steps in which the key is up, leaky */
    float held;                     /* and how much better the steps of its transmissions than a carrier that nobody keys, leaky */
    Car still;                      /* the same signal as such a carrier */
    Key *key;                       /* the same signal as keying that is not Morse: hypotheses */
    int nKey, keyCap;
    float keySum, sum;              /* log of the sum of its hypotheses' likelihoods over the best one's, and of those of tok */
    JsdNode *pool;
    int poolCap, freeHead, freeCount;
};

/* room for n of them in an array of cap; the old one, and cap as it was, if there is no memory */
static void *more(void *old, int *cap, int n, size_t size)
{
    void *p;
    if (n <= *cap) return old;
    n += n / 2 + 16;
    p = realloc(old, (size_t)n * size);
    if (!p) return old;
    *cap = n;
    return p;
}
#define MORE(what, cap, n) (what = more(what, &(cap), n, sizeof *(what)), (cap) >= (n))

/* the same array with no more places than n of them ask for, if it has far more */
static void *fit(void *old, int *cap, int n, size_t size)
{
    void *p;
    n += n / 2 + 16;
    if (*cap < 2 * n) return old;
    p = realloc(old, (size_t)n * size);
    if (!p) return old;
    *cap = n;
    return p;
}
#define FIT(what, cap, n) (what = fit(what, &(cap), n, sizeof *(what)))

/* a place for one more carrier, or timing; -1: there is no memory. They may have to move for it */
static int new_car(Jsd *d)
{
    const int i = d->carFree;
    if (i >= 0) { d->carFree = d->car[i].start; return i; }
    return MORE(d->car, d->carCap, d->nCar + 1) ? d->nCar++ : -1;
}

static int new_tim(Jsd *d)
{
    const int i = d->timFree;
    if (i >= 0) { d->timFree = d->tim[i].link; return i; }
    return MORE(d->tim, d->timCap, d->nTim + 1) ? d->nTim++ : -1;
}

/* the places of the carriers and timings without a hypothesis are free. Whether nobody is heard in one of the others */
static int sweep(Jsd *d)
{
    const JsdShared *S = d->s;
    uint16_t *gone = S->list;
    int i, n, idle = 0;
    while (d->nCar > 0 && !S->carHas[d->nCar - 1]) d->nCar--;
    while (d->nTim > TIM_OWN && !S->timHas[d->nTim - 1]) d->nTim--;
    for (i = n = 0; i < d->nCar; i++) {                        /* which are free cannot be guessed, so there is no branch on it */
        gone[n] = (uint16_t)i;
        n += !S->carHas[i];
        idle |= S->carHas[i] & (d->car[i].phase == JSD_IDLE);
    }
    for (d->carFree = -1; n-- > 0; d->carFree = gone[n]) { d->car[gone[n]].phase = JSD_FREE; d->car[gone[n]].start = d->carFree; }
    for (i = TIM_OWN, n = 0; i < d->nTim; i++) { gone[n] = (uint16_t)i; n += !S->timHas[i]; }
    for (d->timFree = -1; n-- > 0; d->timFree = gone[n]) d->tim[gone[n]].link = (int16_t)d->timFree;
    return idle;
}

static void pool_clear(Jsd *d)
{
    int i;
    for (i = 0; i < d->poolCap; i++) d->pool[i].parent = (int16_t)(i + 1 < d->poolCap ? i + 1 : -1);
    d->freeHead = d->poolCap ? 0 : -1;
    d->freeCount = d->poolCap;
}

/* frees the text no hypothesis holds any more, and of the text they all have in common all but the end */
static void pool_gc(Jsd *d)
{
    JsdShared *S = d->s;
    JsdNode *q = d->pool;
    int16_t *kid, *kids;
    int i, h, p, root = -1, roots = 0;
    if (!MORE(S->kid, S->kidCap, d->poolCap) || !MORE(S->kids, S->kidsCap, d->poolCap)) return;
    kid = S->kid; kids = S->kids;
    memset(kids, 0, (size_t)d->poolCap * sizeof *kids);
    for (i = 0; i < d->n; i++) {
        h = d->tok[i].hist;
        if (h < 0) { roots = 2; continue; }                    /* one without a text: nothing is common to all */
        p = kids[h];
        kids[h] += 2;
        while (!p) {                                           /* the first time it is met */
            if (q[h].parent < 0) { root = h; roots++; break; }
            kid[q[h].parent] = (int16_t)h;
            h = q[h].parent;
            p = kids[h]++;
        }
    }
#ifndef JSD_LAB
    if (roots == 1) {
        for (h = root; kids[h] == 1; h = kid[h]) {}
        for (i = 0; i < JSD_KEEP && h >= 0; i++) h = q[h].parent;
        if (h >= 0) {
            p = q[h].parent;
            q[h].parent = -1;
            for (; p >= 0; p = q[p].parent) kids[p] = 0;
        }
    }
#else
    (void)root; (void)roots;
#endif
    d->freeHead = -1;
    d->freeCount = 0;
    for (i = d->poolCap - 1; i >= 0; i--)
        if (!kids[i]) { q[i].parent = (int16_t)d->freeHead; d->freeHead = i; d->freeCount++; }
}

/* sees to it that so many characters and spaces can be added, if they can */
static void pool_room(Jsd *d, int need)
{
    int i, n = d->poolCap;
    JsdNode *q;
    if (d->freeCount >= need) return;
    if (n) pool_gc(d);
    if (d->freeCount >= need + n / 2 || n == JSD_POOL) return;
    while (n < JSD_POOL && d->freeCount + n - d->poolCap < need + n / 2) n = n ? 2 * n : 256;
    if (n > JSD_POOL) n = JSD_POOL;
    q = realloc(d->pool, (size_t)n * sizeof *q);
    if (!q) return;
    d->pool = q;
    for (i = n - 1; i >= d->poolCap; i--) { q[i].parent = (int16_t)d->freeHead; d->freeHead = i; d->freeCount++; }
    d->poolCap = n;
}

#ifdef JSD_LAB
static int depth_of(const Jsd *d, int32_t h)
{
    int n = 0;
    for (; h >= 0; h = d->pool[h].parent) n += d->pool[h].chr >= 0;
    return n;
}
#endif

static int32_t pool_new(Jsd *d, int32_t parent, int chr)      /* the caller has seen that one is free */
{
    int32_t i = d->freeHead;
    d->freeHead = d->pool[i].parent;
    d->freeCount--;
    d->pool[i].parent = (int16_t)parent;
    d->pool[i].chr = (int16_t)chr;
    d->pool[i].step = d->step;
    return i;
}

/* the key of a segment: its kind, its node in the trie, the speed, whether an over begins, and the language model's state but for how
 * far the text seems to be code groups: with that, hypotheses with the same text to go by crowd others out near the noise */
enum { KIND_MARK, KIND_EGAP, KIND_CGAP, KIND_IDLE };
FAST uint64_t key_of(int kind, int node, int lub, int first, LngState state)
{
    return (uint64_t)kind | (uint64_t)node << 2 | (uint64_t)lub << 10 | (uint64_t)first << 16
           | (uint64_t)(uint32_t)(state & LNG_TEXT) << 17;
}
#define KEY_WAY(anew, wide, brief, room) ((uint64_t)((anew) | (wide) << 2 | (brief) << 4 | (room) << 6) << 49)   /* and the sender's ways */
#define KEY_ANEW(k) ((int)((k) >> 49 & 3))
#define KEY_WIDE(k) ((int)((k) >> 51 & 3))
#define KEY_BRIEF(k) ((int)((k) >> 53 & 3))
#define KEY_ROOM(k) ((int)((k) >> 55 & 3))
#define KEY_KIND(k) ((int)((k) & 3))
#define KEY_NODE(k) ((int)((k) >> 2 & 255))

/* ---- the language model's states in use */
static uint32_t lm_hash(const JsdShared *S, LngState s) { return ((uint32_t)s * 2654435761u) >> 7 & (uint32_t)(S->lmCap - 1); }

static void lm_enter(JsdShared *S, int i)
{
    const uint32_t h = lm_hash(S, S->lm[i].state);
    S->lm[i].link = S->lmHead[h];
    S->lmHead[h] = (int16_t)i;
}

/* all entries by their hash again, and the unused ones free */
static void lm_sort(JsdShared *S)
{
    int i;
    memset(S->lmHead, -1, (size_t)S->lmCap * sizeof *S->lmHead);
    S->lmFree = -1;
    S->nLmFree = 0;
    for (i = S->lmCap - 1; i >= 0; i--)
        if (S->lm[i].used) lm_enter(S, i);
        else { S->lm[i].link = (int16_t)S->lmFree; S->lmFree = i; S->nLmFree++; }
}

static int lm_more(JsdShared *S)                               /* twice as many, if there can be; all that there are stay */
{
    const int n = S->lmCap ? 2 * S->lmCap : 128;
    int i;
    Lm *p;
    int16_t *h;
    if (n > LMS) return 0;
    p = realloc(S->lm, (size_t)n * sizeof *p);
    if (!p) return 0;
    S->lm = p;
    h = realloc(S->lmHead, (size_t)n * sizeof *h);
    if (!h) return 0;
    S->lmHead = h;
    for (i = 0; i < S->lmCap; i++) p[i].used = 1;
    for (i = S->lmFree; i >= 0; i = p[i].link) p[i].used = 0;
    for (i = S->lmCap; i < n; i++) p[i].used = 0;
    S->lmCap = n;
    lm_sort(S);
    return 1;
}

/* log probability that the gap after a letter lasts longer, given those of one in a word and of one after it; word: that of the latter */
FAST float lasts(float word, float in, float after)
{
    return flog(0.95f * ((1.0f - word) * (in < 0.0f ? expf(in) : 1.0f) + word * (after < 0.0f ? expf(after) : 1.0f)) + 0.05f);
}

/* the entry of a state, made if there is none yet; -1 if there is no room */
static int lm_of(JsdShared *S, LngState s)
{
    float p[LNG_N], m[JSD_NODES];
    int i, n;
    Lm *e;
    for (i = S->lmHead[lm_hash(S, s)]; i >= 0; i = S->lm[i].link) if (S->lm[i].state == s) return i;
    if (!S->nLmFree && !lm_more(S)) return -1;
    i = S->lmFree;
    e = &S->lm[i];
    S->lmFree = e->link;
    S->nLmFree--;
    e->state = s;
    e->ended = -1;
    lm_enter(S, i);
    lng_probs(s, p);
    for (n = 0; n < nT; n++) {
        int c = T[n].chr;
        m[n] = c < 0 ? 0.0f : symOf[c] >= 0 ? p[symOf[c]] * share[c] : JSD_PROSIGN_P * share[c];
        if (c >= 0) { e->code[c] = flog(m[n] + 1e-12f); e->next[c] = -1; }
    }
    for (n = nT - 1; n > 0; n--) m[T[n].parent] += m[n];       /* children come after their parents */
    for (n = 0; n < nT; n++) e->mass[n] = flog(m[n] + 1e-12f);
    e->pEnd = p[LNG_END];
    e->end = flog(p[LNG_END] + 1e-6f);
    e->word = (1.0f - e->pEnd) * JSD_STRAY + e->pEnd * (1.0f - JSD_RUN_ON);
    e->early = lasts(e->word, 0.0f, 0.0f);
    return i;
}

static void lm_gc(JsdShared *S)
{
    const Jsd *j;
    int i;
    for (i = 0; i < S->lmCap; i++) S->lm[i].used = 0;
    S->lm[0].used = 1;
    for (j = S->first; j; j = j->next)
        for (i = 0; i < j->n; i++) S->lm[j->tok[i].lm].used = S->lm[j->tok[i].lmEnd].used = 1;
    lm_sort(S);
}

/* half as many, if half of those will do for what is in use: the rest are made again when they are needed */
static void lm_fit(JsdShared *S)
{
    const int half = S->lmCap / 2;
    Jsd *j;
    Lm *p;
    int16_t *h;
    int i;
    lm_gc(S);
    if (half < 128 || S->lmCap - S->nLmFree > half / 2) return;
    for (i = half; i < S->lmCap; i++)
        if (S->lm[i].used) {                                   /* to a free place, of which the first ones are the lowest */
            const int to = S->lmFree;
            S->lmFree = S->lm[to].link;
            S->lm[to] = S->lm[i];
            S->lm[i].link = (int16_t)to;
        }
    for (j = S->first; j; j = j->next)
        for (i = 0; i < j->n; i++) {
            Tok *t = &j->tok[i];
            if (t->lm >= half) t->lm = S->lm[t->lm].link;
            if (t->lmEnd >= half) t->lmEnd = S->lm[t->lmEnd].link;
        }
    S->lmCap = half;
    p = realloc(S->lm, (size_t)half * sizeof *p);
    if (p) S->lm = p;
    h = realloc(S->lmHead, (size_t)half * sizeof *h);
    if (h) S->lmHead = h;
    lm_sort(S);
}

static LngState lm_ended(Lm *e)
{
    if (e->ended < 0) e->ended = lng_next(e->state, LNG_END);
    return e->ended;
}

static LngState lm_after(Lm *e, int chr)                       /* the state after a code */
{
    if (e->next[chr] < 0) e->next[chr] = symOf[chr] >= 0 ? lng_next(e->state, symOf[chr]) : lng_start();
    return e->next[chr];
}

/* ---- nobody is heard */
static void car_idle(Car *c)
{
    memset(c, 0, sizeof *c);
    c->phase = JSD_IDLE;
    c->lastMark = -1;
    c->hum = NEG;
}

static void token_idle(Tok *t)
{
    memset(t, 0, sizeof *t);
    t->hist = -1;
    t->tim = TIM_NONE;
}

static void key_idle(Key *k)
{
    memset(k, 0, sizeof *k);
    car_idle(&k->c);
}

void jsd_reset(Jsd *d)
{
    pool_clear(d);
    token_idle(&d->tok[0]);
    car_idle(&d->car[0]);
    d->n = d->nCar = 1;
    d->nTim = TIM_OWN;
    d->carFree = d->timFree = -1;
    d->best = 0;
    d->base = 0.0;
    d->step = 0;
    d->gaps = d->held = d->keySum = d->sum = 0.0f;
    car_idle(&d->still);
    key_idle(&d->key[0]);
    d->nKey = 1;
}

void jsd_init_tables(void) { build(); }

JsdShared *jsd_shared_new(void)
{
    JsdShared *S = calloc(1, sizeof *S);
    build();
    S->lmFree = -1;
    (void)lm_more(S);
    (void)lm_of(S, lng_start());
    return S;
}

/* what only a step needs */
static void scratch_free(JsdShared *S)
{
    free(S->on); free(S->now); free(S->was); free(S->carOf); free(S->timOf); free(S->fresh); free(S->carHas); free(S->timHas);
    free(S->list); free(S->way); free(S->find); free(S->kid); free(S->kids);
    S->on = NULL; S->now = NULL; S->was = NULL; S->carOf = S->timOf = NULL; S->fresh = NULL; S->carHas = S->timHas = NULL; S->list = NULL;
    S->way = NULL; S->find = NULL; S->kid = S->kids = NULL;
    S->onCap = S->nowCap = S->wasCap = S->carOfCap = S->timOfCap = S->freshCap = S->carHasCap = S->timHasCap = S->listCap = 0;
    S->wayCap = S->findCap = S->kidCap = S->kidsCap = 0;
}

void jsd_shared_free(JsdShared *S)
{
    if (!S) return;
    scratch_free(S);
    free(S->lm); free(S->lmHead);
    free(S);
}

Jsd *jsd_new(JsdShared *S)
{
    Jsd *d = calloc(1, sizeof *d);
    d->s = S;
    d->most = JSD_MAX;
    d->few = JSD_FEW;
    d->hum = JSD_HUM;
    (void)MORE(d->tok, d->tokCap, 32);
    (void)MORE(d->car, d->carCap, 16);
    (void)MORE(d->tim, d->timCap, TIM_OWN + 16);
    (void)MORE(d->key, d->keyCap, JSD_KEY_MAX);
    memcpy(d->tim, FIXED, sizeof FIXED);
    d->next = S->first;
    S->first = d;
    jsd_reset(d);
    return d;
}

void jsd_free(Jsd *d)
{
    Jsd **p;
    if (!d) return;
    for (p = &d->s->first; *p != d; p = &(*p)->next) {}
    *p = d->next;
    free(d->tok); free(d->car); free(d->tim); free(d->key); free(d->pool); free(d);
}

void jsd_set_rotation(Jsd *d, float w) { d->rot0 = w; }
void jsd_set_hum(Jsd *d, float cost) { d->hum = cost; }

/* ---- the carrier */
/* log likelihood of a finished mark's power given the sender's level, and the gain with which it changes that level */
static float amp_ll(const Car *t, float p2, float noise, float len, float *gain, float *lp, float *fade)
{
    float first = t->lastMark < 0 ? JSD_AMP_FIRST : 0.0f;
    float own = 2.0f * noise / (len * t->back), v = JSD_AMP_VAR + first + own, r;
    *lp = flog(p2 + 1e-3f * noise);
    r = *lp - t->amp;
    *fade = t->fade;
    if (t->lastMark >= 0) {
        float n = (float)(t->start - t->lastMark) + 0.5f * len, f = (r * r - v) / n;
        if (f < JSD_AMP_FADE_MIN) f = JSD_AMP_FADE_MIN;
        if (f > JSD_AMP_FADE_MAX) f = JSD_AMP_FADE_MAX;
        *fade += (f - *fade) / (JSD_AMP_FADE_N + 1.0f);
        v += t->fade * n;
    }
    *gain = (v - own - 0.6f * JSD_AMP_VAR) / v;
    r = r * r / v;
    return -0.5f * (r < 9.0f ? r : 9.0f + 0.5f * (r - 9.0f));
}

/* moves a hypothesis' carrier on by one step. Fading is a carrier that wanders in the complex plane, with some inertia: it is
 * weak where it passes zero, and its phase turns over there */
static void carrier_step(Car *t)
{
    const float a = 1.0f - JSD_FORGET, b = 1.0f - JSD_FADE_FORGET, more = JSD_FORGET * t->lev;
    float cs, sn, r, i, p0, p2;
    if (t->Pa == 0.0f) return;
    rot(t->w, &cs, &sn);
    t->hp += t->hw;
    r = t->dr * cs - t->di * sn; t->di = t->dr * sn + t->di * cs; t->dr = r;
    r = t->cr * cs - t->ci * sn; i = t->cr * sn + t->ci * cs;
    p0 = r * r + i * i;
    t->cr = a * (r + t->dr); t->ci = a * (i + t->di);
    p2 = t->cr * t->cr + t->ci * t->ci;
    t->dr *= b; t->di *= b;
    t->Pa = a * a * (t->Pa + 2.0f * t->Ca + t->Da) + more;
    t->Px = a * a * (t->Px + 2.0f * (t->Cx + t->Cw + t->Dw) + t->Dx + p2 * t->Vw) + more;
    t->Ca = a * b * (t->Ca + t->Da);
    t->Cx = a * b * (t->Cx + t->Dx + t->Dw);
    t->Cw = a * (t->Cw + t->Dw + p2 * t->Vw);
    t->Dw *= b;
    t->Da = b * b * t->Da + JSD_Q_FADE * t->quick * t->lev;
    t->Dx = b * b * t->Dx + JSD_Q_FADE * t->quick * t->lev;
    t->Vw += JSD_Q_ROT;
    if (t->Vw > 2.0f * JSD_ROT_SD * JSD_ROT_SD) {              /* r is not the carrier's below then: a slip, but all was tuned with it */
        r = 2.0f * JSD_ROT_SD * JSD_ROT_SD / t->Vw;
        t->Vw *= r; t->Cw *= r; t->Dw *= r;
    }
    if (p0 * p2 > 0.0f) {                                      /* fading has turned the carrier: so do the variances */
        float x = r * t->ci - i * t->cr, m = x * x / (p0 * p2);
        if (m > 1e-4f) {
            if (m > 0.5f) m = 0.5f;
            r = m * (t->Px - t->Pa); t->Pa += r; t->Px -= r;
            r = m * (t->Dx - t->Da); t->Da += r; t->Dx -= r;
            r = m * (t->Cx - t->Ca); t->Ca += r; t->Cx -= r;
            t->Cw *= 1.0f - 2.0f * m; t->Dw *= 1.0f - 2.0f * m;
        }
    }
    if (t->Pa + t->Px > t->lev) {                              /* nothing is known any more but the sender's power */
        r = t->lev / (t->Pa + t->Px);
        t->Pa *= r; t->Px *= r; t->Ca *= r; t->Cx *= r; t->Cw *= r;
        r = sqrtf(r);
        t->cr *= r; t->ci *= r; t->Dw *= r;
    }
    p0 = 1e-6f * t->lev;                                       /* the changes of amplitude in between are not exact in these */
    if (!(t->Pa > p0)) { t->Pa = p0; t->Ca = 0.0f; }
    if (!(t->Px > p0)) { t->Px = p0; t->Cx = t->Cw = 0.0f; }
}

static void set_level(Car *t, float level)
{
    t->lev = level;
    t->amp = flog(level);
    t->back = expf(t->amp);
}

static float log_i0(float x)       /* of the modified Bessel function I0 */
{
    if (x < 1.5f) { float q = 0.25f * x * x; return q - 0.25f * q * q + 0.111f * q * q * q; }
    return x - 0.5f * flog(6.2831853f * x) + 0.125f / x;
}

/* r: how large the square of an error was over what was expected; part: of that, what was expected of the carrier's change */
static void learn_fading(Car *t, float r, float part)
{
    t->quick *= 1.0f + JSD_LEARN * part * ((r < 12.0f ? r : 12.0f) - 1.0f);
    if (t->quick > JSD_QUICK_MAX) t->quick = JSD_QUICK_MAX;
    if (t->quick < 0.25f) t->quick = 0.25f;
}

/* the key is down for the whole step: returns the gain of log likelihood and learns the carrier; most: the power it may have
 * if it is not what it was at all */
static float carrier_ll(Car *t, float zr, float zi, float z2, float noise, float most, float slip)
{
    float p2 = t->cr * t->cr + t->ci * t->ci, zz = zr * zr + zi * zi, h = 0.5f * (noise + JSD_MODEL * p2), Sa, Sx, ll, k, x, y;
    if (p2 > 1e-6f * noise) {
        float er = zr - t->cr, ei = zi - t->ci, ip = 1.0f / p2, cr = t->cr, ci = t->ci, q;
        float a = (er * cr + ei * ci) * ip, b = (ei * cr - er * ci) * ip;
        Sa = 1.0f / (t->Pa + h); Sx = 1.0f / (t->Px + h + slip * p2);
        q = 0.5f * p2 * (a * a * Sa + b * b * Sx);
        ll = 0.5f * flog(0.25f * noise * noise * Sa * Sx) - q + z2;
        if (q > JSD_RESET) {
            float s = noise + JSD_JUMP_VAR * p2, all = noise + most;
            float jump = flog(noise / s) - (zz + p2) / s + log_i0(2.0f * sqrtf(zz * p2) / s) + z2 - JSD_RESET;
            float lost = flog(noise / all) - zz / all + z2 - JSD_LOST;
            if (JSD_STEP > 0.0f && a > -1.0f) {                /* the amplitude alone: the phase stays, and so does the rest */
                float A = 1.0f + a, off = 0.5f * p2 * b * b, hx = t->Px * A * A + 0.5f * (noise + JSD_MODEL * zz);
                float step = flog(noise * 0.6266571f / JSD_STEP_WIDTH) - 0.5f * flog(zz * hx) - off / hx + z2 - JSD_STEP;
                if (step > ll && step > jump && step > lost && fabsf(flog(A)) < JSD_STEP_WIDTH) {
                    t->cr *= A; t->ci *= A;
                    t->Pa = 0.5f * (noise + JSD_MODEL * zz);
                    t->Px *= A * A; t->Cx *= A; t->Cw *= A * A; t->Dw *= A;
                    t->Ca = 0.0f;
                    t->dr = t->di = 0.0f;
                    return step;
                }
            }
            if (jump > ll || lost > ll) {
                t->Vw += 0.5f * JSD_ROT_SD * JSD_ROT_SD;
                learn_fading(t, 12.0f, 1.0f);
                t->Ca = t->Cx = t->Cw = t->Dw = t->dr = t->di = 0.0f;
                if (jump >= lost) {                            /* at the strength of the sample, as far as noise lets it tell */
                    float A = sqrtf(p2), z = sqrtf(zz) + 1e-15f;
                    x = (JSD_JUMP_VAR * p2) / s;
                    k = (A + x * (z - A)) / z;
                    t->Pa = 0.5f * x * noise;
                    t->Px = 0.5f * p2 * noise / (p2 + noise);
                } else {
                    k = most / all;
                    t->Pa = t->Px = 0.5f * k * noise;
                }
                t->cr = k * zr; t->ci = k * zi;
                t->hp = t->ahead;
                t->hw = 0.0f;
                return jump > lost ? jump : lost;
            }
        }
        learn_fading(t, q, 0.5f * (t->Pa * Sa + t->Px * Sx));
        k = t->Pa * Sa; x = t->Ca * Sa;
        t->Da -= x * t->Ca; t->Pa *= 1.0f - k; t->Ca *= 1.0f - k;
        k *= a; x *= a;
        t->cr += k * cr; t->ci += k * ci; t->dr += x * cr; t->di += x * ci;
        k = t->Px * Sx; x = t->Cx * Sx; y = t->Cw * Sx;
        t->hw += y * (t->ahead - t->hp);
        t->hp += k * (t->ahead - t->hp);
        t->Dx -= x * t->Cx; t->Dw -= x * t->Cw;
        t->Vw -= y * t->Cw * ip;
        t->Px *= 1.0f - k; t->Cx *= 1.0f - k; t->Cw *= 1.0f - k;
        if (t->Vw < 1e-7f) t->Vw = 1e-7f;
        k *= b; x *= b;
        t->cr -= k * ci; t->ci += k * cr; t->dr -= x * ci; t->di += x * cr;
        t->w += y * b;
        if (t->w > 1.2f) t->w = 1.2f; else if (t->w < -1.2f) t->w = -1.2f;
        return ll;
    }
    y = t->Pa + t->Px; x = 1.0f / (noise + y);                 /* the first sample of a sender */
    ll = flog(noise * x) - zz * x + z2;
    if (zz - noise > 0.5f * noise && zz - noise < y && t->lastMark < 0) {          /* it may be weaker than was thought */
        float s = zz - noise, own = flog(noise / zz) - 1.0f + z2 - JSD_WEAKER;
        if (own > ll) {
            ll = own;
            y = s;
            set_level(t, s);
            t->Pa = t->Px = 0.5f * s;
            t->Da = t->Dx = s * (JSD_FADE_SD * JSD_FADE_SD);
            t->Ca = t->Cx = t->Cw = t->Dw = 0.0f;
            x = 1.0f / (noise + y);
        }
    }
    k = y * x;
    t->cr = k * zr; t->ci = k * zi;
    t->Pa *= 1.0f - k; t->Px *= 1.0f - k;
    t->hp = t->ahead;
    t->hw = 0.0f;
    return ll;
}

/* a mark has begun this part of a step before the end of its first one: what is yet to come of the swing in the middle of the next.
 * No swing is quite like the last one */
static void swing_again(Car *t, float part)
{
    float v = JSD_CHIRP_VARY * t->swing;
    t->ahead = 0.755f - 0.325f * part;
    if (t->Vs < v * v) t->Vs = v * v;
}

static void turn_by(float *re, float *im, float angle)
{
    float cs = cosf(angle), sn = sinf(angle), r = *re * cs - *im * sn;
    *im = *re * sn + *im * cs;
    *re = r;
}

/* the carrier in a step that is an edge */
static void carrier_at_edge(const Car *t, int mark, float *cr, float *ci)
{
    float off = t->swing * (mark ? t->ahead : JSD_CHIRP_EDGE);
    if (fabsf(off) > 0.05f) turn_by(cr, ci, -off);
}

/* the same for a sender whose key moves the oscillator: at the start of a mark the phase is off by the part of the swing that is yet
 * to come, and that is learned from every sample. The carrier is tracked as if the swing were known; what an error of it does to
 * the carrier's phase and rotation is known as well (hp, hw), and is put right as the swing becomes better known */
static float chirp_ll(Car *t, float re, float im, float z2, float noise)
{
    float p2 = t->cr * t->cr + t->ci * t->ci, off = t->swing * t->ahead, slip = JSD_CHIRP_SLIP * off, ll = 0.0f, h = t->ahead - t->hp;
    slip *= slip;
    if (fabsf(off) > 0.02f) turn_by(&re, &im, off);
    if (p2 > 1e-6f * noise && t->Vs * h * h > 1e-5f) {
        float x = re * t->cr + im * t->ci, y = im * t->cr - re * t->ci, by = fabsf(y) < 0.2f * x ? y / x : atan2f(y, x);
        float own = (t->Px + 0.5f * (noise + JSD_MODEL * p2)) / p2 + slip, more = t->Vs * h * h, all = own + more, d;
        ll = 0.5f * by * by * more / (all * all);
        ll = -(ll < JSD_CHIRP ? ll : JSD_CHIRP) - 0.5f * flog(all / own);
        d = -t->Vs * h * by / all;
        if (t->swing + d > JSD_CHIRP_TOP) d = JSD_CHIRP_TOP - t->swing;
        else if (t->swing + d < -JSD_CHIRP_TOP) d = -JSD_CHIRP_TOP - t->swing;
        t->swing += d;
        t->Vs *= own / all;
        if (fabsf(d) > 0.005f) {
            turn_by(&re, &im, d * t->ahead);
            turn_by(&t->cr, &t->ci, d * t->hp);
            t->w += d * t->hw;
        }
    }
    ll += carrier_ll(t, re, im, z2, noise, t->lev, slip);
    t->ahead *= JSD_CHIRP_FALL;
    return ll;
}

/* a step later there is a little less of the echo */
static void echo_step(Car *t)
{
    float c, s, x;
    rot(t->w, &c, &s);
    x = JSD_ECHO_LEFT * (t->er * c - t->ei * s);
    t->ei = JSD_ECHO_LEFT * (t->er * s + t->ei * c);
    t->er = x;
    t->Ve = JSD_ECHO_LEFT * JSD_ECHO_LEFT * t->Ve + JSD_ECHO_VAR * (t->er * t->er + t->ei * t->ei);
}

/* the key is up in a room: the tone is heard for a while yet. The gain of log likelihood if it is so */
static float echo_ll(Car *t, float re, float im, float z2, float noise)
{
    float V, S, r, k, p2 = t->lr * t->lr + t->li * t->li;
    echo_step(t);
    if (t->miss > 0.0f) {                                      /* the first step after a mark */
        float c, s;
        rot(t->w, &c, &s);
        r = t->lr * c - t->li * s; t->li = t->lr * s + t->li * c; t->lr = r;
        t->er += t->gr * t->lr - t->gi * t->li;
        t->ei += t->gr * t->li + t->gi * t->lr;
        t->Ve += (t->Vg + JSD_ECHO_LEAST * JSD_ECHO_LEAST) * p2;
    }
    V = t->Ve + t->Ne;
    S = V + noise;
    re -= t->er; im -= t->ei;
    r = (re * re + im * im) / S;
    k = r < JSD_LOST ? V / S : 0.0f;
    t->er += k * re; t->ei += k * im;
    t->Ve = V * (1.0f - k);
    t->Ne *= JSD_ECHO_FALL;
    if (t->miss > 0.0f && r < JSD_LOST && p2 > 0.0f) {         /* which shows how strong it is, and at which phase */
        k = t->Vg * p2 / S;
        t->gr += k * (re * t->lr + im * t->li) / p2;
        t->gi += k * (im * t->lr - re * t->li) / p2;
        t->Vg *= 1.0f - k;
    }
    t->miss = 0.0f;
    return flog(noise / S) - (r < JSD_LOST ? r : JSD_LOST + flog(1.0f + r - JSD_LOST)) + z2;
}

/* a mark has ended in a room */
static void start_echo(Car *o)
{
    o->lr = o->cr; o->li = o->ci;
    o->Ne = JSD_ECHO_NEW * o->lev;
    o->miss = 1.0f;
}

/* the key is down for the whole step: carrier_ll, but in a room the last mark may be heard still, and there is no echo of this one
 * yet */
static float mark_ll(Car *t, float re, float im, float z2, float noise)
{
    float a, all;
    if (t->room != JSD_SPECIAL) return chirp_ll(t, re, im, z2, noise);
    echo_step(t);
    a = 1.0f / (1.0f - t->gr * t->miss);
    all = noise + t->Ve;
    t->miss *= JSD_ECHO_ATTACK;
    return carrier_ll(t, (re - t->er) * a, (im - t->ei) * a, 0.0f, all * a * a, t->lev, 0.0f) + flog(noise / all) + z2;
}

/* the key is up for the whole step: the gain of log likelihood if what is heard then is something else and weaker, such as
 * another station's mark or a click, that has begun or goes on */
static float quiet_ll(Car *t, float re, float im, float z2, float noise)
{
    float zz = re * re + im * im, all, ll;
    if (t->room == JSD_SPECIAL) return echo_ll(t, re, im, z2, noise);
    if (JSD_QRM <= 0.0f || t->phase == JSD_IDLE || zz > JSD_QRM_LEVEL * t->lev) { t->busy = 0.0f; return 0.0f; }
    if (t->busy > 0.0f) {
        all = noise + t->busy;
        ll = flog(noise / all) - zz / all + z2;
        if (ll < 0.0f) { t->busy = 0.0f; return 0.0f; }        /* it is over */
        t->busy += JSD_QRM_IIR * ((zz > noise ? zz - noise : 0.0f) - t->busy);
        return ll;
    }
    if (z2 < JSD_QRM + 2.0f) return 0.0f;
    ll = z2 - 1.0f - flog(1.0f + z2) - JSD_QRM;
    if (ll <= 0.0f) return 0.0f;
    t->busy = zz;
    return ll;
}

/* there is no signal: the gain of log likelihood if the noise is louder than it is known to be, as when a receiver's gain goes
 * up in a pause and its filter hides that from the noise bins; t->hum: how much better, or worse, that is than its being as
 * known, in which case it can become louder at any time. Either way there are clicks in it, as from static or the keying of a
 * station outside the filter: any power at a price */
static float hum_ll(Car *t, float zz, float z2, float noise, float cost)
{
    float all = t->busy > noise ? t->busy : noise, z = zz / all, click = JSD_CLICK + flog(1.0f + z), a, b;
    b = (t->hum > -cost ? t->hum : -cost) + flog(noise / all) - (z < click ? z : click) + z2;
    t->busy = all + JSD_HUM_IIR * ((z < JSD_CLICK ? zz : JSD_CLICK * all) - all);
    click = JSD_CLICK + flog(1.0f + z2);
    a = z2 > click ? z2 - click : 0.0f;
    t->hum = b < a ? b - a : 0.0f;
    return b > a ? b : a;
}

/* the part phi of an edge step during which the key was down, and its variance factor (1: nothing learned) */
static float edge_part(float zr, float zi, float cr, float ci, float p2, float noise, float P, float *quant)
{
    float v = noise * 0.5f + P * 0.17f + JSD_MODEL * p2, g, x;
    if (p2 <= 1e-20f) { *quant = 1.0f; return 0.5f; }
    g = (p2 / 12.0f) / (p2 / 12.0f + v);
    x = (zr * cr + zi * ci) / p2;
    x = 0.5f + g * (x - 0.5f);
    *quant = 1.0f - g;
    return x < 0.05f ? 0.05f : (x > 0.95f ? 0.95f : x);
}

/* log likelihood of an edge step, in which the key is down for a part of the step that may be anything from 0 to 1 */
static float edge_ll(float zr, float zi, float cr, float ci, float p2, float noise, float P)
{
    float S = noise + P * (1.0f / 3.0f) + JSD_MODEL * p2, r = p2 / S, er, ei, x, q, w, hi;
    if (p2 <= 0.0f) {                                          /* nothing is known but how strong it may be */
        x = zr * zr + zi * zi;
        w = x > noise ? x : noise;
        q = flog(noise / S) - x / S;
        hi = flog(noise / w) - x / w - JSD_WEAKER;
        return q > hi ? q : hi;
    }
    if (r < 0.5f) {                                            /* too weak to tell the part */
        er = zr - 0.5f * cr; ei = zi - 0.5f * ci;
        S += p2 * (1.0f / 12.0f);
        return flog(noise / S) - (er * er + ei * ei) / S;
    }
    x = (zr * cr + zi * ci) / p2;
    q = (zr * zr + zi * zi - x * x * p2) / S;                  /* off the carrier's phase */
    w = sqrtf(2.0f * r);
    if (x > 0.5f) x = 1.0f - x;                                /* it is symmetric; from here the near end is 0 */
    hi = x >= 0.0f ? expf(survival((x - 1.0f) * w)) - expf(survival(x * w))          /* P(-x w < normal < (1 - x) w) */
                   : expf(survival(-x * w)) * (1.0f - expf(survival((1.0f - x) * w) - survival(-x * w)));
    q = flog(noise / S) - q + 0.5f * flog(3.1415927f / r) + flog(hi + 1e-12f);
    if (JSD_ODD > 0.0f) {                                      /* no part of the carrier as it was, but no stronger */
        S = noise + P + 0.5f * p2;
        x = flog(noise / S) - (zr * zr + zi * zi) / S - JSD_ODD;
        if (x > q) return x;
    }
    return q;
}

/* the first mark of a transmission begins: nothing is known of its carrier but how strong it may be */
static void new_carrier(Car *o, float level)
{
    o->cr = o->ci = o->dr = o->di = o->Ca = o->Cx = o->Cw = o->Dw = 0.0f;
    set_level(o, level);
    o->Pa = o->Px = 0.5f * level;
    o->Da = o->Dx = level * (JSD_FADE_SD * JSD_FADE_SD);
    o->loose = 1.0f;
    o->lastMark = -1;
}

/* the next mark starts at a phase of its own; its power is known */
static void forget_phase(Car *o)
{
    o->cr = o->ci = o->dr = o->di = o->Ca = o->Cx = o->Cw = o->Dw = 0.0f;
    o->Pa = o->Px = 0.5f * o->lev;
    o->Da = o->Dx = o->lev * (JSD_FADE_SD * JSD_FADE_SD);
}

static void new_sender(Car *o, float w)
{
    o->anew = o->room = JSD_NOT_SETTLED;
    o->gr = JSD_ECHO; o->gi = 0.0f;
    o->Vg = JSD_ECHO_SD * JSD_ECHO_SD;
    o->er = o->ei = o->Ve = o->miss = o->lr = o->li = 0.0f;
    o->quick = 1.0f;
    o->fade = JSD_AMP_FADE;
    o->swing = o->ahead = o->hp = o->hw = 0.0f;
    o->Vs = JSD_CHIRP_SD * JSD_CHIRP_SD;
    o->w = w;
    o->Vw = JSD_ROT_SD * JSD_ROT_SD;
}

static void no_carrier(Car *o)
{
    o->phase = JSD_IDLE;
    o->cr = o->ci = o->dr = o->di = o->Pa = o->Px = o->Ca = o->Cx = o->Cw = o->Dw = o->Da = o->Dx = 0.0f;
}

/* how little the estimate of the carrier says of the power of the mark that begins */
static float looseness(const Car *o, float p2)
{
    return JSD_LOOSE < 0.0f ? 1.0f : (o->Pa + o->Px) / (o->Pa + o->Px + p2 + JSD_LOOSE * o->lev);
}

/* the mark of t has ended, after len steps */
static void learn_level(Car *o, const Car *t, float p2, float noise, float len, int32_t step)
{
    float g, lp, fd;
    (void)amp_ll(t, p2, noise, len, &g, &lp, &fd);
    o->amp += g * (lp - o->amp);
    o->lev = o->back = expf(o->amp);
    o->fade = fd;
    o->lastMark = step;
}

/* ---- keying that is not Morse: the same search over the same samples, with the same model of the carrier, but the lengths of
 * its marks and gaps know no dots and dashes. Either each kind has a mean length and a spread, both learned, or the key is that
 * of a data signal, which may change over at every bit */
static void key_seed(Key *t, int way)
{
    int k;
    t->way = way;
    for (k = 0; k < 2; k++) { t->mean[k] = JSD_KEY_MEAN; t->var[k] = JSD_KEY_VAR; t->n[k] = 0.0f; }
    t->each = 12.0f;
    t->bits = 1.0f;
}

/* prepares the length model of a mark (0) or a gap (1) */
static void key_model(Key *t, int gap, float quant)
{
    if (t->way == KEY_BROAD) {
        float m = t->mean[gap], e = expf(-m);
        float v = t->var[gap] * (1.0f + 1.0f / (t->n[gap] + JSD_KEY_MEAN_N)) + quant * e * e;
        t->mu = m;
        t->is = 1.0f / v;
        t->root = sqrtf(t->is);
        t->lc = -0.5f * flog(6.2831853f * v) - m;
    } else {                                                   /* mu: the least length, is: the rate after it, lc: the density there */
        float bit = t->each / (JSD_KEY_FLOOR + 1.442695f), w = 0.5f + 0.1f * bit;
        t->mu = JSD_KEY_FLOOR * bit;
        t->is = 0.693147f / bit;
        t->rise = 0.5f / (w * w);
        t->lc = flog(t->is / (1.0f + 1.2533f * w * t->is));
    }
}

static float key_ll(const Key *t, float len)
{
    float x = len - t->mu;
    if (t->way == KEY_BROAD) {
        const float loglen = flog(len), r = loglen - t->mu, q = r * r * t->is;
        return t->lc - 0.5f * q - r;
    }
    return t->lc - (x > 0.0f ? x * t->is : x * x * t->rise);
}

static float key_survival(const Key *t, float len)
{
    float x = len - t->mu;
    if (t->way == KEY_BROAD) return survival((flog(len) - t->mu) * t->root);
    return x > 0.0f ? -x * t->is : 0.0f;
}

static void key_learn(Key *t, int gap, float len)
{
    if (t->way == KEY_BROAD) {
        float n = t->n[gap], k = n + JSD_KEY_MEAN_N, r = flog(len) - t->mean[gap];
        t->var[gap] += (r * r * k / (k + 1.0f) - t->var[gap]) / (n + JSD_KEY_VAR_N + 1.0f);
        t->mean[gap] += r / (k + 1.0f);
        if (t->mean[gap] < JSD_KEY_LEAST) t->mean[gap] = JSD_KEY_LEAST;
        if (n < JSD_KEY_LEARN) t->n[gap] = n + 1.0f;
    } else {
        t->each += (len - t->each) / (t->bits + 1.0f);
        if (t->each < JSD_KEY_LEAST_LEN) t->each = JSD_KEY_LEAST_LEN;
        if (t->bits < JSD_KEY_LEARN) t->bits += 1.0f;
    }
}

static float log_add(float a, float b)
{
    float hi = a > b ? a : b, lo = a > b ? b : a;
    return lo < hi - 12.0f ? hi : hi + log1pf(expf(lo - hi));
}

static void key_propose(KeyWay *to, const KeyWay *w)
{
    float all = log_add(to->all, w->score);
    if (w->score > to->score) *to = *w;
    to->all = all;
}

/* one step of it: by how much its log likelihood ratio against "no signal" has changed. Unlike the search for the text, which
 * is after the best one, this sums over all hypotheses: where noise hides the edges, very many are about as good */
static float key_step(Jsd *d, float re, float im, float z2, float noise, float level)
{
    KeyWay to[KEY_WAYS][TO], w = { NEG, NEG, 0.0f, 1.0f, 0.0f, 0.0f, 0 };
    Key *out = d->s->key;
    float best = NEG, over = NEG, overAll = NEG, sum = 0.0f, floor_;
    int i, k, g, m = 0, last = 0;
    for (k = 0; k < KEY_WAYS; k++) for (g = 0; g < TO; g++) to[k][g] = w;
    for (i = 0; i < d->nKey; i++) {
        Key *t = &d->key[i], *o = &out[m];
        Car *c = &t->c;
        float cr, ci, p2, P, le;
        w.src = i;
        carrier_step(c);
        cr = c->cr; ci = c->ci; P = c->Pa + c->Px;
        if (c->phase == JSD_IDLE) { cr = ci = 0.0f; P = level; }
        else carrier_at_edge(c, c->phase == JSD_MARK, &cr, &ci);
        w.p2 = p2 = cr * cr + ci * ci;
        le = edge_ll(re, im, cr, ci, p2, noise, P) + z2;
        w.phi = edge_part(re, im, cr, ci, p2, noise, P, &w.quant);
        *o = *t;
        if (c->phase == JSD_IDLE) {
            w.score = t->score + JSD_START + le - 0.6931f * (c->start ? 2.0f : 1.0f);
            w.quant = 1.0f;
            for (k = 0; k < KEY_WAYS; k++) key_propose(&to[k][TO_NEW], &w);
            if (c->start) { w.score += 0.6931f; key_propose(&to[t->way][TO_AGAIN], &w); }
            o->score += hum_ll(&o->c, re * re + im * im, z2, noise, d->hum);
            o->rank = o->score;
        } else {
            float lp, fd, gn, len;
            int mark = c->phase == JSD_MARK;
            w.len = (float)(d->step - c->start) - 1.0f + c->phi + (mark ? w.phi : 1.0f - w.phi);
            if (w.len > 0.5f) {
                w.score = t->score + le + key_ll(t, w.len) + (mark ? c->loose * amp_ll(c, p2, noise, w.len, &gn, &lp, &fd) : 0.0f);
                if (mark) w.phi = 1.0f - w.phi;
                key_propose(&to[t->way][mark ? TO_GAP : TO_MARK], &w);
                if (mark) {
                    overAll = log_add(overAll, w.score - JSD_KEY_END);
                    if (w.score - JSD_KEY_END > over) { over = w.score - JSD_KEY_END; last = i; }
                }
            }
            len = (float)(d->step - c->start) + c->phi;
            o->score += mark ? mark_ll(&o->c, re, im, z2, noise) : quiet_ll(&o->c, re, im, z2, noise);
            o->rank = o->score + key_survival(o, len);
            if (!mark && len > JSD_KEY_OVER) {
                overAll = log_add(overAll, o->rank);
                if (o->rank > over) { over = o->rank; last = i; }
            }
            if (len > (mark ? 200.0f : JSD_KEY_LONG)) continue;
        }
        if (o->rank > best) best = o->rank;
        m++;
    }
    for (k = 0; k < KEY_WAYS; k++) for (g = 0; g < TO; g++) {
        const Key *t;
        Key *o = &out[m];
        w = to[k][g];
        if (w.all < best - JSD_KEY_BEAM) continue;
        t = &d->key[w.src];
        *o = *t;
        o->score = o->rank = w.all;
        o->c.phi = w.phi;
        o->c.start = d->step;
        o->c.busy = 0.0f;
        o->c.phase = g == TO_GAP ? JSD_GAP : JSD_MARK;
        if (g != TO_GAP) swing_again(&o->c, w.phi);
        if (g >= TO_NEW) {
            if (g == TO_NEW) { key_seed(o, k); new_sender(&o->c, d->rot0); }
            else if (t->c.phase == JSD_GAP) key_learn(o, 1, w.len);
            new_carrier(&o->c, level);
        } else {
            key_learn(o, g == TO_MARK, w.len);
            if (g == TO_GAP) {
                float least = JSD_KEY_WEAK * noise > JSD_KEY_WEAKER * level ? JSD_KEY_WEAK * noise : JSD_KEY_WEAKER * level;
                learn_level(&o->c, &t->c, w.p2, noise, w.len, d->step);
                if (o->c.lev < least) set_level(&o->c, least);
            }
            else o->c.loose = looseness(&o->c, w.p2);
        }
        key_model(o, g == TO_GAP, QUANT(w.quant));
        if (o->rank > best) best = o->rank;
        m++;
    }
    if (!m || over > best - 3.0f * JSD_KEY_BEAM) {
        if (over > NEG / 2) { out[m] = d->key[last]; no_carrier(&out[m].c); out[m].c.busy = 0.0f; out[m].c.hum = NEG; }
        else key_idle(&out[m]);
        out[m].score = out[m].rank = over > NEG / 2 ? overAll : 0.0f;
        if (out[m].rank > best) best = out[m].rank;
        m++;
    }
    for (floor_ = best - JSD_KEY_BEAM;; floor_ += 0.25f * (best - floor_)) {      /* the best of them, and one that waits */
        for (i = k = 0; i < m; i++) k += out[i].rank >= floor_;
        if (k < JSD_KEY_MAX) break;
    }
    for (i = d->nKey = 0, last = -1; i < m; i++) {
        if (out[i].rank < floor_ && (out[i].c.phase != JSD_IDLE || out[i].rank < best - 3.0f * JSD_KEY_BEAM)) continue;
        out[i].score -= best; out[i].rank -= best;
        sum += expf(out[i].rank);
        if (out[i].c.phase == JSD_IDLE) {
            if (last >= 0) {
                Key *q = &d->key[last];
                float all = log_add(out[i].rank, q->rank);
                if (out[i].rank > q->rank) *q = out[i];
                q->score = q->rank = all;
                continue;
            }
            last = d->nKey;
        }
        d->key[d->nKey++] = out[i];
    }
    sum = logf(sum);
    best += sum - d->keySum;
    d->keySum = sum;
    return best;
}

/* the same for a carrier that is there all the time: the key is down in every step */
static float still_step(Jsd *d, float re, float im, float z2, float noise, float level)
{
    Car *c = &d->still;
    if (c->phase == JSD_IDLE) { new_sender(c, d->rot0); new_carrier(c, level); c->phase = JSD_MARK; }
    carrier_step(c);
    return carrier_ll(c, re, im, z2, noise, c->lev, 0.0f);
}

/* ---- the search */
/* a table for half as many ways as it has places, with those in it that have been found so far */
static int ways_room(JsdShared *S, int bits)
{
    const int size = 1 << bits;
    int i;
    if (!MORE(S->find, S->findCap, size)) return 0;
    memset(S->find, 0, (size_t)size * sizeof *S->find);
    S->findBits = bits;
    for (i = 0; i < S->nWay; i++) {
        uint32_t h = (uint32_t)((S->way[i].key * 0x9E3779B97F4A7C15u) >> (64 - bits));
        while (S->find[h]) h = (h + 1) & (uint32_t)(size - 1);
        S->find[h] = (uint16_t)(i + 1);
    }
    return 1;
}

static void propose(JsdShared *S, uint64_t key, float score, int src, int cls)
{
    uint32_t h = (uint32_t)((key * 0x9E3779B97F4A7C15u) >> (64 - S->findBits));
    Way *w;
    int k;
    for (; (k = S->find[h]) != 0; h = (h + 1) & ((1u << S->findBits) - 1)) {
        w = &S->way[k - 1];
        if (w->key != key) continue;
        if (score > w->score) { w->score = score; w->src = (uint16_t)src; w->cls = (int8_t)cls; }
        return;
    }
    if (S->nWay == WAYS || !MORE(S->way, S->wayCap, S->nWay + 1)) return;
    if (2 * S->nWay >= 1 << S->findBits) {                     /* too full */
        if (!ways_room(S, S->findBits + 1)) return;
        for (h = (uint32_t)((key * 0x9E3779B97F4A7C15u) >> (64 - S->findBits)); S->find[h]; h = (h + 1) & ((1u << S->findBits) - 1)) {}
    }
    w = &S->way[S->nWay++];
    S->find[h] = (uint16_t)S->nWay;
    w->key = key; w->score = score; w->src = (uint16_t)src; w->cls = (int8_t)cls;
}

/* log probability of what the text becomes by a mark at a node, after a gap of class cls */
static float text_ll(const JsdShared *S, const Tok *t, int node, int cls)
{
    const Lm *L = &S->lm[t->lm];
    if (cls == 2) return L->mass[node] - L->mass[t->node];
    if (cls == 4 || cls == CLS_RUN) return (cls == 4 ? LP_END : LP_RUN) + L->end + S->lm[t->lmEnd].mass[node];
    return (cls == 3 ? LP_GO : LP_STRAY) + L->mass[node];
}

/* what this step is to a carrier that is sent or was just now: the edge that ends its segment, or one more step of that */
FAST void hear_key(Jsd *d, int i, int mark, float re, float im, float z2, float noise)
{
    Car *c = &d->car[i];
    Now *e = &d->s->now[i];
    float cr, ci, p2, P, len, quant, g, lp, fd;
    carrier_step(c);
    d->s->was[i] = *c;
    e->phase = c->phase; e->anew = c->anew; e->room = c->room;
    e->cut = 0;
    e->cars = e->tims = -1;
    cr = c->cr; ci = c->ci; P = c->Pa + c->Px;
    carrier_at_edge(c, mark, &cr, &ci);
    p2 = cr * cr + ci * ci;
    e->phi = edge_part(re, im, cr, ci, p2, noise, P, &quant);
    len = (float)(d->step - c->start) - 1.0f + c->phi;
    len = mark ? len + e->phi : len + 1.0f - e->phi;
    e->ends = len > (mark ? 0.6f : 0.5f);
    if (e->ends) {
        e->le = edge_ll(re, im, cr, ci, p2, noise, P) + z2;
        e->endLog = flog(len);
        e->quant = QUANT(quant);
        e->loud = p2 > JSD_ROOM_HEARD * noise;
        e->power = mark ? c->loose * amp_ll(c, p2, noise, len, &g, &lp, &fd) : 0.0f;
    }
    e->len = (float)(d->step - c->start) + c->phi;
    e->lenLog = flog(e->len);
    e->gain = mark ? mark_ll(c, re, im, z2, noise) : quiet_ll(c, re, im, z2, noise);
}

/* the same for all of them, one phase after the other: which one comes next cannot be guessed, and each takes its own way through this */
static void hear(Jsd *d, float re, float im, float z2, float noise, float level)
{
    JsdShared *S = d->s;
    uint16_t *list[JSD_FREE + 1];
    int n[JSD_FREE + 1] = { 0 }, i, p;
    for (p = 0; p <= JSD_FREE; p++) list[p] = S->list + p * d->nCar;
    for (i = 0; i < d->nCar; i++) { p = d->car[i].phase; list[p][n[p]++] = (uint16_t)i; }
    for (i = 0; i < n[JSD_MARK]; i++) hear_key(d, list[JSD_MARK][i], 1, re, im, z2, noise);
    for (i = 0; i < n[JSD_GAP]; i++) hear_key(d, list[JSD_GAP][i], 0, re, im, z2, noise);
    if (n[JSD_IDLE]) {
        float quant;
        const float le = edge_ll(re, im, 0.0f, 0.0f, 0.0f, noise, level) + z2;
        const float phi = edge_part(re, im, 0.0f, 0.0f, 0.0f, noise, level, &quant);
        for (i = 0; i < n[JSD_IDLE]; i++) {
            Car *c = &d->car[list[JSD_IDLE][i]];
            Now *e = &S->now[list[JSD_IDLE][i]];
            S->was[list[JSD_IDLE][i]] = *c;
            e->phase = c->phase; e->anew = c->anew; e->room = c->room;
            e->cut = 0;
            e->cars = e->tims = -1;
            e->le = le;
            e->phi = phi;
            e->gain = hum_ll(c, re * re + im * im, z2, noise, d->hum);
        }
    }
}

/* the mark of hypothesis i ends in this step, with that score: an element's gap follows, or the letter ends as well. What is not
 * settled about the sender's ways is, one way and the other; least: what has no better score will not live */
static void end_mark(Jsd *d, int i, float s, int brief, float least)
{
    JsdShared *S = d->s;
    const Tok *t = &d->tok[i];
    const Now *e = &S->now[t->car];
    Lm *L = &S->lm[t->lm];
    const Node *nd = &T[t->node];
    const int b = d->tim[t->tim].lub;
    int way;
    for (way = 0; way < 4; way++) {
        const int a = way & 1 ? JSD_STARTS_ANEW : e->anew == JSD_NOT_SETTLED ? JSD_RUNS_ON : e->anew;
        const int r = way & 2 ? JSD_SPECIAL : e->room == JSD_NOT_SETTLED ? JSD_USUAL : e->room;
        const float sw = s - (way & 1 ? JSD_ANEW : 0.0f) - (way & 2 ? JSD_ROOM : 0.0f);
        if ((way & 1 && e->anew != JSD_NOT_SETTLED) || (way & 2 && (e->room == JSD_SPECIAL || !e->loud)) || sw <= least) continue;
        if (nd->child[0] >= 0 || nd->child[1] >= 0)
            propose(S, KEY_WAY(a, t->wide, brief, r) | key_of(KIND_EGAP, t->node, b, 0, L->state), sw, i, 0);
#ifdef JSD_LAB
        if (nd->chr >= 0 && forced(depth_of(d, t->hist), nd->chr))
#else
        if (nd->chr >= 0)
#endif
        {
            const uint64_t key = key_of(KIND_CGAP, 0, b, 0, lm_after(L, nd->chr));
            const float sc = sw + L->code[nd->chr] - L->mass[t->node];
            if (sc <= least) continue;
            propose(S, KEY_WAY(a, t->wide == JSD_NOT_SETTLED ? JSD_USUAL : t->wide, brief, r) | key, sc, i, 0);
            if (t->wide == JSD_NOT_SETTLED) propose(S, KEY_WAY(a, JSD_SPECIAL, brief, r) | key, sc - JSD_WIDE, i, 0);
        }
    }
}

/* every hypothesis: its segment goes on (S->on), or this step is the edge that ends it (S->way). Returns the best rank */
static float extend(Jsd *d, float beam, int *going)
{
    JsdShared *S = d->s;
    float best = NEG, anew = NEG;
    int i, k, n = 0;
    for (i = 0; i < d->n; i++) {
        const Tok *t = &d->tok[i];
        const Now *e = &S->now[t->car];
        Tim *u = &d->tim[t->tim];
        const Lm *L = &S->lm[t->lm];
        const float least = best - beam;                       /* what is to live must score more, as far as is known yet ... */
        const float hopeless = least - 0.01f;                  /* ... and before what is still to come, which costs, but for rounding */
        On *o = &S->on[n];
        float x;
        o->src = i;
        if (e->phase == JSD_MARK) {
            const int dash = T[t->node].elem;
            const Len *m = &u->m[dash];
            if (e->ends) {
                const float s = t->score + e->le + e->power, usual = s + len_ll(e->endLog, m);
                const int unsettled = dash && t->brief == JSD_NOT_SETTLED;
                if (usual > hopeless) end_mark(d, i, usual, unsettled ? JSD_USUAL : t->brief, least);
                if (unsettled) {
                    const Len q = between(brief_dash(u), e->quant);
                    const float brief = s + len_ll(e->endLog, &q) - JSD_BRIEF;
                    if (brief > hopeless) end_mark(d, i, brief, JSD_SPECIAL, least);
                }
            }
            /* key down for the whole step */
            o->score = t->score + e->gain;
            o->rank = o->score + survival((e->lenLog - m->mu) * m->root);
            if (e->len < 200.0f && o->rank > least) {
                if (o->rank > best) best = o->rank;
                n++;
            }
            continue;
        }
        /* key up: the mark that follows may start now */
        if (e->phase == JSD_IDLE) {
            float s = t->score + JSD_START + e->le;
            const int far = s <= least;                               /* no chance: the usual case while something is sent */
            if (!far && u->x[JSD_LU] > NEG / 2) {                     /* the sender heard before */
                for (k = 0; k < 2; k++)
                    propose(S, KEY_WAY(e->anew, t->wide, t->brief, e->room) | key_of(KIND_MARK, T[0].child[k], u->lub, 1, L->state),
                            s - 0.7f + L->mass[T[0].child[k]], i, 5);
                s -= 0.7f;
            }
            for (k = 0; k < 2 * JSD_SEEDS && !far && s > anew; k++)    /* of those without a text all begin the same, the best wins */
                propose(S, KEY_WAY(JSD_NOT_SETTLED, JSD_NOT_SETTLED, JSD_NOT_SETTLED, JSD_NOT_SETTLED)
                           | key_of(KIND_MARK, T[0].child[k & 1], FIXED[k >> 1].lub, 1, L->state),
                        s + seedLp[k >> 1] + L->mass[T[0].child[k & 1]], i, 8 + (k >> 1));
            if (!far && s > anew) anew = s;
            o->score = o->rank = t->score + e->gain;
            if (o->rank > best) best = o->rank;
            n++;
            continue;
        }
        if (e->ends) {
            const uint64_t key = KEY_WAY(e->anew, t->wide, t->brief, e->room);
            const float *Ml = L->mass;
            float s = t->score + e->le;
            if (t->node) {
                s = s + len_ll(e->endLog, &u->m[0]) - Ml[t->node];
                for (k = 0; k < 2; k++) {
                    const int to = T[t->node].child[k];
                    if (to < 0 || s + Ml[to] <= least) continue;
                    propose(S, key | key_of(KIND_MARK, to, u->lub, 0, L->state), s + Ml[to], i, 2);
                }
            } else {
                const Lm *W = &S->lm[t->lmEnd];
                const float sl = s + len_ll(e->endLog, &u->m[1]), sw = s + len_ll(e->endLog, &u->m[2]);
                const float go = sl + LP_GO, stray = sw + LP_STRAY, run = sl + L->end + LP_RUN, end = sw + L->end + LP_END;
                for (k = 0; k < 2; k++) {
                    const int to = T[0].child[k];
                    const float in = (go > stray ? go : stray) + Ml[to], next = (end > run ? end : run) + W->mass[to];
                    if (in > least) propose(S, key | key_of(KIND_MARK, to, u->lub, 0, L->state), in, i, go > stray ? 3 : CLS_STRAY);
                    if (next > least) propose(S, key | key_of(KIND_MARK, to, u->lub, 0, W->state), next, i, end > run ? 4 : CLS_RUN);
                }
            }
        }
        /* key up for the whole step */
        o->score = t->score + e->gain;
        if (t->node) x = survival((e->lenLog - u->m[0].mu) * u->m[0].root);
        else {
            float y = survival((e->lenLog - u->m[2].mu) * u->m[2].root);
            x = survival((e->lenLog - u->m[1].mu) * u->m[1].root);
            x = x < 0.0f || y < 0.0f ? lasts(L->word, x, y) : L->early;
            y = e->len * u->unit;
            if (t->wide == JSD_SPECIAL) y *= u->wide;
            if (y > JSD_IDLE_UNITS && e->len > 40.0f) {        /* the transmission is over */
                propose(S, key_of(KIND_IDLE, 0, 0, 0, 0), o->score + x, i, 6);
                continue;
            }
            if (y > JSD_BREAK_UNITS) {
                float early = y < JSD_BREAK_LATE ? (JSD_BREAK_LATE - y) * JSD_BREAK_EARLY : 0.0f;
                propose(S, key_of(KIND_IDLE, 0, 0, 0, 0), o->score + x - JSD_BREAK - early, i, 6);
            }
        }
        o->rank = o->score + x;
        if (o->rank > least) {
            if (o->rank > best) best = o->rank;
            n++;
        }
    }
    *going = n;
    return best;
}

/* the edge as the segments see it that begin with it */
static Now *cut(Jsd *d, int car, float re, float im, float noise)
{
    Now *e = &d->s->now[car];
    const Car *c = &d->s->was[car];
    float quant;
    if (e->cut) return e;
    e->cut = 1;
    e->cutPhi = c->phase == JSD_MARK ? 1.0f - e->phi : e->phi;
    (void)edge_part(re, im, c->cr, c->ci, c->cr * c->cr + c->ci * c->ci, noise, c->Pa + c->Px, &quant);
    e->quant = QUANT(quant);
    e->cutLen = (float)(d->step - c->start) - 1.0f + c->phi + 1.0f - e->cutPhi;
    e->cutLog = flog(e->cutLen);
    return e;
}

/* how the carrier or the timing of a segment that begins now comes from what was. A carrier: MADE_MARK, it goes on; in the first mark of
 * a transmission MADE_AGAIN, the last sender's, or MADE_NEW, a new one's; MADE_IDLE, nobody is heard any more; after a mark MADE_GAP
 * + how its phase will go on + 2 * whether there is an echo. A timing: 2 to 4, it has learned a gap of that class; MADE_AGAIN; or it has
 * learned a mark, MADE_GAP + its kind + 2 * whether dashes turn out to be short + 4 * whether the letters are set apart */
enum { MADE_MARK = 0, MADE_AGAIN = 5, MADE_IDLE = 6, MADE_NEW = 7, MADE_GAP = 8 };

static int make_car(Jsd *d, int car, int how, float level, float noise)       /* its number, -1: there is no memory; so make_tim */
{
    JsdShared *S = d->s;
    Now *e = &S->now[car];
    const Car *c = &S->was[car];
    int k = how == MADE_NEW ? S->sender : e->cars;
    Car *o;
    for (; k >= 0; k = S->carOf[k].next) if (S->carOf[k].how == how) return k;
    if (!MORE(S->carOf, S->carOfCap, d->nCar + 1) || (k = new_car(d)) < 0) return -1;      /* in this order: a new place is written to */
    S->carOf[k].how = (uint8_t)how;
    if (how == MADE_NEW) { S->carOf[k].next = -1; S->sender = k; }
    else { S->carOf[k].next = e->cars; e->cars = (int16_t)k; }
    o = &d->car[k];
    *o = *c;
    o->start = d->step;
    o->busy = 0.0f;
    if (how == MADE_IDLE) {
        o->phi = 0.0f;
        no_carrier(o);
        o->hum = NEG;
    } else if (how < MADE_GAP) {
        o->phi = e->phi;
        o->phase = JSD_MARK;
        if (o->room == JSD_SPECIAL) { echo_step(o); o->miss = JSD_ECHO_RISE; }
        swing_again(o, o->phi);
        if (how == MADE_NEW) new_sender(o, d->rot0);
        if (how == MADE_MARK) o->loose = looseness(o, c->cr * c->cr + c->ci * c->ci);
        else new_carrier(o, level);
    } else {
        o->phi = e->cutPhi;
        o->phase = JSD_GAP;
        learn_level(o, c, c->cr * c->cr + c->ci * c->ci, noise, e->cutLen, d->step);
        o->room = (how - MADE_GAP) >> 1;
        if (o->room == JSD_SPECIAL) start_echo(o);
        o->anew = (how - MADE_GAP) & 1;
        if (o->anew == JSD_STARTS_ANEW) forget_phase(o);
    }
    return k;
}

static int make_tim(Jsd *d, const Tok *t, int how)
{
    JsdShared *S = d->s;
    Now *e = &S->now[t->car];
    Made *q;
    Tim *u;
    int k;
    for (k = e->tims; k >= 0; k = S->timOf[k].next)
        if (S->timOf[k].how == how && S->timOf[k].of == t->tim) return k;
    if (!MORE(S->timOf, S->timOfCap, d->nTim + 1) || (k = new_tim(d)) < 0) return -1;
    q = &S->timOf[k];
    q->next = e->tims; q->how = (uint8_t)how; q->of = t->tim;
    e->tims = (int16_t)k;
    u = &d->tim[k];
    *u = d->tim[t->tim];
    u->has = 0;
    if (how == MADE_AGAIN) u->C[CI(JSD_LU, JSD_LU)] += 0.004f;
    else if (how < MADE_GAP) {
        q->ll = len_ll(e->cutLog, &u->m[how - 2]);
        learn(u, how, e->cutLog, e->quant);
    } else {
        Len m = u->m[how & 1];
        if (how & 2) { short_dashes(u); m = model(u, 1, e->quant); }
        q->ll = len_ll(e->cutLog, &m);
        learn(u, how & 1, e->cutLog, e->quant);
        if (how & 4) set_apart(u);
    }
    u->lub = (uint8_t)lub_of(u->x[JSD_LU]);
    return k;
}

/* the hypothesis whose new segment is w; 0: there is no room for it */
static int begin(Jsd *d, const Way *w, Tok *o, float re, float im, float noise, float level)
{
    JsdShared *S = d->s;
    const Tok *t = &d->tok[w->src];
    const int kind = KEY_KIND(w->key), node = KEY_NODE(w->key);
    const Now *e;
    int car, tim, how;
    *o = *t;
    o->score = o->rank = w->score;
    if (kind == KIND_IDLE) {                                   /* the text so far ends here */
        if ((car = make_car(d, t->car, MADE_IDLE, level, noise)) < 0) return 0;
        o->car = (uint16_t)car;
        o->lm = o->lmEnd = 0;
        o->node = 0;
        return 1;
    }
    if (w->cls >= 5) {                                         /* the first mark of a transmission */
        const int seed = w->cls - 8;
        car = make_car(d, t->car, seed >= 0 ? MADE_NEW : MADE_AGAIN, level, noise);
        tim = seed >= 0 ? seed : make_tim(d, t, MADE_AGAIN);
        if (car < 0 || tim < 0) return 0;
        if (seed >= 0) o->wide = o->brief = JSD_NOT_SETTLED;
        else for_mark(&d->tim[tim], T[node].elem, QUANT(1.0f));
        o->node = (uint8_t)node;
        o->fit += text_ll(S, t, node, 3) - JSD_FIT_START + (seed >= 0 ? seedLp[seed] : 0.0f);
        if (o->hist >= 0) o->hist = pool_new(d, o->hist, JSD_NEW);
        o->car = (uint16_t)car;
        o->tim = (uint16_t)tim;
        return 1;
    }
    e = cut(d, t->car, re, im, noise);
    if (kind == KIND_MARK) {
        const int gap = abs(w->cls);
        car = make_car(d, t->car, MADE_MARK, level, noise);
        tim = make_tim(d, t, gap);
        if (car < 0 || tim < 0) return 0;
        for_mark(&d->tim[tim], T[node].elem, e->quant);
        o->fit = t->fit * (1.0f - e->cutLen / (e->cutLen + JSD_FIT_STEPS)) + S->timOf[tim].ll + e->cutLog + 1.527f
               + text_ll(S, t, node, w->cls);
        if (gap == 4) o->hist = pool_new(d, o->hist, JSD_SPACE);
        if (w->cls == 4 || w->cls == CLS_RUN) o->lm = t->lmEnd;
        o->node = (uint8_t)node;
        o->car = (uint16_t)car;
        o->tim = (uint16_t)tim;
        return 1;
    }
    o->brief = (uint8_t)KEY_BRIEF(w->key);
    o->wide = (uint8_t)KEY_WIDE(w->key);
    how = T[t->node].elem;
    if (o->brief == JSD_SPECIAL && t->brief != JSD_SPECIAL) how += 2;
    if (o->wide == JSD_SPECIAL && t->wide != JSD_SPECIAL) how += 4;
    tim = make_tim(d, t, MADE_GAP + how);
    car = make_car(d, t->car, MADE_GAP + KEY_ANEW(w->key) + 2 * KEY_ROOM(w->key), level, noise);
    if (car < 0 || tim < 0) return 0;
    for_gap(&d->tim[tim], kind == KIND_CGAP, e->quant);
    o->fit = t->fit * (1.0f - e->cutLen / (e->cutLen + JSD_FIT_STEPS)) + S->timOf[tim].ll + e->cutLog + 1.527f;
    if (kind == KIND_CGAP) {
        const int chr = T[t->node].chr, a = lm_of(S, lm_after(&S->lm[t->lm], chr)), b = a < 0 ? -1 : lm_of(S, lm_ended(&S->lm[a]));
        if (b < 0) return 0;                                   /* no room for the text's state */
        o->fit += S->lm[t->lm].code[chr] - S->lm[t->lm].mass[t->node];
        o->hist = pool_new(d, t->hist, chr);
        o->lm = (int16_t)a; o->lmEnd = (int16_t)b;
        o->node = 0;
    }
    o->car = (uint16_t)car;
    o->tim = (uint16_t)tim;
    return 1;
}

/* the rank from which on the hypotheses are kept: those within the beam, but no more than most, and beyond it no more than few with
 * these, by a histogram of their ranks (rough: in groups, to get on faster). Those farther than wide below the best have been dropped
 * before: left are the n that go on, and of those that begin the ones above low. m: how many that is */
static float keep_most(const JsdShared *S, int n, int m, float low, float best, float wide, int most, int few)
{
    enum { BINS = 512, GROUP = 16 };
    const float width = JSD_FAR / BINS;
    uint16_t hist[BINS] = { 0 }, rough[BINS / GROUP] = { 0 };
    int i, b;
    if (few > most) few = most;
    if (m <= few) return best - wide;
    for (i = 0; i < n; i++) {
        b = (int)((best - S->on[i].rank) / width);
        if (b < BINS) hist[b < 0 ? 0 : b]++;
    }
    for (i = 0; i < S->nWay; i++) {
        if (!(S->way[i].score > low)) continue;
        b = (int)((best - S->way[i].score) / width);
        if (b < BINS) hist[b < 0 ? 0 : b]++;
    }
    for (i = 0; i < BINS / GROUP; i++) for (b = 0; b < GROUP; b++) rough[i] = (uint16_t)(rough[i] + hist[i * GROUP + b]);
    for (b = n = 0; b < BINS && (float)b * width < wide; ) {
        const int last = b + GROUP - 1, group = b % GROUP == 0 && (float)last * width < wide;
        if (group && n + rough[b / GROUP] <= ((float)last * width < JSD_BEAM ? most : few)) { n += rough[b / GROUP]; b += GROUP; }
        else if (n + hist[b] <= ((float)b * width < JSD_BEAM ? most : few)) n += hist[b++];
        else break;
    }
    return best - b * width;
}

/* n hypotheses live: those on names, or the first ones of from without it. Their scores are less by how much the best one's rank has
 * changed; sum: what all of them are worth over the best. They may be in d->tok, as none is put behind its place there */
static float place(Jsd *d, const Tok *from, const On *on, int n, float best, float sum)
{
    uint8_t *carHas = d->s->carHas, *timHas = d->s->timHas;
    Tok *o = &d->tok[d->n];
    float top = d->n ? d->tok[d->best].rank : NEG;
    int i, near = 0;
    for (i = 0; i < n; i++, o++) {
        const Tok *t = on ? &from[on[i].src] : &from[i];
        const float score = (on ? on[i].score : t->score) - best, rank = (on ? on[i].rank : t->rank) - best;
        carHas[t->car] = timHas[t->tim] = 1;
        *o = *t;
        o->score = score;
        o->rank = rank;
        if (rank > top) { top = rank; d->best = d->n + i; }
        near += rank > -JSD_BEAM;
        if (rank > -8.0f) sum += expf(rank);
    }
    d->n += n;
    d->near += near;
    return sum;
}

/* gives back what a busy time has left, such as the first moments of a channel: what only a step needs, which it gets anew, and
 * the places nobody has */
static void trim(Jsd *d)
{
    JsdShared *S = d->s;
    FIT(d->tok, d->tokCap, d->n);
    FIT(d->car, d->carCap, d->nCar);
    FIT(d->tim, d->timCap, d->nTim);
    scratch_free(S);
    lm_fit(S);
}

void jsd_step(Jsd *d, float re, float im, float noise, float level)
{
    JsdShared *S = d->s;
    const float beam = d->near < d->few ? JSD_FAR : JSD_BEAM;  /* what is farther below the best is dropped at once */
    const float z2 = (re * re + im * im) / noise;
    float best, low, floor_, sum = 0.0f;
    int i, k, m, nOn = 0, nFresh = 0, bits = 8;

    if (S->nLmFree < S->lmCap / 4) lm_gc(S);
    while (1 << bits < 4 * d->n) bits++;
    S->nWay = 0;
    if (!MORE(S->on, S->onCap, d->n) || !MORE(S->now, S->nowCap, d->nCar) || !MORE(S->was, S->wasCap, d->nCar)
        || !MORE(S->list, S->listCap, (JSD_FREE + 1) * d->nCar) || !ways_room(S, bits)) {
        d->step++;                                             /* no memory */
        return;
    }
    hear(d, re, im, z2, noise, level);
    best = extend(d, beam, &nOn);

    /* the segments that start at this step */
    for (k = 0; k < S->nWay; k++) if (S->way[k].score > best) best = S->way[k].score;
    low = best - beam;
    for (k = 0, m = nOn; k < S->nWay; k++) m += S->way[k].score > low;
    if (!m) {                                                  /* a key that stays down is no code: wait for the next transmission */
        const int32_t hist = d->tok[d->best].hist;
        token_idle(&d->tok[0]);
        d->tok[0].hist = hist;
        car_idle(&d->car[0]);
        d->n = d->nCar = 1;
        d->nTim = TIM_OWN;
        d->carFree = d->timFree = -1;
        d->best = 0;
        d->near = 1;
        best = 0.0f;
        sum = 1.0f;
        goto kept;
    }
    /* keep the best */
    floor_ = keep_most(S, nOn, m, low, best, beam, d->most, d->few);
    for (i = k = 0; i < nOn; i++) { const On o = S->on[i]; S->on[k] = o; k += o.rank >= floor_; }
    nOn = k;
    for (i = k = 0; i < S->nWay; i++) { const Way w = S->way[i]; S->way[k] = w; k += (w.score > low) & (w.score >= floor_); }
    S->sender = -1;
    pool_room(d, k);
    if (MORE(S->fresh, S->freshCap, k))
        for (i = 0; i < k; i++)                                /* one that needs a place in the history when there is none is dropped */
            if (d->freeCount > 0 && begin(d, &S->way[i], &S->fresh[nFresh], re, im, noise, level)) nFresh++;
    if (!MORE(S->carHas, S->carHasCap, d->nCar) || !MORE(S->timHas, S->timHasCap, d->nTim) || !MORE(d->tok, d->tokCap, nOn + nFresh + 1)
        || !MORE(S->list, S->listCap, d->nCar > d->nTim ? d->nCar : d->nTim)) {
        d->step++;                                             /* 1: the way to begin anew, below */
        return;
    }
    memset(S->carHas, 0, (size_t)d->nCar);
    memset(S->timHas, 0, (size_t)d->nTim);
    d->n = d->best = d->near = 0;
    sum = place(d, d->tok, S->on, nOn, best, sum);
    sum = place(d, S->fresh, NULL, nFresh, best, sum);
    if (!sweep(d) && (k = new_car(d)) >= 0) {                  /* the search must not be left without a way to begin anew */
        Tok *t = &d->tok[d->n++];
        Car *c = &d->car[k];
        *t = d->tok[d->best];
        *c = d->car[t->car];
        no_carrier(c);
        c->busy = 0.0f;
        c->hum = NEG;
        c->start = d->step;
        t->car = (uint16_t)k;
        t->lm = t->lmEnd = 0;
        t->node = 0;
        t->score = t->rank = -JSD_NET;
    }
kept:
    d->base += best;
    {
        float other = key_step(d, re, im, z2, noise, level), still = still_step(d, re, im, z2, noise, level);
        const int a = d->car[d->tok[d->best].car].phase, b = d->key[0].c.phase;
        if (a != JSD_IDLE || b != JSD_IDLE) d->gaps -= d->gaps / JSD_FIT_STEPS;
        sum = logf(sum);
        if (a != JSD_MARK && b != JSD_MARK) d->gaps += best + sum - d->sum - other;
        if (a != JSD_IDLE) d->held += best + sum - d->sum - still - d->held / JSD_FIT_STEPS;
        d->sum = sum;
    }
    d->step++;
    if (d->step % JSD_TRIM == 0) trim(d);
}

static const Car *car_of(const Jsd *d) { return &d->car[d->tok[d->best].car]; }        /* those of the best hypothesis */
static const Tim *tim_of(const Jsd *d) { return &d->tim[d->tok[d->best].tim]; }

void jsd_finish(Jsd *d)
{
    int i, best = -1, chr = -1;
    float top = NEG;
    for (i = 0; i < d->n; i++) {
        const Tok *t = &d->tok[i];
        const Car *c = &d->car[t->car];
        const int code = T[t->node].chr, mark = c->phase == JSD_MARK;
        float s = t->rank, len = (float)(d->step - c->start) - 1.0f + c->phi;
        if (t->node) s -= JSD_CUT;
        if (s > top) { top = s; best = i; chr = -1; }          /* a code cut short, or none begun */
        if (code < 0 || (mark && len < 0.6f)) continue;
        s += JSD_CUT;
#ifdef JSD_LAB
        if (!forced(depth_of(d, t->hist), code)) continue;
#endif
        s += d->s->lm[t->lm].code[code] - d->s->lm[t->lm].mass[t->node];
        if (mark) {                                            /* the mark may have ended just when the input did */
            const Len *m = &d->tim[t->tim].m[T[t->node].elem];
            float ll = flog(len);
            s += len_ll(ll, m) - survival((ll - m->mu) * m->root);
        }
        if (s > top) { top = s; best = i; chr = code; }
    }
    if (best < 0) return;
    d->best = best;
    if (chr < 0) return;
    pool_room(d, 1);
    if (d->freeCount) d->tok[best].hist = pool_new(d, d->tok[best].hist, chr);
}

#ifdef JSD_LAB
double jsd_edge_test(float p2, float P, const float *zr, const float *zi, int n)
{
    double a = 0;
    int i;
    for (i = 0; i < n; i++) a += exp(edge_ll(zr[i], zi[i], sqrtf(p2), 0.0f, p2, 1.0f, P) + zr[i] * zr[i] + zi[i] * zi[i]);
    return a / n;
}

#endif

int jsd_read(Jsd *d, JsdChar *out, int cap, int margins)
{
    const Tok *b = &d->tok[d->best];
    const int phase = car_of(d)->phase;
    int32_t h, node[JSD_KEEP];
    float tol = jsd_dot(d);
    int n = 0, i, k, after = phase == JSD_IDLE ? JSD_OVER : phase == JSD_GAP && !b->node ? JSD_OPEN : JSD_LETTER;
    if (cap > JSD_KEEP) cap = JSD_KEEP;
    for (h = b->hist; h >= 0 && n < cap; h = d->pool[h].parent) {
        const JsdNode *q = &d->pool[h];
        if (q->chr < 0) { after = q->chr == JSD_SPACE ? JSD_WORD : JSD_OVER; continue; }
        out[n].step = q->step;
        out[n].chr = q->chr;
        out[n].after = (uint8_t)after;
        out[n].margin = VAIL_CONF_MAX;
        node[n++] = h;
        after = JSD_LETTER;
    }
    if (tol == 0.0f) tol = 4.0f;
    for (k = 0; margins && k < d->n; k++) {                    /* newest first: what of it each of the others has too */
        const Tok *t = &d->tok[k];
        float gap = b->rank - t->rank;
        if (k == d->best) continue;
        for (i = 0, h = t->hist; i < n && h != node[i];) {
            const JsdNode *q = h >= 0 ? &d->pool[h] : NULL;
            float late = q ? (float)(q->step - out[i].step) : 0.0f;
            if (q && q->chr < 0) h = q->parent;
            else if (q && q->chr == out[i].chr && fabsf(late) <= tol) { i++; h = q->parent; }
            else if (q && late > 0.0f) h = q->parent;
            else { if (gap < out[i].margin) out[i].margin = gap; i++; }
        }
    }
    for (i = 0; i < n / 2; i++) { JsdChar c = out[i]; out[i] = out[n - 1 - i]; out[n - 1 - i] = c; }
    return n;
}

int32_t jsd_now(const Jsd *d) { return d->step; }
double jsd_evidence(const Jsd *d) { return d->base + d->tok[d->best].rank; }
float jsd_fit(const Jsd *d) { return d->tok[d->best].fit; }

static float part(float x) { return x < 0.0f ? 0.0f : x > 1.0f ? 1.0f : x; }

/* the timing score is too high now and then, where Morse's hypotheses put the edges where Morse wants them. Other keying, whose
 * hypotheses are free to put them anywhere, then explains the gaps better. While the key is down the two differ in what they
 * have learned of the carrier, which for a loud signal comes to far more than its timing and tells nothing of it. How likely
 * the speed is, both forget after the first seconds. A weak station's letters are never sure, so what is certain about it has to
 * be enough; and what is hardly better than a steady carrier is one */
float jsd_sure(const Jsd *d)
{
    const float usual = logf((float)(1200.0 / STEP_MS / JSD_WPM0)), lu = tim_of(d)->x[JSD_LU];
    float x = lu > NEG / 2 ? (lu - usual) / (float)JSD_WPM_SD : 0.0f;
    float y = jsd_fit(d) - JSD_SURE_SPEED * x * x, gaps = JSD_SURE_GAPS * d->gaps, all;
    if (gaps < -JSD_SURE_GAPS_MOST) gaps = -JSD_SURE_GAPS_MOST;
    if (gaps > JSD_SURE_GAPS_MOST) gaps = JSD_SURE_GAPS_MOST;
    all = part((y - JSD_SURE_ALL_FIT) / JSD_SURE_ALL_OVER) * part(1.0f + d->gaps / JSD_SURE_ALL_GAPS)
          * part(d->held / JSD_SURE_ALL_HELD - 1.0f);
    return (y < JSD_SURE_FIT ? y : JSD_SURE_FIT) + gaps + JSD_SURE_ALL * all - JSD_SURE_STILL * part(1.0f - d->held / JSD_SURE_HELD);
}

int jsd_sending(const Jsd *d) { return car_of(d)->phase != JSD_IDLE; }
int jsd_active(const Jsd *d) { return d->n; }
void jsd_effort(Jsd *d, int most, int few)
{
    d->most = most < JSD_LEAST ? JSD_LEAST : most > JSD_MAX ? JSD_MAX : most;
    d->few = few < d->most ? few : d->most;
}

int jsd_wants(const Jsd *d) { return d->near > d->most * 3 / 4 ? JSD_MAX : d->near + d->near / 4; }

float jsd_dot(const Jsd *d)
{
    const float lu = tim_of(d)->x[JSD_LU];
    return lu > NEG / 2 ? expf(lu) : 0.0f;
}

float jsd_wpm(const Jsd *d)
{
    float u = jsd_dot(d);
    return u > 0.0f ? 1200.0f / STEP_MS / u : 0.0f;
}

float jsd_power(const Jsd *d)
{
    return car_of(d)->lastMark >= 0 ? expf(car_of(d)->amp) : 0.0f;
}

#ifdef JSD_LAB
#include <stdio.h>
void jsd_dump(const Jsd *d, void *file)
{
    const Tok *t = &d->tok[d->best];
    const Car *q = car_of(d);
    const Tim *u = tim_of(d);
    JsdChar c[JSD_KEEP];
    int i, n = jsd_read((Jsd *)d, c, 20, 0);
    fprintf(file, "step %d n=%d (%d carriers, %d timings) phase=%d node=%d start=%d", d->step, d->n, d->nCar, d->nTim - TIM_OWN,
            q->phase, t->node, q->start);
    fprintf(file, " score=%.2f rank=%.2f", t->score, t->rank);
    fprintf(file, " |c|2=%.4g P=%.4g w=%.4f", q->cr * q->cr + q->ci * q->ci, q->Pa + q->Px, q->w);
    fprintf(file, " u=%.2f sd=%.3f jit=%.3f a=%.2f,%.2f,%.2f,%.2f :", exp(u->x[JSD_LU]), sqrt(u->C[0]), sqrt(u->jit), u->x[1], u->x[2],
            u->x[3], u->x[4]);
    for (i = 0; i < n; i++) fprintf(file, " %s@%d%s", chr_table_out(c[i].chr), c[i].step, c[i].after >= JSD_WORD ? " _" : "");
    fputc('\n', file);
}
#endif
