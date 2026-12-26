/* SPDX-License-Identifier: GPL-3.0-or-later */
/* JBM — band manager of the joint decoder (see jbm.h). */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "jbm.h"
#include "lng.h"

#ifndef JBM_HISTORY
#define JBM_HISTORY     512         /* frames kept, a power of two: a new channel begins that far back */
#endif
#define JBM_BATCH       8           /* frames a channel that is behind catches up per frame */
#define JBM_BATCH_LEAST 2           /* and no fewer than this, however little effort there is for it */
#ifndef JBM_UNLIKELY
#define JBM_UNLIKELY    -12.0f      /* a channel less sure than this to be Morse ... */
#endif
#ifndef JBM_UNLIKELY_FROM
#define JBM_UNLIKELY_FROM 500       /* ... after so many frames ... */
#endif
#ifndef JBM_UNLIKELY_PART
#define JBM_UNLIKELY_PART 0.25f     /* ... gets this part of the effort another gets, if there is not enough for all */
#endif
#define JBM_EFFORT_NEW  500.0f      /* effort kept for channels an instance creates before it is next given its share */
#ifndef JBM_CLEAR_NEW
#define JBM_CLEAR_NEW   1000        /* a clear signal gets more hypotheses than it needs (jsd_effort) for so many frames, ... */
#endif
#ifndef JBM_CLEAR_SURE
#define JBM_CLEAR_SURE  10.0f       /* ... and from then on if it surely is Morse, by a confidence of this: ... */
#endif
#ifndef JBM_CLEAR_PART
#define JBM_CLEAR_PART  0.25f       /* ... all of these together up to this part of the effort */
#endif
#ifndef JBM_ASTRAY
#define JBM_ASTRAY      0.35        /* a channel whose carrier was this many bins from where it began reads its start again */
#endif
#ifndef JBM_SURE
#define JBM_SURE        60.0        /* evidence, in nats, after which the carrier is known well enough */
#endif
#define JBM_OVERS       2           /* it does so no more often than this */
#define JBM_LONGEST     22.0f       /* no character is longer than so many dots */
#define JBM_LO          10          /* signals are looked for in these bins, as BCM does */
#define JBM_HI          (N_BINS - 11)
#define JBM_FAST        0.03f       /* the bins' mean powers are taken over two spans: 33 frames ... */
#define JBM_SLOW        0.01f       /* ... and 100 */
#define JBM_LOW_STEP    0.08f       /* the bins' lower quartiles rise by a quarter of this and fall by three quarters per frame */
#define JBM_LOW         0.288f      /* the lower quartile of noise powers over their mean: they have an exponential distribution */
#define JBM_FIRST_LOOK  12          /* frames before the first look */
#define JBM_SCAN_EVERY  4           /* frames between two looks for new signals */
#define JBM_NEAR        3           /* no second channel within this many bins of one */
#define JBM_MERGE       1.6         /* two channels that have come this close are one */
#define JBM_MERGE_BEHIND 16         /* ... if neither is farther behind than so many frames. The one that hears it better stays, ... */
#ifndef JBM_MERGE_LATE
#define JBM_MERGE_LATE  3.0f        /* ... whose evidence of late is this many times the other's, or else the louder one */
#endif
#define JBM_TEND_EVERY  32          /* frames between two looks for channels to merge or end */
#define JBM_GHOST_BINS  20          /* a strong signal's keying is heard up to this many bins away ... */
#define JBM_GHOST_POWER 0.1f        /* ... in a signal at most this strong beside it, ... */
#ifndef JBM_GHOST_FAR
#define JBM_GHOST_FAR   1e-4f       /* ... and farther away in one at most this strong */
#endif
#define JBM_GHOST_KEY   0.01f       /* ... when the strong one's key is up, its power below this part of its highest, ... */
#define JBM_GHOST_FRAMES 14         /* ... in this many frames at least, ... */
#define JBM_GHOST_LOUD  30.0f       /* (and that of any other this much above the noise, beside it: ... */
#define JBM_GHOST_QUIET 5.0f        /* ... below that part of its highest, or this times the noise) */
#ifndef JBM_GHOST_LEFT
#define JBM_GHOST_LEFT  0.1f        /* ... is not this part of what it is while that one's key is down, seen in ... */
#endif
#ifndef JBM_GHOST_LONG
#define JBM_GHOST_LONG  30          /* ... at least so many frames since that one began, or ... */
#endif
#ifndef JBM_GHOST_LOOKS
#define JBM_GHOST_LOOKS 2           /* (what has given text has to seem so at this many looks in a row ... */
#endif
#ifndef JBM_GHOST_SURE
#define JBM_GHOST_SURE  5.0f        /* ... if it is Morse with at least this confidence) */
#endif
#ifndef JBM_GHOST_REAL
#define JBM_GHOST_REAL  4.0f        /* ... is above the bins around it by this over the root of their number if it is a station */
#endif
#define JBM_IMAGE       10.0        /* the mirror image of a channel beside a strong signal is of use if nothing is this near it */
#define JBM_IMAGE_EDGE  8           /* ... and it is this many bins from the ends of the band, ... */
#ifndef JBM_IMAGE_MUCH
#define JBM_IMAGE_MUCH  6.0f        /* ... what is heard there is not this much more than noise and that signal's keying ... */
#endif
#ifndef JBM_DISTURBS
#define JBM_DISTURBS    0.1f        /* a signal out of the filter's reach is a neighbour if its keying adds this much to the noise */
#endif
#ifndef JBM_UNLIKE
#define JBM_UNLIKE      30.0f       /* ... and the band is not this much stronger or weaker there */
#endif
#ifndef JBM_CLICK_PART
#define JBM_CLICK_PART  0.35f       /* a peak is no carrier if there is this part of it ... */
#endif
#define JBM_CLICK_NEAR  3           /* ... in every bin from this many away on both sides, ... */
#define JBM_CLICK_BINS  6           /* ... where nothing is left of a carrier and another station leaves a dip, to this many, ... */
#define JBM_CLICK_LOUD  3.0f        /* ... and that is this much above the noise, ... */
#define JBM_CLICK_FROM  100         /* ... which is known after so many frames, ... */
#define JBM_STATION     1.0f        /* ... unless what is there is a station: a channel with at least this confidence, ... */
#ifndef JBM_CLICK_WAIT
#define JBM_CLICK_WAIT  200         /* ... which it has so many frames to show, if it hears something */
#endif
#define JBM_HUSH_EVERY  16          /* every so many frames it is seen whether a channel has heard only clicks, or static, of late: ... */
#ifndef JBM_HUSH_BACK
#define JBM_HUSH_BACK   100         /* ... in so many frames ... */
#endif
#ifndef JBM_HUSH_LOUD
#define JBM_HUSH_LOUD   8.0f        /* ... there were at least some that were this many times the noise ... */
#endif
#define JBM_HUSH_CLICKS 3           /* ... (so many) in which nothing there stood out from the bins on both sides, ... */
#ifndef JBM_HUSH_OWN
#define JBM_HUSH_OWN    4.0f        /* ... by this, that is, and hardly any in which something did, and as much above the noise: ... */
#endif
#ifndef JBM_HUSH_LEAST
#define JBM_HUSH_LEAST  6           /* ... fewer than so many */
#endif
#ifndef JBM_RANGE
#define JBM_RANGE       1e-7f       /* what is this much weaker than the strongest signal in the band is noise, or its keying */
#endif
#define JBM_PEAK_STEP   0.005f      /* how fast that is forgotten */
#define JBM_IDLE_NEW    400         /* frames a channel may go without any text */
#define JBM_IDLE_TEXT   1000        /* and, once it has had some, without more */
#define JBM_IDLE_HEARD  4           /* times as long while it hears something */
#define JBM_AGAIN       1000        /* frames before a signal that gave no text is tried again, ... */
#ifndef JBM_AGAIN_LOUD
#define JBM_AGAIN_LOUD  3.0f        /* ... if it is not this much stronger than it was then */
#endif
#define JBM_PROOF       12.0f       /* a channel is only shown by itself with this much evidence, nats */
#ifndef JBM_SWITCH
#define JBM_SWITCH      1.4f        /* and takes over from another only if its merit is this many times higher */
#endif
#define JBM_LOUDNESS    0.2f        /* the exponent of its loudness in that */
#define JBM_SURE_FIT    25.0f       /* a channel is as good as sure to be Morse somewhat above this confidence, ... */
#define JBM_SURE_WIDTH  15.0f       /* ... its spread */
#define JBM_CLEAR       100.0f      /* a signal with this much evidence, nats, is taken off the band before others are looked for */
#define JBM_READ_EVERY  2
#define JBM_RIPE_DOTS   3.5f        /* a character is given out this long after its end, when what follows it has shown ... */
#define JBM_RIPE_MIN    20.0f       /* ... but not before this many frames */
#define JBM_WORD_DOTS   5.0f        /* a gap that has lasted this long ends the word */
/* how sure it is that a channel is Morse (jbm_sure), besides its timing: */
#define JBM_TURNING      0.3f       /* a keyed carrier is never seen to turn its phase over more than this (jch_turning), ... */
#define JBM_SURE_TURNING 80.0f      /* ... and what is above it counts this much against it, nats: PSK31 has 0.6 to 0.9 */
#define JBM_SHIFTED      0.5f       /* and that no other tone is sent just while it is not, more than this (watch_shift): ... */
#define JBM_SURE_SHIFT   60.0f      /* ... RTTY and FT8 have 0.8 to 0.95, Morse at most 0.35 */
#define JBM_SURE_LETTER 3.0f        /* each nat by which the mean confidence of its letters is above or below ... */
#define JBM_SURE_USUAL  10.3f       /* ... this counts so much, ... */
#define JBM_SURE_CAP    12.0f       /* ... of a letter at most this much, ... */
#define JBM_SURE_FIRST  4.0f        /* ... and the mean begins with one letter of this confidence ... */
#define JBM_SURE_OVER   16.0f       /* ... and is taken over the last so many; ... */
#define JBM_SURE_CHANCE -3.2f       /* ... how likely the letters are after one another is reckoned from this, one of 25, ... */
#define JBM_SURE_NEW    4.0f        /* ... their mean begins with so many like that, ... */
#define JBM_SURE_FALSE  -0.3f       /* ... what is made of noise or data comes to about this, ... */
#define JBM_SURE_TEXT   11.0f       /* ... each nat by which a text is likelier counts so much, ... */
#define JBM_SURE_LIKELY 1.1f        /* ... but only so many: what is likelier than most texts is by the language model alone, ... */
#define JBM_SURE_GROUPS 5.0f        /* ... and so much each by which it is less likely, as code groups are: false letters are the
                                     * likely ones, as the search prefers them, and only a clear signal can force the others */
