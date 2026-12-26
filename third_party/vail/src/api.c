/* SPDX-License-Identifier: GPL-3.0-or-later */
/* API — host interface (09-host-interface.md) and host-side message assembly (08 §4.2–§4.6). */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "vail_internal.h"
#include "jbm.h"

#define API_PITCH_ORIGIN_HZ   200
#define API_PITCH_BIN_HZ      7.8125
#define API_PITCH_BIN_MIN     10
#define API_PITCH_BIN_MAX     (N_BINS - 11)
#define API_PITCH_LOCK_RADIUS 10
#define API_SYNTH_NEWLINE     10
#define API_SYNTH_MARK        62
#ifndef API_TUNE_EXACT_DELETE
#define API_TUNE_EXACT_DELETE 1   /* tuning E7 (12-open-items.md §E) */
#endif

struct vail_api {
    Bcm bcm;
    Jbm *joint;                    /* the joint decoder's band manager, once there has been an API_FeedBins */
    double firstHz, binHz;         /* API_BinGrid; binHz 0: the front end's */
    int effort;                    /* API_Effort */
    vail_char *list; int listCount, listCap;
    int deleteCount, pending, mode;
    int lastCurrentId;
    int channelChanged;
};

const char *vail_version(void) { return VAIL_VERSION; }

/* every table that instances share, so that none is built later while another instance may be running (vail.h); 0: there is no memory
 * for them */
static int init_tables(void)
{
    fe_init_tables();
    env_init_tables();
    sta_init_tables();
    spd_init_tables();
    cvd_init_tables();
    wrd_init_tables();
    return sig_init_tables() && jbm_init_tables();
}

vail_api *API_New(void)
{
    vail_api *h;
    if (!init_tables()) return NULL;
    h = calloc(1, sizeof *h);
    if (!h) return NULL;
    bcm_init(&h->bcm);
    return h;
}

void API_Free(vail_api *h)
{
    if (!h) return;
    bcm_free(&h->bcm);
    jbm_free(h->joint);
    free(h->list);
    free(h);
}

static void list_add(vail_api *h, uint8_t ch, int32_t wordType, uint8_t lowSnr, float confidence)
{
    if (h->listCount == h->listCap) {
        h->listCap = h->listCap ? h->listCap * 2 : 64;
        h->list = realloc(h->list, (size_t)h->listCap * sizeof(vail_char));
    }
    h->list[h->listCount].ch = ch;
    h->list[h->listCount].wordType = wordType;
    h->list[h->listCount].lowSnr = lowSnr;
    h->list[h->listCount].confidence = confidence;
    h->listCount++;
}

static void append_emitted(vail_api *h, const Char *recs, int n)     /* 08 §4.3 */
{
    int base = h->listCount, i;
    for (i = 0; i < n; i++) {
        list_add(h, recs[i].charCode, recs[i].wordType, recs[i].lowSnr, recs[i].confidence);
        if (recs[i].wordEnd == WE_SHORT) list_add(h, ' ', WT_GENERIC, 0, CHAR_CONF_MAX);
        else if (recs[i].wordEnd == WE_LONG) {
            list_add(h, ' ', WT_GENERIC, 0, CHAR_CONF_MAX);
            list_add(h, ' ', WT_GENERIC, 0, CHAR_CONF_MAX);
        }
    }
    h->pending += h->listCount - base;
}

