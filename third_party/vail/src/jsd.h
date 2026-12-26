/* SPDX-License-Identifier: GPL-3.0-or-later */
/* JSD — joint sequence decoder: one search over text, speed, element timing and the carrier's amplitude, phase and
 * frequency (docs/joint-decoder.md).
 *
 * Input is one complex baseband sample of the channel per step (key down: a slowly varying complex amplitude; key up:
 * noise only) with the noise power of that sample. Every hypothesis is a path through the code trie that carries its own
 * dot length, dash and gap ratios, timing jitter and carrier estimate, all learned from the elements on its own path, so
 * there is no separate phase in which the speed is acquired. */
#ifndef VAIL_JSD_H
#define VAIL_JSD_H

#include <stdint.h>

/* what a character of the text is followed by, as far as is known: nothing yet, another character, a space, or the end of
 * the transmission */
enum { JSD_OPEN, JSD_LETTER, JSD_WORD, JSD_OVER };

typedef struct {
    int32_t step;                   /* the step its code ended */
    int16_t chr;                    /* index into the code table */
    uint8_t after;                  /* JSD_OPEN .. */
    float margin;                   /* nats by which this text is better than the best one without this character */
} JsdChar;

typedef struct Jsd Jsd;
typedef struct JsdShared JsdShared; /* working memory and the language model's states: one for all the decoders of an engine,
                                     * which take turns */

void jsd_init_tables(void);
JsdShared *jsd_shared_new(void);
void jsd_shared_free(JsdShared *s);     /* after its decoders */
Jsd *jsd_new(JsdShared *s);
void jsd_free(Jsd *d);
void jsd_reset(Jsd *d);
/* one step: baseband sample, its noise power (E|n|^2), and the typical key-down power near this step */
void jsd_step(Jsd *d, float re, float im, float noise, float level);
/* the input has ended: chooses the text of the recording as it stands, a code that its end cut short left out */
void jsd_finish(Jsd *d);
void jsd_set_rotation(Jsd *d, float w);               /* expected carrier offset, rad per step */
void jsd_set_hum(Jsd *d, float cost);                 /* what it costs, in nats, that a pause is louder than its noise power says */
/* the best hypothesis' text: its last characters, at most cap, oldest first; returns how many. Margins only if asked for */
int jsd_read(Jsd *d, JsdChar *out, int cap, int margins);
int32_t jsd_now(const Jsd *d);                        /* the steps so far */
double jsd_evidence(const Jsd *d);                    /* its log likelihood ratio against "no signal" */
float jsd_fit(const Jsd *d);                          /* its timing's and text's, against segments of any length */
/* how sure it is, from the timing and the text of the last 10 s, that it is Morse and no other keying: about 0 where one is as
 * likely as the other */
float jsd_sure(const Jsd *d);
float jsd_dot(const Jsd *d);                          /* the sender's dot length in steps, 0 if there is none yet */
float jsd_wpm(const Jsd *d);
float jsd_power(const Jsd *d);                        /* the sender's key-down power, 0 if there is none yet */
int jsd_sending(const Jsd *d);                        /* whether a transmission is going on */
#define JSD_MOST 1000000                              /* no limit but its own */
int jsd_active(const Jsd *d);                         /* hypotheses held, on which its time depends */
int jsd_wants(const Jsd *d);                          /* and how many it would hold, as far as is known */
#ifndef JSD_FEW
#define JSD_FEW  150
#endif
/* it is to hold at most so many. Of a clear signal few are likely enough to be kept, and then there is room for others, up to few with
 * these: JSD_FEW is as good as more */
void jsd_effort(Jsd *d, int most, int few);
#ifdef JSD_LAB
extern int jsd_force[1024], jsd_nforce;               /* decode this sequence of codes only (spaces are free) */
void jsd_dump(const Jsd *d, void *file);
#endif

#endif