#define JBM_SHIFT_IIR   0.004f      /* whether another tone is sent while this one is not is told by about the last 250 frames, ... */
#define JBM_SHIFT_FROM  120.0f      /* ... at least this many, ... */
#define JBM_SHIFT_EVERY 16          /* ... looked at so often; ... */
#define JBM_SHIFT_LEAST 0.03f       /* ... it has at least this part of this one's power, as the noise in the pauses has not */
#ifndef JBM_DOUBT
#define JBM_DOUBT       2.0f        /* below this confidence vail_char.lowSnr is set */
#endif

#define JBM_WAS         256         /* a power of two, and more than a character takes until it is given out */
struct JbmChannel {
    Jch ch;
    Char text[WRD_WINDOW_MAX];      /* the last characters as given to MSG */
    int nText;
    int born, lastText;             /* frames */
    int from;                       /* its first frame */
    double startBin;                /* where it began */
    float found;                    /* the mean power there */
    int looks, overs;               /* how often that has been checked, and how often it has started over */
    int ghosts;                     /* at how many looks in a row it has seemed to be a ghost */
    float was[JBM_WAS];             /* its place, in bins, at each of the last steps */
    int known;                      /* there is a signal: its neighbours must reckon with it */
    float clear, nClear;            /* mean confidence of its last letters, and over how many */
    float likely, nLikely;          /* how much likelier they are in a text than by chance, likewise */
    float part, wants;              /* its part in sharing the effort, and the share it would like (fair_share); ... */
    int steps, content;             /* ... the frames it takes now; whether it gets what it wants */
    float mine, mine2, nShift;      /* means of its power and of the power's square over the last frames, and how many those are, */
    float other[N_BINS], other2[N_BINS], both[N_BINS];     /* ... those of every bin, and of the products of the two */
    float shift;                    /* the most that the power in another bin goes against its own: a correlation, 0 to 1 */
};

struct Jbm {
    Bcm *b;
    JsdShared *shared;
    Wrd wrd;
    double firstBin, turn;
    float bins[JBM_HISTORY][2 * N_BINS], crash[JBM_HISTORY], floor[JBM_HISTORY];
    float out[JBM_HISTORY];         /* the highest power outside of the bins in which signals are looked for */
    float fast[N_BINS], slow[N_BINS];
    float low[N_BINS];              /* what a quarter of each bin's powers are below */
    float peak, least;              /* the highest power in any bin of late, and the least noise that so there can be */
    int again[N_BINS];              /* the frame from which on a signal may be looked for here, ... */
    float gave[N_BINS];             /* ... and the power of the one that gave no text */
    int read[N_BINS];               /* the frame up to which what was sent here has been given out, ... */
    int reader[N_BINS];             /* ... and the channel that did */
    uint8_t seen[N_BINS];           /* where there was a peak at the last look */
    JchBand band;
    int ended;                      /* jbm_finish has been called: the next frame begins another input */
    int effort;                     /* hypotheses all its channels may hold, each frame a channel takes counted */
    int few, given;                 /* and a channel may always hold so many of them; whether both come from jbm_share_effort */
};

/* the power of a frame's bin */
static float power_in(const Jbm *m, int frame, int bin)
{
    const float *z = &m->bins[frame & (JBM_HISTORY - 1)][2 * bin];
    return z[0] * z[0] + z[1] * z[1];
}

static void powers(const float *restrict bins, float *restrict p)
{
    int i;
    for (i = 0; i < N_BINS; i++) p[i] = bins[2 * i] * bins[2 * i] + bins[2 * i + 1] * bins[2 * i + 1];
}

int jbm_init_tables(void)
{
    jsd_init_tables();
    return jch_init_tables();
}

void jbm_set_grid(Jbm *m, double firstHz, double binHz)
{
    m->firstBin = firstHz / binHz;
    m->turn = binHz * FE_HOP_SAMPLES / FE_SAMPLE_RATE;
}

Jbm *jbm_new(Bcm *b)
{
    Jbm *m = calloc(1, sizeof *m);
    int i, n = b->nChannels;
    m->b = b;
    m->effort = VAIL_EFFORT;
    m->few = JSD_FEW;
    wrd_init(&m->wrd);
    jbm_set_grid(m, FE_BIN_FIRST * (double)FE_SAMPLE_RATE / FE_FFT_SIZE, (double)FE_SAMPLE_RATE / FE_FFT_SIZE);
    b->nChannels = 0;
    for (i = 0; i < n; i++) {                                  /* API_PitchLock before the first frame */
        Channel *was = b->channels[i], *c;
        int current = was == b->currentChannel, pinned = was->pinnedFlag, bin = was->bin;
        if (current) b->currentChannel = NULL;
        bcm_channel_free(was);
        c = jbm_new_channel(m, bin);
        c->pinnedFlag = pinned;
        if (current) bcm_set_current(b, c);
    }
    return m;
}