/* what the frame changed, for the host */
static int collect(vail_api *h)
{
    Channel *cur;
    int i;
    h->deleteCount = 0;                                    /* FrameReset (08 §4.6) */
    h->listCount = 0;
    cur = h->bcm.currentChannel;
    if ((cur ? cur->id : 0) != h->lastCurrentId) {
        if (h->lastCurrentId != 0 && cur) {
            list_add(h, API_SYNTH_NEWLINE, WT_GENERIC, 0, CHAR_CONF_MAX);
            list_add(h, API_SYNTH_MARK, WT_GENERIC, 0, CHAR_CONF_MAX);
        }
        h->pending = 0;                                    /* OnChannelChanged */
        h->channelChanged = 1;
        h->lastCurrentId = cur ? cur->id : 0;
    }
    if (cur) {
        Msg *m = cur->msgA;
        if (h->channelChanged) {                           /* SelectEmitted (08 §4.2) */
            Char tmp[MSG_CAPACITY];
            int n = msg_chars_since(m, m->lastIdxE, tmp);
            append_emitted(h, tmp, n);
            if (n > 0) m->lastIdxE = tmp[n - 1].elementOrdinal;
            h->channelChanged = 0;
        } else {
            if (h->mode && cur->frameReplaced > 0) {       /* RecomputeDelete (08 §4.4) */
                int d = API_TUNE_EXACT_DELETE ? cur->frameDelete : cur->frameReplaced + 1;
                if (!API_TUNE_EXACT_DELETE) append_emitted(h, cur->frameNew, cur->frameNewCount);
                if (d > h->pending) d = h->pending;
                h->deleteCount = d;
                h->pending -= d;
                if (!API_TUNE_EXACT_DELETE) cur->frameNewCount = 0;
            }
            if (cur->frameNewCount > 0) {
                append_emitted(h, cur->frameNew, cur->frameNewCount);
                m->lastIdxE = cur->frameNew[cur->frameNewCount - 1].elementOrdinal;
            }
        }
    }
    for (i = 0; i < h->bcm.nChannels; i++) {
        Channel *ch = h->bcm.channels[i];
        ch->frameNewCount = 0;
        ch->frameReplaced = 0;
        ch->frameDelete = 0;
    }
    return API_State(h);
}

int API_Feed(vail_api *h, float *s)                        /* 09 §2.3 */
{
    int i;
    if (h->joint) return API_State(h);
    for (i = 0; i < N_BINS; i++)
        if (!isfinite(s[i])) s[i] = 0.0f;
    bcm_on_frame(&h->bcm, s);
    return collect(h);
}

int API_FeedBins(vail_api *h, const float *bins, float outside)
{
    float x[2 * N_BINS];
    int i;
    if (!h->joint && h->bcm.frameCount > 0) {                  /* it has been fed with powers */
        for (i = 0; i < N_BINS; i++) x[i] = bins[2 * i] * bins[2 * i] + bins[2 * i + 1] * bins[2 * i + 1];
        return API_Feed(h, x);
    }
    if (!h->joint) {
        h->joint = jbm_new(&h->bcm);
        if (h->binHz > 0.0) jbm_set_grid(h->joint, h->firstHz, h->binHz);
        jbm_effort(h->joint, h->effort);
    }
    for (i = 0; i < 2 * N_BINS; i++) x[i] = isfinite(bins[i]) ? bins[i] : 0.0f;
    jbm_on_frame(h->joint, x, isfinite(outside) ? outside : 0.0f);
    return collect(h);
}

void API_BinGrid(vail_api *h, double firstHz, double binHz)
{
    if (h->bcm.frameCount > 0 || !(binHz > 0.0)) return;
    h->firstHz = firstHz;
    h->binHz = binHz;
}

void API_Effort(vail_api *h, int hypotheses)
{
    h->effort = hypotheses;
    if (h->joint) jbm_effort(h->joint, hypotheses);
}

void vail_share_effort(vail_api **h, int n, int hypotheses)
{
    Jbm **some = n > 0 ? malloc((size_t)n * sizeof *some) : NULL;
    int i, k = 0;
    if (!some) return;
    for (i = 0; i < n; i++) if (h[i] && h[i]->joint) some[k++] = h[i]->joint;
    jbm_share_effort(some, k, hypotheses);
    free(some);
}

int API_Flush(vail_api *h, int silent)
{
    if (!h->joint) return API_State(h);
    jbm_finish(h->joint, silent < 0 ? 0 : silent);
    return collect(h);
}

static int channel_state(const Channel *c)
{
    int decoding = c->joint ? jbm_is_decoding(c) : bcm_is_decoding(c);
    if (c->pinnedFlag) return decoding ? API_STATE_LOCKED_DECODING : API_STATE_LOCKED_PAUSE;
    return decoding ? API_STATE_DECODING : API_STATE_PAUSE;
}

