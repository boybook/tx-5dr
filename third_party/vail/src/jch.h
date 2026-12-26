/* SPDX-License-Identifier: GPL-3.0-or-later */
/* JCH — a channel's front end for the joint decoder (jsd.h): from the complex bins of a frame to one baseband sample per
 * frame with its noise and level, following the carrier (docs/joint-decoder.md). */
#ifndef VAIL_JCH_H
#define VAIL_JCH_H

#include "jsd.h"
#include "vail.h"

#define JCH_RING       256         /* frames kept; a power of two */
#ifndef JCH_LOOK
#define JCH_LOOK       40          /* frames of look-ahead: the decoder runs this far behind the input */
#endif
#define JCH_LEVEL_BACK 150         /* frames back that the level and the channel's own noise are taken from */
#define JCH_J          12          /* bins to each side that make the sample */
#define JCH_SAMPLE_HZ  94.1f       /* noise bandwidth of a sample */

typedef struct { float re, im; } JchCpx;
#define JCH_NEAR       6           /* neighbours a channel can deal with */
#define JCH_TURN       3           /* frames, 32 ms: a symbol of the slowest usual mode that is keyed by turning the phase over */
#define JCH_REACH      18.0        /* how far away, in bins, the filter can be shaped against one ... */
#ifndef JCH_FAR
#define JCH_FAR        128.0       /* ... and how far the clicks of its keying are looked for */
#endif
#define JCH_BEYOND     12.0        /* nothing of one that many bins away, nor of its keying, is in the samples */

typedef struct {
    double bin;                    /* the frequency the samples in the ring are turned to 0 Hz by, in bins from the first */
    double phase;                  /* its phase at the newest frame, rad */
    double firstBin, turn;         /* bins below the first one, and turns per frame per bin (the front end's) */
    long t;                        /* frames taken */
    JchCpx y[JCH_RING];            /* baseband samples */
    float p3[JCH_RING];            /* their power, over three frames */
    float nl[JCH_RING], nr[JCH_RING];  /* noise power of a sample from the bins below and above, each frame; -1: they do not tell */
    float crash[JCH_RING];         /* the band's factor in each frame, ... */
    float more[JCH_RING];          /* ... and that of what the neighbours leave in the sample */
    uint8_t lev[JCH_RING];         /* the samples' powers as steps of a logarithmic scale ... */
    int16_t hist[256];             /* ... and how many of the last JCH_LEVEL_BACK + JCH_LOOK are at each */
    int nh;
    int quarterAt, under;          /* the step that a quarter of them are below, how many are, ... */
    float quarter;                 /* ... and the power there */
    float line;                    /* carrier's offset from bin, rad per frame: smoothed estimate ... */
    float lineNow;                 /* ... and the last one from the spectrum */
    float slope;                   /* by which both change per frame */
    float other;                   /* one that is far from it, with which the line is sharper ... */
    int wins, looks, tried;        /* ... at so many looks in a row; looks in all, and which one is to be tried next */
    int quiet;                     /* frames without a carrier */
    float found;                   /* mean power of the signal it was made for; 0 once that has been heard */
    double foundBin;               /* and where that was */
    long turned;                   /* the frame at which another station was found to begin, on another pitch */
    double fine;                   /* phase taken off by the estimate so far */
    double energy, lastEv;         /* power of the marks read so far: the decoder's evidence times the noise it was weighed by */
    int nNear;                     /* signals beside this one, which are kept out: */
    double nearBin[JCH_NEAR];      /* where */
    float nearPower[JCH_NEAR];     /* and their mean power over the noise in a bin */
    float nearThrough[JCH_NEAR];   /* what is in a sample while its key is down, over its bin */
    uint8_t nearImage[JCH_NEAR];   /* whether there is nothing as far on its other side as this channel is on the one */
    int nBeyond;                   /* signals out of the filter's reach that may yet turn out to be noise: ... */
    double beyondBin[JCH_NEAR];    /* ... the bins near them do not tell the noise */
    int mirror;                    /* they are taken off by their mirror images, not by the filter */
    long nearFrom;                 /* the frame from which on they have been reckoned with, or the last of those that are in the samples */
    float noiseNow;                /* noise power of a sample, as the frames so far tell it ... */
    float least;                   /* ... and the least it is taken for */
    float narrow;                  /* how often the channel's own samples tell more noise than the bins beside it, 0 to 1 */
    JchCpx was[JCH_TURN];          /* the last samples, turned to 0 Hz; 0 for a weak one */
    JchCpx once, twice;            /* means of the turn between two strong ones JCH_TURN frames apart, and of twice that turn */
    float w[2 * JCH_J + 1];        /* the weights of the bins in a sample */
    float wNoise;                  /* and the noise it has if they were shaped against neighbours, over the usual */
    float z2;                      /* the last sample's power over its noise */
    float loud;                    /* energy gained per frame of sending, over about 2 s of it; wanes slowly in between */
    long sent;                     /* frames of sending */
    float proof;                   /* evidence gained over about the last 3 s, nats, ... */
    float late;                    /* ... and over the last half second of them */
    float snr;                     /* key-down power over the noise of a sample, as of the last transmission; 0 before any */
    Jsd *jsd;
} Jch;

/* what all channels share of a frame: how far the whole band is above its usual level, as in a crash of static */
typedef struct {
    float usual[VAIL_N_BINS];      /* each bin's usual power */
    long t;
} JchBand;
float jch_band(JchBand *b, const float *power);   /* the factor for this frame: 1, or more in a crash */

int jch_init_tables(void);          /* 0: there is no memory for it */
/* bin: the carrier, in bins from the first of a frame. firstBin: how many bins that one is above 0 Hz, and turn: how far a
 * signal turns in a frame for each bin it is above 0 Hz, in full turns (the front end's: 26 and 85 / 1024). found: the mean
 * power of the signal there, 0 if it is not known: until that is heard, one that is much weaker is not followed */
void jch_init(Jch *c, JsdShared *s, double bin, double firstBin, double turn, float found);
void jch_free(Jch *c);
/* bins: VAIL_N_BINS pairs re, im; power: their powers; crash: jch_band's factor; least: the least noise there can be in a bin */
void jch_frame(Jch *c, const float *bins, const float *power, float crash, float least);
/* the signals near this one from now on: n of them, at most JCH_NEAR, their places in bins and mean powers over the noise in
 * a bin; image: whether there is nothing as far on their other sides as this channel is on the one */
void jch_near(Jch *c, int n, const double *bin, const float *power, const uint8_t *image);
/* what seem to be signals, farther away: n of them, at most JCH_NEAR. Nothing of them is in this channel's samples, but the
 * noise is not to be taken from the bins near them */
void jch_beyond(Jch *c, int n, const double *bin);
/* the mean power that a signal whose own is power leaves in a bin that far away */
float jch_skirt(float power, double away);
/* the powers in the bins without this signal and its keying; that of its own bins stays as it is */
void jch_beside(const Jch *c, const float *bins, float *power);
/* there was no signal in the frames that came from .. to frames before the last one, which have not been decoded yet (from <
 * JCH_LOOK): what was heard is not to be taken for one */
void jch_silence(Jch *c, int from, int to);
/* the input has ended, and the last tail frames were silence added to bring its end to the middle of FE's window: decodes
 * what the look-ahead still holds, and closes the text (jsd_finish) */
void jch_finish(Jch *c, int tail);
double jch_bin(const Jch *c);
/* how far its phase is turned over from one symbol to the next, 0 to 1, as in PSK31. A keyed carrier's is not */
float jch_turning(const Jch *c);

#endif