void jbm_free(Jbm *m)
{
    if (!m) return;
    wrd_free(&m->wrd);
    jsd_shared_free(m->shared);
    free(m);
}

/* the first frame from `from` on of which no other channel than c has given out anything sent at this bin: a new one does not
 * read again what another has read, which then went elsewhere */
static int unread(const Jbm *m, const Channel *c, int bin, int from)
{
    int i;
    for (i = bin - 1; i <= bin + 1; i++)
        if (i >= 0 && i < N_BINS && m->reader[i] != c->id && from <= m->read[i] && m->read[i] <= m->b->frameCount) from = m->read[i] + 1;
    return from;
}

Channel *jbm_new_channel(Jbm *m, int bin)
{
    Bcm *b = m->b;
    Channel *c = calloc(1, sizeof *c);
    JbmChannel *j = calloc(1, sizeof *j);
    if (!m->shared) m->shared = jsd_shared_new();              /* a lot: only while there is something to decode */
    j->found = m->fast[bin] > m->slow[bin] ? m->fast[bin] : m->slow[bin];
    jch_init(&j->ch, m->shared, bin, m->firstBin, m->turn, j->found);
    c->joint = j;
    c->msgA = malloc(sizeof(Msg));
    msg_init(c->msgA);
    c->bin = bin;
    c->nextFrame = b->frameCount - JBM_HISTORY + 1;
    if (c->nextFrame < 1) c->nextFrame = 1;
    c->nextFrame = unread(m, c, bin, c->nextFrame);
    j->from = c->nextFrame;
    j->startBin = bin;
    c->replayCounter = b->frameCount - c->nextFrame + 1;
    j->born = j->lastText = b->frameCount;
    j->clear = JBM_SURE_FIRST; j->nClear = 1.0f;
    j->nLikely = JBM_SURE_NEW;
    bcm_add_channel(b, c);
    return c;
}

void jbm_channel_free(Channel *c)
{
    jch_free(&c->joint->ch);
    free(c->joint);
}

int32_t jbm_frame(const Channel *c, int32_t ordinal) { return c->joint->from + ordinal; }
int jbm_sending(const Channel *c) { return jsd_sending(c->joint->ch.jsd); }
int jbm_is_decoding(const Channel *c)
{
    return c->state == CH_STATE_DECODING && (jbm_sending(c) || c->ageCounter < BCM_ISDECODING_MAX_AGE);
}
float jbm_wpm(const Channel *c) { return jsd_wpm(c->joint->ch.jsd); }

/* the timing of data or of a voice can look like Morse for a while, or the letters be clear, but hardly ever both */
float jbm_sure(const Channel *c)
{
    const JbmChannel *j = c->joint;
    float x = j->likely - JBM_SURE_FALSE, turning = jch_turning(&j->ch) - JBM_TURNING, shift = j->shift - JBM_SHIFTED;
    if (x > JBM_SURE_LIKELY) x = JBM_SURE_LIKELY;
    return jsd_sure(j->ch.jsd) + JBM_SURE_LETTER * (j->clear - JBM_SURE_USUAL)
           + (x > 0.0f ? JBM_SURE_TEXT : -JBM_SURE_GROUPS) * x
           - (turning > 0.0f ? JBM_SURE_TURNING * turning : 0.0f) - (shift > 0.0f ? JBM_SURE_SHIFT * shift : 0.0f);
}

int jbm_snr(const Channel *c)
{
    float x = c->joint->ch.snr * (JCH_SAMPLE_HZ / 2500.0f);
    return (int)nearbyint(10.0 * log10(x > 0.01f ? x : 0.01f));
}

/* ---- text */

/* whether c, given out before, is still in the text: the same code ends at the same place, give or take a dot */
static int still_there(const Char *c, const JsdChar *q, int n, float dot)
{
    int i;
    for (i = 0; i < n; i++) {
        const char *s = chr_table_out(q[i].chr);
        int a, len = (int)strlen(s);
        for (a = 0; a < len; a++)
            if ((uint8_t)s[a] == c->charCode && fabsf((float)(c->elementOrdinal - (q[i].step - len + 1 + a))) <= dot) return 1;
    }
    return 0;
}

static void set_near(Jbm *m, Channel *c);

/* a channel begins where the signal seems to be when it is found. When its first text is due, and again when the evidence is
 * better, it starts over if its carrier has turned out to be elsewhere, and also when there turn out to be (more) signals beside it. If
 * what it has heard there has been read by another channel, it is not the signal it was made for, which must have begun after that.
 * begins: a frame before that in which its text does, which has to be there still */
static int starts_over(Jbm *m, Channel *c, int begins)
{
    JbmChannel *j = c->joint;
    double bin = jch_bin(&j->ch);
    int first = m->b->frameCount - JBM_HISTORY + 1, from = unread(m, c, (int)floor(bin + 0.5), j->from);
    int look = !j->looks || (j->looks == 1 && jsd_evidence(j->ch.jsd) >= JBM_SURE), astray = look && fabs(bin - j->startBin) >= JBM_ASTRAY;
    j->looks += look;
    if (j->overs == JBM_OVERS || (!astray && !(j->ch.nNear && j->ch.nearFrom))) return 0;
    if (astray && from > j->from) {
        bin = j->startBin;
        j->from = from > first ? from : first;
    } else if (j->from < first) {
        if (j->nText || begins < first) return 0;
        j->from = first;
    }
    j->overs++;
    jch_free(&j->ch);
    jch_init(&j->ch, m->shared, bin, m->firstBin, m->turn, j->found);
    j->startBin = bin;
    j->born = m->b->frameCount;
    c->nextFrame = j->from;
    set_near(m, c);
    return 1;
}

/* what the characters given out for the first time, whose confidence is not set yet, are worth as text (likely) */
static void note_text(JbmChannel *j, const Char *text, const int32_t *ends, int n)
{
    LngState s = lng_start();
    int i;
    for (i = 0; i < n; i++) {
        int sym = lng_symbol((char)text[i].charCode);
        if (sym >= 0 && text[i].confidence < 0.0f) {
            if (j->nLikely < JBM_SURE_OVER + JBM_SURE_NEW) j->nLikely += 1.0f;
            j->likely += (logf(lng_text(s, sym) + 1e-9f) - JBM_SURE_CHANCE - j->likely) / j->nLikely;
        }
        s = sym < 0 || ends[i] == WE_LONG ? lng_start() : lng_next(s, sym);
        if (sym >= 0 && ends[i] == WE_SHORT) s = lng_next(s, LNG_END);
    }
}