static int channel_snr(const Channel *c)
{
    double x;
    if (c->joint) return jbm_snr(c);
    x = c->pipeline->env.envMeanSquare;
    if (x < 1.0) x = 1.0;
    return (int)nearbyint(10.0 * log10(x)) - 10;
}

static int channel_wpm(const Channel *c)
{
    return (int)nearbyint(c->joint ? jbm_wpm(c) : sta_speed(&c->pipeline->sta));
}

int API_State(const vail_api *h)                           /* 09 §2.4 */
{
    const Channel *c = h->bcm.currentChannel;
    return c ? channel_state(c) : API_STATE_NONE;
}

static int host_pitch(int bin) { return API_PITCH_ORIGIN_HZ + (int)nearbyint(bin * API_PITCH_BIN_HZ); }

/* a joint channel goes on looking for its carrier when the sender has stopped, and finds it in the noise. It is where its last
 * character was sent, until there is something new */
static int pitch_of(const Channel *c)
{
    const Msg *m = c->msgA;
    return host_pitch(c->joint && m->count > 0 && !jbm_sending(c) ? m->chars[m->count - 1].bin : c->bin);
}

int API_Pitch(const vail_api *h)
{
    const Channel *c = h->bcm.currentChannel;
    if (!c) return API_NOT_AVAILABLE;
    return pitch_of(c);
}

void API_PitchLock(vail_api *h, int hz)                    /* 09 §2.6 */
{
    Bcm *b = &h->bcm;
    Channel *c = b->currentChannel;
    int bin = (int)nearbyint((hz - API_PITCH_ORIGIN_HZ) / API_PITCH_BIN_HZ);
    if (bin < API_PITCH_BIN_MIN) bin = API_PITCH_BIN_MIN;
    if (bin > API_PITCH_BIN_MAX) bin = API_PITCH_BIN_MAX;
    if (!c || !c->pinnedFlag) {
        Channel *best = NULL;
        int bestD = API_PITCH_LOCK_RADIUS + 1, i;
        for (i = 0; i < b->nChannels; i++) {
            int d = abs(b->channels[i]->bin - bin);
            if (b->channels[i]->state != CH_STATE_DEAD && d < bestD) { bestD = d; best = b->channels[i]; }
        }
        if (!best) best = h->joint ? jbm_new_channel(h->joint, bin) : bcm_new_channel(b, bin);
        bcm_set_current(b, best);
        best->pinnedFlag = 1;
    } else {
        c->pinnedFlag = 0;
    }
}

int API_Snr(const vail_api *h)                             /* 09 §2.7 */
{
    const Channel *c = h->bcm.currentChannel;
    return c ? channel_snr(c) : API_NOT_AVAILABLE;
}

int API_Wpm(const vail_api *h)                             /* 09 §2.8 */
{
    const Channel *c = h->bcm.currentChannel;
    return c ? channel_wpm(c) : API_NOT_AVAILABLE;
}

int API_ChannelCount(const vail_api *h)                    /* 09 §2.9 */
{
    int i, n = 0;
    if (!h->bcm.currentChannel) return API_NOT_AVAILABLE;
    for (i = 0; i < h->bcm.nChannels; i++) {
        const Channel *c = h->bcm.channels[i];
        n += c->joint ? jbm_sending(c) : c->pipeline->signalPresent != 0;
    }
    return n;
}

int API_CharCount(const vail_api *h) { return h->listCount; }

vail_char API_CharAt(const vail_api *h, int i)
{
    vail_char none = { '?', 0, 0, CHAR_CONF_MAX };
    if (i < 0 || i >= h->listCount) return none;          /* host error (12-open-items C4) */
    return h->list[i];
}

int API_DeleteCount(const vail_api *h) { return h->mode ? h->deleteCount : 0; }
int API_ModeGet(const vail_api *h) { return h->mode & 1; }
void API_ModeSet(vail_api *h, int v) { h->mode = v != 0; }