/* the decoder's text as it stands goes to MSG, which finds out what is new; last: nothing more will come */
static void take_text(Jbm *m, Channel *c, int last)
{
    enum { TAKE = WRD_WINDOW_MAX + 6 };
    JbmChannel *j = c->joint;
    Jsd *d = j->ch.jsd;
    Msg *msg = c->msgA;
    JsdChar q[TAKE];
    Char batch[TAKE + 4];
    int32_t ends[TAKE + 4];
    int n = jsd_read(d, q, TAKE, 0), all = n < TAKE, i, k, a, from, nb = 0, same = 1;
    int32_t now = jsd_now(d);
    float dot = jsd_dot(d), ripe = JBM_RIPE_DOTS * dot;
    if (ripe < JBM_RIPE_MIN) ripe = JBM_RIPE_MIN;
    while (n > 0 && !last) {
        float age = (float)(now - q[n - 1].step);
        if (age >= ripe && (q[n - 1].after != JSD_OPEN || age >= JBM_WORD_DOTS * dot)) break;
        n--;
    }
    for (i = n - 1, k = 0; i >= 0; i--) {                      /* as many of the last as MSG's window takes */
        k += (int)strlen(chr_table_out(q[i].chr));
        if (k > WRD_WINDOW_MAX) break;
    }
    from = i + 1;
    for (i = from, k = 0; i < n; i++) {
        const char *s = chr_table_out(q[i].chr);
        int len = (int)strlen(s), first = q[i].step - len + 1;
        const Char *was = NULL;
        while (k < j->nText && (float)(j->text[k].elementOrdinal - first) < -dot) k++;
        if (k + len <= j->nText && fabsf((float)(j->text[k].elementOrdinal - first)) <= dot) {
            was = &j->text[k];                                 /* the same as before: it keeps its place and confidence */
            for (a = 0; a < len && was; a++) if (was[a].charCode != (uint8_t)s[a]) was = NULL;
        }
        if (was != &j->text[nb]) same = 0;
        for (a = 0; a < len; a++) {
            Char *o = &batch[nb];
            memset(o, 0, sizeof *o);
            o->charCode = (uint8_t)s[a];
            o->elementOrdinal = was ? was[a].elementOrdinal : first + a;
            o->confidence = was ? was[a].confidence : -1.0f;
            o->bin = was ? was[a].bin : (int16_t)(j->was[q[i].step & (JBM_WAS - 1)] + 0.5f);
            ends[nb] = a < len - 1 || q[i].after == JSD_LETTER ? WE_NONE : WE_SHORT;
            if (a == len - 1 && (q[i].after == JSD_OVER || (last && i == n - 1))) ends[nb] = WE_LONG;
            if (was && was[a].wordEnd != ends[nb]) same = 0;
            nb++;
        }
        if (was) k += len;
    }
    if (same && nb == j->nText) return;                        /* nothing new, nothing gone */
    if (starts_over(m, c, n ? jbm_frame(c, q[0].step - (int)(JBM_LONGEST * dot)) : 0)) return;

    for (i = 0; i < j->nText; i++)                             /* what is no longer in the text goes, and all after it */
        if ((all || !n || j->text[i].elementOrdinal > q[0].step) && !still_there(&j->text[i], q, n, dot)) {
            msg_cut(msg, j->text[i].elementOrdinal);
            bcm_add_edit(c);
            break;
        }
    if (nb > 0) {
        note_text(j, batch, ends, nb);
        jsd_read(d, q, TAKE, 1);
        for (i = from, k = 0; i < n; i++)
            for (a = (int)strlen(chr_table_out(q[i].chr)); a > 0; a--, k++) {
                if (batch[k].confidence < 0.0f) {              /* a new one */
                    int b = batch[k].bin - 1;
                    for (; b <= batch[k].bin + 1 && now - q[i].step < JBM_WAS; b++)
                        if (b >= 0 && b < N_BINS && m->read[b] < jbm_frame(c, q[i].step)) {
                            m->read[b] = jbm_frame(c, q[i].step);
                            m->reader[b] = c->id;
                        }
                    batch[k].confidence = q[i].margin;
                    if (j->nClear < JBM_SURE_OVER) j->nClear += 1.0f;
                    j->clear += ((q[i].margin < JBM_SURE_CAP ? q[i].margin : JBM_SURE_CAP) - j->clear) / j->nClear;
                }
                batch[k].lowSnr = batch[k].confidence < JBM_DOUBT;
                batch[k].wordSpaceProb = ends[k] == WE_NONE ? CHR_WORDSPACE_DEFAULT : CHR_WORDSPACE_SENTINEL;
            }
        wrd_reset_batch(&m->wrd);                              /* the kinds of the words; where they end is settled */
        wrd_process_chars(&m->wrd, batch, nb, 0);
        for (i = 0; i < nb; i++) batch[i].wordEnd = ends[i];
        msg_merge_chars(msg, batch, nb);
        bcm_add_edit(c);
        if (msg->newTailCount > 0) { c->ageCounter = 0; c->state = CH_STATE_DECODING; j->lastText = m->b->frameCount; }
    }
    memcpy(j->text, batch, (size_t)nb * sizeof(Char));
    j->nText = nb;
}

/* ---- channels */
/* whether another tone is sent just while this one is not, as when a key shifts the frequency (RTTY): the correlation of this
 * channel's power with that of every other bin which has about as much */
static void watch_shift(JbmChannel *j, const float *restrict power, int bin, int look)
{
    float *restrict other = j->other, *restrict other2 = j->other2, *restrict both = j->both;
    float p, a, least, most = 0.0f;
    int i;
    if (bin < 1) bin = 1; else if (bin > N_BINS - 2) bin = N_BINS - 2;
    p = power[bin - 1] + power[bin] + power[bin + 1];
    j->nShift += 1.0f;
    a = 1.0f / j->nShift;
    if (a < JBM_SHIFT_IIR) a = JBM_SHIFT_IIR;
    j->mine += a * (p - j->mine);
    j->mine2 += a * (p * p - j->mine2);
    for (i = 0; i < N_BINS; i++) {
        other[i] += a * (power[i] - other[i]);
        other2[i] += a * (power[i] * power[i] - other2[i]);
        both[i] += a * (p * power[i] - both[i]);
    }
    if (!look) return;
    least = JBM_SHIFT_LEAST * j->mine;
    p = j->mine2 - j->mine * j->mine;
    for (i = 0; i < N_BINS; i++) {
        float q = j->mine * j->other[i] - j->both[i], v = j->other2[i] - j->other[i] * j->other[i];
        if (j->other[i] > least && q > 0.0f && q * q > most * most * p * v) most = q / sqrtf(p * v);
    }
    j->shift = j->nShift < JBM_SHIFT_FROM ? 0.0f : most;
}

static float quartile(const float *x, int from, int to)        /* the third lowest; -1 with fewer than 5 */
{
    float v[9];
    int n = 0, i, k;
    if (from < 0) from = 0;
    if (to > N_BINS - 1) to = N_BINS - 1;
    for (i = from; i <= to; i++) {
        for (k = n++; k > 0 && v[k - 1] > x[i]; k--) v[k] = v[k - 1];
        v[k] = x[i];
    }
    return n < 5 ? -1.0f : v[2];
}

/* the noise power in a bin near bin i: from the quieter quarter of the time there, or if a signal leaves the bin no quiet, in
 * the bins beside it */
static float noise_at(const Jbm *m, int i)
{
    float sum = 0.0f, l = quartile(m->low, i - 12, i - 4), r = quartile(m->low, i + 4, i + 12);
    int k, n = 0;
    for (k = i - 2; k <= i + 2; k++) if (k >= 0 && k < N_BINS) { sum += m->low[k]; n++; }
    sum /= (float)(n ? n : 1);
    if (l < r) l = r;
    if (l > 0.0f && l < sum) sum = l;
    sum *= 1.0f / JBM_LOW;
    return sum > m->least ? sum : m->least;
}

/* whether all that a channel heard in the frames up to f were clicks: static, or other stations' keying, which with hardly any noise is
 * heard far away. A signal stands out from the bins on both sides of its own, unless another is there */
static int only_clicks(const Jbm *m, const Jch *c, int f)
{
    const int bin = (int)(jch_bin(c) + 0.5);
    const float noise = noise_at(m, bin);
    int t, i, k, last = m->b->frameCount - JBM_HISTORY + 1, clicks = 0, own = 0;
    for (k = 0; k < c->nNear; k++) if (fabs(c->nearBin[k] - bin) < 2 * JBM_CLICK_BINS) return 0;
    if (last < f - JBM_HUSH_BACK + 1) last = f - JBM_HUSH_BACK + 1;
    if (last < 1) last = 1;
    for (t = f; t >= last && own < JBM_HUSH_LEAST; t--) {
        int stands = 0, loud = 0;
        for (i = bin - JBM_CLICK_BINS; i <= bin + JBM_CLICK_BINS && !stands; i++) {
            float sum = 0.0f, p;
            int n = 0;
            if (i < 0 || i >= N_BINS || (p = power_in(m, t, i)) < JBM_HUSH_OWN * noise) continue;
            for (k = JBM_CLICK_NEAR; k <= JBM_CLICK_BINS; k++) {
                if (i - k >= 0) { sum += power_in(m, t, i - k); n++; }
                if (i + k < N_BINS) { sum += power_in(m, t, i + k); n++; }
            }
            stands = p * (float)n >= JBM_HUSH_OWN * sum;
            if (p >= JBM_HUSH_LOUD * noise) loud = 1;
        }
        if (stands) own++;
        else if (loud) clicks++;
    }
    return own < JBM_HUSH_LEAST && clicks >= JBM_HUSH_CLICKS;
}

static void feed(Jbm *m, Channel *c, int most)
{
    Bcm *b = m->b;
    JbmChannel *j = c->joint;
    float power[N_BINS];
    int n = 0;
    while (c->nextFrame <= b->frameCount && n < most) {
        int f = c->nextFrame & (JBM_HISTORY - 1);
        powers(m->bins[f], power);
        jch_frame(&j->ch, m->bins[f], power, m->crash[f], m->floor[f]);
        if (c->nextFrame % JBM_HUSH_EVERY == 0 && only_clicks(m, &j->ch, c->nextFrame))
            jch_silence(&j->ch, JCH_LOOK - 1, JCH_LOOK - JBM_HUSH_EVERY);
        j->was[(jsd_now(j->ch.jsd) - 1) & (JBM_WAS - 1)] = (float)jch_bin(&j->ch);
        watch_shift(j, power, c->bin, c->nextFrame % JBM_SHIFT_EVERY == 0);
        c->nextFrame++;
        n++;
        if (c->nextFrame % JBM_READ_EVERY == 0) take_text(m, c, 0);     /* may set nextFrame back */
    }
    if (j->ch.proof >= JBM_PROOF) j->known = 1;
    c->replayCounter = b->frameCount - c->nextFrame + 1;
    c->bin = (int)(jch_bin(&j->ch) + 0.5);                     /* a carrier may drift out of the band */
    if (c->bin < 0) c->bin = 0; else if (c->bin > N_BINS - 1) c->bin = N_BINS - 1;
    c->ageCounter++;
}

/* follows the lower quartile of each bin's power. It begins with a mean, once the front end's window has filled up */
static void track_low(Jbm *m, const float *restrict p)
{
    float *restrict q = m->low, step, up, down;
    const float least = 1e-3f * VAIL_TUNE_POWER_FLOOR;
    int i, n = m->b->frameCount - VAIL_FE_DELAY;
    if (n <= 1) for (i = 0; i < N_BINS; i++) q[i] = JBM_LOW * p[i];
    else if (n <= 8) for (i = 0; i < N_BINS; i++) q[i] += (JBM_LOW * p[i] - q[i]) / (float)n;
    else {
        step = 4.0f / (float)n > JBM_LOW_STEP ? 4.0f / (float)n : JBM_LOW_STEP;
        up = 1.0f + 0.25f * step;
        down = 1.0f - 0.75f * step;
        for (i = 0; i < N_BINS; i++) q[i] *= p[i] > q[i] ? up : down;
    }
    for (i = 0; i < N_BINS; i++) q[i] = q[i] < least ? least : q[i];
}

static float power_of(const Jbm *m, const Channel *c) { return m->slow[c->bin] > m->fast[c->bin] ? m->slow[c->bin] : m->fast[c->bin]; }

/* tells a channel's front end which signals there are beside it: those that disturb it most */
static void set_near(Jbm *m, Channel *c)
{
    Bcm *b = m->b;
    double at = jch_bin(&c->joint->ch), bin[JCH_NEAR], beyond[JCH_NEAR];
    float power[JCH_NEAR], much[JCH_NEAR], here = noise_at(m, c->bin), there, own = power_of(m, c);
    const Channel *who[JCH_NEAR];
    uint8_t image[JCH_NEAR];
    int i, k, q, n = 0, nBeyond = 0, nClose = 0;
    for (i = 0; i < b->nChannels; i++) {
        const Channel *o = b->channels[i];
        double d = fabs(jch_bin(&o->joint->ch) - at);
        float all = power_of(m, o), p = all / noise_at(m, o->bin), x;
        if (o == c || o->state == CH_STATE_DEAD || d > JCH_FAR || d < JBM_NEAR) continue;
        if (p < 2.0f || (d > JCH_REACH && jch_skirt(p, d - JCH_REACH + 1.0) < JBM_DISTURBS)) continue;
        if (!o->joint->known) {
            if (d < JCH_BEYOND) nClose++;
            else if (nBeyond < JCH_NEAR && all >= JBM_GHOST_POWER * own && own >= JBM_GHOST_POWER * all)
                beyond[nBeyond++] = jch_bin(&o->joint->ch);
            continue;                                          /* if one is much weaker it may be only the other's keying */
        }
        x = p / (float)(d * d);
        for (k = n < JCH_NEAR ? n++ : n; k > 0 && much[k - 1] < x; k--)
            if (k < JCH_NEAR) { much[k] = much[k - 1]; who[k] = who[k - 1]; power[k] = power[k - 1]; }
        if (k < JCH_NEAR) { much[k] = x; who[k] = o; power[k] = p; }
    }
    for (i = 0; i < n; i++) {
        double other;
        bin[i] = jch_bin(&who[i]->joint->ch);
        other = 2.0 * bin[i] - at;
        image[i] = other >= JBM_IMAGE_EDGE && other <= N_BINS - 1 - JBM_IMAGE_EDGE;
        if (!image[i]) continue;
        k = (int)(other + 0.5);
        there = noise_at(m, k);
        if (here > JBM_UNLIKE * there || there > JBM_UNLIKE * here) image[i] = 0;
        /* a signal there that has no channel: more than noise and the neighbour's own clicks */
        for (q = k - JBM_NEAR; q <= k + JBM_NEAR; q++)
            if ((m->slow[q] < m->fast[q] ? m->slow[q] : m->fast[q])
                > JBM_IMAGE_MUCH * (there + jch_skirt(power[i] * noise_at(m, who[i]->bin), fabs(other - bin[i])))) image[i] = 0;
        for (k = 0; k < b->nChannels && image[i]; k++) {
            const Channel *o = b->channels[k];
            if (o != c && o != who[i] && o->state != CH_STATE_DEAD && o->joint->known
                && fabs(jch_bin(&o->joint->ch) - other) < JBM_IMAGE) image[i] = 0;
        }
    }
    jch_near(&c->joint->ch, n, bin, power, image);
    /* of a closer one that is not known there is something in the samples, and the noise it seems to bring makes up for that */
    jch_beyond(&c->joint->ch, nClose ? 0 : nBeyond, beyond);
}

/* marks the frames, counted back from the last one, in which the key of the station at a channel's bin is down, or next to an
 * edge. One that is hardly above the noise does not disturb the bins beside it: 0 */
static int when_down(const Jbm *m, int bin, int n, uint8_t *down)
{
    float top = 0.0f, noise = noise_at(m, bin), least;
    int t;
    for (t = 0; t < n; t++) {
        const float p = power_in(m, m->b->frameCount - t, bin);
        if (p > top) top = p;
    }
    if (top < JBM_GHOST_LOUD * noise) return 0;
    least = JBM_GHOST_KEY * top > JBM_GHOST_QUIET * noise ? JBM_GHOST_KEY * top : JBM_GHOST_QUIET * noise;
    for (t = 0; t < n; t++)
        if (power_in(m, m->b->frameCount - t, bin) >= least)
            down[t] = down[t > 0 ? t - 1 : 0] = down[t + 1 < n ? t + 1 : t] = 1;
    return 1;
}