int vail_current_text(const vail_api *h, char *buf, int cap)
{
    if (!h->bcm.currentChannel) { if (cap > 0) buf[0] = 0; return 0; }
    return msg_render(h->bcm.currentChannel->msgA, buf, cap);
}

int vail_channel_count_all(const vail_api *h) { return h->bcm.nChannels; }

int vail_channel_text(const vail_api *h, int idx, char *buf, int cap, int *pitchHz, int *id)
{
    const Channel *c;
    if (idx < 0 || idx >= h->bcm.nChannels) return -1;
    c = h->bcm.channels[idx];
    if (id) *id = c->id;
    if (pitchHz) *pitchHz = pitch_of(c);
    return msg_render(c->msgA, buf, cap);
}

/* The public word classes are WRD's own (vail.h); this does not compile if they part. */
#define API_SAME(a, b) ((int)(a) == (int)(b))
typedef char api_word_classes_match[(API_SAME(VAIL_WORD_GENERIC, WT_GENERIC) && API_SAME(VAIL_WORD_DICT, WT_DICT) &&
                                     API_SAME(VAIL_WORD_REPORT, WT_REPORT) && API_SAME(VAIL_WORD_PROSIGN, WT_PROSIGN) &&
                                     API_SAME(VAIL_WORD_QRL, WT_QRL) && API_SAME(VAIL_WORD_CALL, WT_CALL)) ? 1 : -1];

/* As msg_render writes the text, with the same condition to stop, so the records match its bytes for the same cap. */
int vail_channel_chars(const vail_api *h, int idx, vail_char *out, int cap)
{
    const Msg *m;
    int i, n = 0;
    if (idx < 0 || idx >= h->bcm.nChannels) return -1;
    m = h->bcm.channels[idx]->msgA;
    for (i = 0; i < m->count && n < cap - 3; i++) {
        const Char *c = &m->chars[i];
        int spaces = msg_rendered_len(c) - 1;
        out[n].ch = c->charCode;
        out[n].wordType = c->wordType;
        out[n].lowSnr = c->lowSnr;
        out[n].confidence = c->confidence;
        n++;
        for (; spaces > 0; spaces--, n++) {
            out[n].ch = ' ';
            out[n].wordType = WT_GENERIC;
            out[n].lowSnr = 0;
            out[n].confidence = CHAR_CONF_MAX;
        }
    }
    return n;
}

int vail_channel_places(const vail_api *h, int idx, vail_place *out, int cap)
{
    const Channel *c;
    int i, k, n = 0;
    if (idx < 0 || idx >= h->bcm.nChannels) return -1;
    c = h->bcm.channels[idx];
    for (i = 0; i < c->msgA->count && n < cap - 3; i++) {
        const Char *a = &c->msgA->chars[i];
        for (k = msg_rendered_len(a); k > 0; k--, n++) {
            out[n].frame = c->joint ? jbm_frame(c, a->elementOrdinal) : -1;
            out[n].pitchHz = c->joint ? host_pitch(a->bin) : -1;
        }
    }
    return n;
}

long vail_channel_dropped(const vail_api *h, int idx)
{
    if (idx < 0 || idx >= h->bcm.nChannels) return 0;
    return h->bcm.channels[idx]->msgA->dropped;
}

int vail_channel_confidence(const vail_api *h, int idx, float *evidence)
{
    const Channel *c;
    if (idx < 0 || idx >= h->bcm.nChannels) return 0;
    c = h->bcm.channels[idx];
    if (evidence) *evidence = c->joint ? jbm_sure(c) : SPD_TUNE_MORSE ? spd_morse_evidence(&c->pipeline->spd) : 0.0f;
    return 1;
}

int vail_channel_stats(const vail_api *h, int idx, int *snrDb, int *wpm, int *state)
{
    const Channel *c;
    if (idx < 0 || idx >= h->bcm.nChannels) return 0;
    c = h->bcm.channels[idx];
    if (snrDb) *snrDb = channel_snr(c);
    if (wpm) *wpm = channel_wpm(c);
    if (state) *state = channel_state(c);
    return 1;
}