/* whether what is heard at bin i is only the keying of the stronger signal at bin s, or of any outside the band if s is
 * OUTSIDE: then there is hardly any while that one's key is up, or no more than in the bins around. Other stations beside bin i would hide
 * that it is one, so their keys have to be up as well, if that happens often enough. -1: they have not been up long enough to
 * tell. That there was nothing before the stronger one began tells nothing, as the other may have begun with it */
enum { OUTSIDE = -1 };
static int is_ghost(const Jbm *m, int i, int s)
{
    int n = m->b->frameCount < JBM_HISTORY ? m->b->frameCount : JBM_HISTORY, t, k, q;
    int up[2] = { 0, 0 }, since[2] = { 0, 0 }, others = 0, began = 0, nIn = 0;
    float mean[2][N_BINS], left[2] = { 0.0f, 0.0f }, top = 0.0f, ps = 0.0f, pi = 0.0f, l, r, there[JBM_HISTORY], in = 0.0f;
    uint8_t down[JBM_HISTORY];
    for (t = 0; t < n; t++) {
        const int f = m->b->frameCount - t;
        there[t] = s == OUTSIDE ? m->out[f & (JBM_HISTORY - 1)] : power_in(m, f, s);
        ps += there[t]; pi += power_in(m, f, i);
        if (there[t] > top) top = there[t];
    }
    if (pi > (s != OUTSIDE && abs(i - s) <= JBM_GHOST_BINS ? JBM_GHOST_POWER : JBM_GHOST_FAR) * ps) return 0;
    top *= JBM_GHOST_KEY;
    for (t = 0; t < n; t++) if (there[t] >= top) began = t;    /* so many frames ago, or before */
    memset(mean, 0, sizeof mean);
    memset(down, 0, sizeof down);
    for (k = 0; k < m->b->nChannels; k++) {
        const Channel *o = m->b->channels[k];
        int d = abs(o->bin - i);
        if (d > JBM_NEAR && d <= JBM_GHOST_BINS && abs(o->bin - s) > JBM_NEAR && o->joint->known && o->bin >= 0 && o->bin < N_BINS)
            others += when_down(m, o->bin, n, down);
    }
    for (t = 1; t < n - 1; t++) {
        const int f = m->b->frameCount - t;
        if (there[t] >= top || there[t + 1] >= top || there[t - 1] >= top) {                   /* down, or next to an edge */
            in += power_in(m, f, i);
            nIn++;
            continue;
        }
        for (q = 0; q <= (others && !down[t]); q++) {
            for (k = i - 12; k <= i + 12; k++) if (k >= 0 && k < N_BINS) mean[q][k] += power_in(m, f, k);
            up[q]++;
            if (t < began) { since[q]++; left[q] += power_in(m, f, i); }
        }
    }
    q = up[1] >= JBM_GHOST_FRAMES;
    if (up[q] < JBM_GHOST_FRAMES) return -1;
    if (others && !q) since[q] = 0;                            /* it can show itself, but that it does not tells nothing */
    l = quartile(mean[q], i - 12, i - 4);
    r = quartile(mean[q], i + 4, i + 12);
    if (mean[q][i] >= (l < 0.0f ? r : r < 0.0f ? l : 0.5f * (l + r)) * (1.0f + JBM_GHOST_REAL / sqrtf((float)up[q]))) {
        /* something is there, if only what the window spreads over all bins of a very strong one. Of the time before that one began, in
         * which a station that began with it was not there either, nothing is to be learned if there is enough since */
        const float all = since[q] >= JBM_GHOST_FRAMES ? left[q] / (float)since[q] : mean[q][i] / (float)up[q];
        if (all * (float)nIn >= JBM_GHOST_LEFT * in) return 0;
        if (since[q] < JBM_GHOST_LONG) return -1;
    }
    return since[q] >= JBM_GHOST_FRAMES ? 1 : -1;
}

/* whether there is a signal at bin i of a mean of powers: whether it is so many times over the lower quartile, the third lowest, of the
 * bins on each side of it, and over the least noise. i: at least 8 from the ends of the band, for there to be enough on both */
static int is_peak(const float *x, int i, float over, float least)
{
    int k, l = 0, r = 0;
    if ((x[i] < x[i - 1]) | (x[i] < x[i + 1]) | (x[i] < x[i - 2]) | (x[i] < x[i + 2]) | !(x[i] > least * over)) return 0;
    for (k = 4; k <= 12; k++) {
        if (i >= k) l += x[i] > x[i - k] * over;
        if (i + k < N_BINS) r += x[i] > x[i + k] * over;
    }
    return l >= 3 && r >= 3;
}

/* how many times over them. Of white noise, one look at the band in 100 finds a signal in a mean over n frames: this is a fit to what the
 * ratio reached in a simulation, for n from 12 to 200 */
static float over_noise(float n) { return 1.0f + 6.5f / sqrtf(n) + 26.0f / n + 600.0f / (n * n); }

/* whether there is a station within a few bins of bin i */
static int is_station(const Jbm *m, int i)
{
    int k;
    for (k = 0; k < m->b->nChannels; k++) {
        const Channel *c = m->b->channels[k];
        if (abs(c->bin - i) <= JBM_NEAR && c->state != CH_STATE_DEAD && c->joint->known && jbm_sure(c) >= JBM_STATION) return 1;
    }
    return 0;
}

/* whether what is heard at bin i of a mean of powers is keying clicks, or static: about as strong in all the bins beside it on
 * both sides, and well above the noise there, which through a narrow filter is not that around it */
static int is_click(const Jbm *m, const float *x, int i)
{
    float noise = noise_at(m, i);
    int k;
    if (m->b->frameCount < JBM_CLICK_FROM) return 0;
    for (k = i - JBM_CLICK_BINS; k <= i + JBM_CLICK_BINS; k++) {
        float own = m->low[k] * (1.0f / JBM_LOW);
        if (abs(k - i) < JBM_CLICK_NEAR) continue;
        if (x[k] <= JBM_CLICK_PART * x[i] || x[k] <= JBM_CLICK_LOUD * (own > noise ? own : noise)) return 0;
    }
    return !is_station(m, i - JBM_CLICK_BINS) && !is_station(m, i + JBM_CLICK_BINS);
}

/* gives a channel to every signal that has none. It must have been there at the last look too: while the first mark of a strong
 * one moves into FE's window, whose ends count negative, there are two peaks beside it, and none where it is */
static void find_signals(Jbm *m)
{
    Bcm *b = m->b;
    uint8_t was[N_BINS];
    float n = (float)b->frameCount, nf = n < 2.0f / JBM_FAST ? n : 2.0f / JBM_FAST, ns = n < 2.0f / JBM_SLOW ? n : 2.0f / JBM_SLOW;
    const float overF = over_noise(nf), overS = over_noise(ns);
    int i, k;
    if (b->frameCount < JBM_FIRST_LOOK) return;
    memcpy(was, m->seen, sizeof was);
    memset(m->seen, 0, sizeof m->seen);
    for (i = JBM_LO; i <= JBM_HI; i++) {
        int no = b->frameCount < m->again[i] && m->fast[i] < JBM_AGAIN_LOUD * m->gave[i];
        if (!(is_peak(m->slow, i, overS, m->least) && !is_click(m, m->slow, i))
            && !(is_peak(m->fast, i, overF, m->least) && !is_click(m, m->fast, i))) continue;
        m->seen[i] = 1;
        no = no || !(was[i - 1] || was[i] || was[i + 1]) || is_ghost(m, i, OUTSIDE);
        for (k = 0; k < b->nChannels && !no; k++) {
            int d = abs(b->channels[k]->bin - i);
            if (d <= JBM_NEAR) no = 1;
            else if (is_ghost(m, i, b->channels[k]->bin)) no = 1;
        }
        if (!no) set_near(m, jbm_new_channel(m, i));
    }
}

/* what gave no text is not looked at again for a while, unless it was a ghost: what is one is told before a channel begins */
static void end_channel(Jbm *m, Channel *c, int ghost)
{
    float most = m->fast[c->bin] > m->slow[c->bin] ? m->fast[c->bin] : m->slow[c->bin];
    int i;
    c->state = CH_STATE_DEAD;
    if (!c->msgA->count && !ghost)
        for (i = c->bin - JBM_NEAR; i <= c->bin + JBM_NEAR; i++)
            if (i >= 0 && i < N_BINS) { m->again[i] = m->b->frameCount + JBM_AGAIN; m->gave[i] = most; }
}

static void remove_ended(Bcm *b)
{
    int i;
    for (i = b->nChannels - 1; i >= 0; i--)
        if (b->channels[i]->state == CH_STATE_DEAD) bcm_remove_channel(b, i);
}

/* whether o, not c, stays of two channels on the same signal */
static int is_better(const Channel *o, const Channel *c, int first)
{
    const Jch *a = &o->joint->ch, *b = &c->joint->ch;
    if (o->pinnedFlag) return 1;
    if (a->late > JBM_MERGE_LATE * b->late && a->late > JBM_PROOF) return 1;
    if (b->late > JBM_MERGE_LATE * a->late && b->late > JBM_PROOF) return 0;
    return a->loud > b->loud || (a->loud == b->loud && first);
}

/* whether a channel may still turn out to be a station: it is new, and hears something or has yet to catch up */
static int may_be_station(const Jbm *m, const Channel *c)
{
    const JbmChannel *j = c->joint;
    return m->b->frameCount - j->born <= JBM_CLICK_WAIT
           && (j->ch.proof >= JBM_PROOF || m->b->frameCount - c->nextFrame >= JBM_MERGE_BEHIND);
}

/* merges channels that have come together, and ends those that are ghosts or have nothing more to say */
static void tend(Jbm *m)
{
    Bcm *b = m->b;
    int i, k;
    for (i = 0; i < b->nChannels; i++) {
        Channel *c = b->channels[i];
        JbmChannel *j = c->joint;
        int most = (c->msgA->count ? JBM_IDLE_TEXT : JBM_IDLE_NEW) * (j->ch.proof >= JBM_PROOF ? JBM_IDLE_HEARD : 1), ghost;
        if (c->pinnedFlag || c->state == CH_STATE_DEAD) continue;
        if (b->frameCount - (j->lastText > j->born ? j->lastText : j->born) > most) { end_channel(m, c, 0); continue; }
        if (c->bin < JBM_LO - JBM_NEAR || c->bin > JBM_HI + JBM_NEAR ||
            (is_click(m, m->slow, c->bin) && !is_station(m, c->bin) && !may_be_station(m, c))) {
            end_channel(m, c, 0);
            continue;
        }
        ghost = is_ghost(m, c->bin, OUTSIDE) == 1;
        for (k = 0; k < b->nChannels; k++) {
            Channel *o = b->channels[k];
            double d = fabs(jch_bin(&o->joint->ch) - jch_bin(&j->ch));
            if (k == i || o->state == CH_STATE_DEAD) continue;
            if (d < JBM_MERGE && b->frameCount - c->nextFrame < JBM_MERGE_BEHIND
                && b->frameCount - o->nextFrame < JBM_MERGE_BEHIND && is_better(o, c, k < i)) {
                if (c->isCurrent) bcm_set_current(b, o);
                c->state = CH_STATE_DEAD;
                break;
            }
            ghost = ghost || (d > JBM_NEAR && o->joint->ch.loud * JBM_GHOST_POWER > j->ch.loud && is_ghost(m, c->bin, o->bin) == 1);
        }
        j->ghosts = ghost ? j->ghosts + 1 : 0;
        if (c->state != CH_STATE_DEAD && j->ghosts >= (c->msgA->count && jbm_sure(c) >= JBM_GHOST_SURE ? JBM_GHOST_LOOKS : 1))
            end_channel(m, c, 1);
    }
}

/* how much a channel has to say for being the one shown: how sure it is that it is Morse, which grows with what it has sent,
 * and a little how loud it is. So a station that has been sending for some time stays ahead of a stronger one of which only
 * a scrap is heard so far */
static float merit(const Channel *c)
{
    float e = c->joint->ch.loud;
    return e > 0.0f ? expf(JBM_LOUDNESS * logf(e)) / (1.0f + expf((JBM_SURE_FIT - jsd_fit(c->joint->ch.jsd)) / JBM_SURE_WIDTH)) : 0.0f;
}

static void select_current(Jbm *m, int last)
{
    Bcm *b = m->b;
    Channel *best = NULL;
    float top = 0.0f, x;
    int i;
    if (b->currentChannel && b->currentChannel->pinnedFlag) return;
    for (i = 0; i < b->nChannels; i++) {
        Channel *c = b->channels[i];
        if (!c->msgA->count || (!jbm_is_decoding(c) && !last) || c->joint->ch.proof < JBM_PROOF) continue;
        x = merit(c);
        if (!best || x > top) { best = c; top = x; }
    }
    if (!best || best == b->currentChannel) return;
    if (!b->currentChannel || last || top > JBM_SWITCH * merit(b->currentChannel)) bcm_set_current(b, best);
}

/* the powers in which signals are looked for: without the keying of those that are known, which would hide the weaker ones
 * beside them */
static void clear_view(const Jbm *m, const float *bins, float *restrict p)
{
    const Bcm *b = m->b;
    float x[N_BINS], most[N_BINS];
    int i, k, q;
    for (i = 0; i < b->nChannels; i++) {
        const Jch *ch = &b->channels[i]->joint->ch;
        const double at = jch_bin(ch);
        if (ch->proof < JBM_CLEAR) continue;
        memcpy(x, p, sizeof x);
        memcpy(most, p, sizeof most);
        jch_beside(ch, bins, x);
        for (k = (int)at - JBM_NEAR; k <= (int)at + JBM_NEAR + 1; k++)
            if (k >= 0 && k < N_BINS && fabs(k - at) < JBM_NEAR) most[k] = 0.0f;       /* these bins stay as they are */
        for (q = 0; q < b->nChannels; q++)
            for (k = b->channels[q]->bin - JBM_NEAR; k <= b->channels[q]->bin + JBM_NEAR && q != i; k++)
                if (k >= 0 && k < N_BINS) most[k] = 0.0f;
        for (k = 0; k < N_BINS && JCH_FAR < N_BINS; k++) if (fabs(k - at) > JCH_FAR) most[k] = 0.0f;
        for (k = 0; k < N_BINS; k++) p[k] = x[k] < most[k] ? x[k] : p[k];      /* more: it has brought in another from the other side */
    }
}

static int by_bin(const void *x, const void *y)
{
    const Channel *a = *(Channel *const *)x, *c = *(Channel *const *)y;
    return a->bin - c->bin;
}

/* another input after jbm_finish: only what the host has pinned stays, with a new decoder */
static void begin_again(Jbm *m)
{
    Bcm *b = m->b;
    int i, bin = -1;
    if (b->currentChannel && b->currentChannel->pinnedFlag) bin = b->currentChannel->bin;
    for (i = b->nChannels - 1; i >= 0; i--) bcm_remove_channel(b, i);
    b->frameCount = 0;
    memset(m->fast, 0, sizeof m->fast);
    memset(m->slow, 0, sizeof m->slow);
    m->peak = 0.0f;
    memset(m->again, 0, sizeof m->again);
    memset(m->read, 0, sizeof m->read);
    memset(m->seen, 0, sizeof m->seen);
    memset(&m->band, 0, sizeof m->band);
    m->ended = 0;
    if (bin >= 0) {
        Channel *c = jbm_new_channel(m, bin);
        c->pinnedFlag = 1;
        bcm_set_current(b, c);
    }
}

/* how many hypotheses a channel may hold however unlikely they are. Of what is not Morse they would only make more words */
static int few_of(const Jbm *m, const Channel *c)
{
    return m->b->frameCount - c->joint->from <= JBM_CLEAR_NEW || jbm_sure(c) >= JBM_CLEAR_SURE ? m->few : 0;
}

/* the time a frame takes goes with the hypotheses held. A clear signal needs few, one near the noise all it can get, and so do
 * speech and data, which no hypothesis fits: if there are too many of these for the effort, they share it. This finds the
 * share of each, so that the channels of these n, none taking more than it wants, take as much together as there is. Clear
 * signals want a few more than they need, but only as many as there is a part of the effort for */
static float fair_share(Jbm **ms, int n, float left, int *few)
{
    const float spare = JBM_CLEAR_PART * left;
    float parts = 0.0f, clear = 0.0f;
    int e, i, more;
    for (e = 0; e < n; e++)
        for (i = 0; i < ms[e]->b->nChannels; i++) {
            const Channel *c = ms[e]->b->channels[i];
            JbmChannel *j = c->joint;
            int behind = ms[e]->b->frameCount - c->nextFrame + 1;
            j->steps = behind > JBM_BATCH ? JBM_BATCH : behind < 1 ? 1 : behind;
            j->part = ms[e]->b->frameCount - j->from > JBM_UNLIKELY_FROM && jbm_sure(c) < JBM_UNLIKELY ? JBM_UNLIKELY_PART : 1.0f;
            j->wants = (float)jsd_wants(j->ch.jsd);
            if (j->wants < (float)few_of(ms[e], c)) j->wants = (float)few_of(ms[e], c);
            j->wants /= j->part;
            j->content = 0;
            parts += j->part * (float)j->steps;
        }
    do {                                                       /* what some do not want, the others get */
        for (e = more = 0; e < n; e++)
            for (i = 0; i < ms[e]->b->nChannels; i++) {
                JbmChannel *j = ms[e]->b->channels[i]->joint;
                if (j->content || j->wants * parts > left) continue;
                left -= j->wants * j->part * (float)j->steps;
                parts -= j->part * (float)j->steps;
                if (few_of(ms[e], ms[e]->b->channels[i])) clear += (float)j->steps;
                j->content = more = 1;
            }
    } while (more);
    *few = clear * JSD_FEW > spare ? (int)(spare / clear) : JSD_FEW;
    return parts > 0.01f ? left / parts : (float)JSD_MOST;
}

static void share_effort(Jbm *m)
{
    int i, few;
    float each = fair_share(&m, 1, (float)m->effort, &few);
    for (i = 0; i < m->b->nChannels; i++) {
        JbmChannel *j = m->b->channels[i]->joint;
        float all = each * j->part * (float)j->steps, wants = j->wants * j->part;
        const int most = few_of(m, m->b->channels[i]);
        if (j->content) { jsd_effort(j->ch.jsd, JSD_MOST, most); continue; }
        while (j->steps > JBM_BATCH_LEAST && wants * (float)j->steps > all) j->steps--;    /* one behind rather stays behind longer */
        jsd_effort(j->ch.jsd, (int)(all / (float)j->steps), most);
    }
    if (!m->given) m->few = few;                               /* from the next frame on */
}

void jbm_share_effort(Jbm **ms, int n, int hypotheses)
{
    int e, i, few;
    float each = fair_share(ms, n, (float)hypotheses, &few);
    for (e = 0; e < n; e++) {
        float sum = JBM_EFFORT_NEW;
        for (i = 0; i < ms[e]->b->nChannels; i++) {
            const JbmChannel *j = ms[e]->b->channels[i]->joint;
            sum += (j->content ? j->wants : each) * j->part * (float)j->steps;
        }
        ms[e]->effort = (int)sum;
        ms[e]->few = few;
        ms[e]->given = 1;
    }
}

void jbm_effort(Jbm *m, int hypotheses)
{
    m->effort = hypotheses > 0 ? hypotheses : VAIL_EFFORT;
    m->given = 0;
}

void jbm_on_frame(Jbm *m, const float *bins, float outside)
{
    Bcm *b = m->b;
    int f, i;
    float p[N_BINS], view[N_BINS], n, quiet, af, as;
    float *restrict fast = m->fast, *restrict slow = m->slow;
    if (m->ended) begin_again(m);
    f = ++b->frameCount & (JBM_HISTORY - 1);
    n = 1.0f / (float)b->frameCount;
    memcpy(m->bins[f], bins, sizeof m->bins[f]);
    powers(m->bins[f], p);
    m->crash[f] = jch_band(&m->band, p);
    m->peak -= JBM_PEAK_STEP * m->peak;
    for (i = 0; i < JBM_LO - JBM_NEAR; i++) if (p[i] > outside) outside = p[i];
    for (i = JBM_HI + JBM_NEAR + 1; i < N_BINS; i++) if (p[i] > outside) outside = p[i];
    if (filt_highest(p, N_BINS) > m->peak) m->peak = filt_highest(p, N_BINS);
    if (outside > m->peak) m->peak = outside;
    m->out[f] = outside;
    m->least = m->peak * JBM_RANGE > VAIL_TUNE_POWER_FLOOR ? m->peak * JBM_RANGE : VAIL_TUNE_POWER_FLOOR;
    m->floor[f] = m->least;
    quiet = 1.0f / m->crash[f];
    track_low(m, p);
    memcpy(view, p, sizeof view);
    clear_view(m, bins, view);
    af = n > JBM_FAST ? n : JBM_FAST;
    as = n > JBM_SLOW ? n : JBM_SLOW;
    for (i = 0; i < N_BINS; i++) {
        fast[i] += af * (view[i] * quiet - fast[i]);
        slow[i] += as * (view[i] * quiet - slow[i]);
    }
    remove_ended(b);
    if (b->frameCount % JBM_TEND_EVERY == 0) {
        tend(m);
        remove_ended(b);
        for (i = 0; i < b->nChannels && b->nChannels > 1; i++) set_near(m, b->channels[i]);
    }
    if (b->frameCount % JBM_SCAN_EVERY == 0) find_signals(m);
    if (!b->nChannels) { jsd_shared_free(m->shared); m->shared = NULL; }
    share_effort(m);
    for (i = 0; i < b->nChannels; i++) feed(m, b->channels[i], b->channels[i]->joint->steps);
    select_current(m, 0);
    if (b->frameCount % JBM_TEND_EVERY == 0 && b->nChannels > 1) qsort(b->channels, (size_t)b->nChannels, sizeof(Channel *), by_bin);
}

void jbm_finish(Jbm *m, int tail)
{
    Bcm *b = m->b;
    int i;
    if (m->ended || !b->frameCount) return;
    m->ended = 1;
    if (tail > b->frameCount) tail = b->frameCount;
    find_signals(m);
    for (i = 0; i < b->nChannels; i++) {
        Channel *c = b->channels[i];
        do {
            while (c->nextFrame <= b->frameCount) feed(m, c, JBM_HISTORY);
            jch_finish(&c->joint->ch, tail);
            take_text(m, c, 1);
        } while (c->nextFrame <= b->frameCount);               /* it has started over, which it does at most JBM_OVERS times */
    }
    select_current(m, 1);
}
