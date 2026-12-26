/* SPDX-License-Identifier: GPL-3.0-or-later */
/* FE — spectrum front end (02-frontend-spectrum.md). */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "vail_internal.h"

/* The transform is a real one of FE_FFT_SIZE points: a complex radix-2 FFT of half as many, two of its stages at a time, and the usual
 * split step. Its loops have as many turns as the compiler can see, for it to do several at once. */
#define HALF (FE_FFT_SIZE / 2)

/* twiddle factors, shared by every instance: built by vail_fe_new and API_New, only read after (vail.h on threads) */
static int ready = 0;
static double cosT[HALF], sinT[HALF];                /* [h + k]: cos and -sin of pi k / h, for the stage that joins two times h points */
static double cosS[2][HALF / 2], sinS[2][HALF / 2];  /* those of the split step: for the bins 1 + i, and HALF - 1 - i */
static uint8_t reversed[HALF / 4];                   /* bit reversal of the 128 groups of 4 */

void fe_init_tables(void)
{
    int i, h, b;
    if (ready) return;
    for (h = 1; h < HALF; h *= 2)
        for (i = 0; i < h; i++) {
            const int k = i * (HALF / h);
            cosT[h + i] = cos(FE_TWO_PI * k / FE_FFT_SIZE);
            sinT[h + i] = -sin(FE_TWO_PI * k / FE_FFT_SIZE);
        }
    for (i = 0; i < HALF / 2; i++)
        for (h = 0; h < 2; h++) {
            const int k = h ? HALF - 1 - i : 1 + i;
            cosS[h][i] = cos(FE_TWO_PI * k / FE_FFT_SIZE);
            sinS[h][i] = sin(FE_TWO_PI * k / FE_FFT_SIZE);
        }
    for (i = 0; i < HALF / 4; i++)
        for (b = 1; b < HALF / 4; b *= 2) reversed[i] = (uint8_t)(reversed[i] << 1 | (i & b ? 1 : 0));
    ready = 1;
}

/* two stages, which join four times h points */
static inline void join(double *re, double *im, const int h)
{
    const double *c1 = cosT + h, *s1 = sinT + h, *c2 = cosT + 2 * h, *s2 = sinT + 2 * h, *c3 = cosT + 3 * h, *s3 = sinT + 3 * h;
    int i, k;
    for (i = 0; i < HALF; i += 4 * h) {
        double *restrict r0 = re + i, *restrict r1 = r0 + h, *restrict r2 = r1 + h, *restrict r3 = r2 + h;
        double *restrict i0 = im + i, *restrict i1 = i0 + h, *restrict i2 = i1 + h, *restrict i3 = i2 + h;
        for (k = 0; k < h; k++) {
            const double ar = r1[k] * c1[k] - i1[k] * s1[k], ai = r1[k] * s1[k] + i1[k] * c1[k];
            const double br = r3[k] * c1[k] - i3[k] * s1[k], bi = r3[k] * s1[k] + i3[k] * c1[k];
            const double x0 = r0[k] + ar, y0 = i0[k] + ai, x1 = r0[k] - ar, y1 = i0[k] - ai;
            const double x2 = r2[k] + br, y2 = i2[k] + bi, x3 = r2[k] - br, y3 = i2[k] - bi;
            const double cr = x2 * c2[k] - y2 * s2[k], ci = x2 * s2[k] + y2 * c2[k];
            const double dr = x3 * c3[k] - y3 * s3[k], di = x3 * s3[k] + y3 * c3[k];
            r0[k] = x0 + cr; i0[k] = y0 + ci; r2[k] = x0 - cr; i2[k] = y0 - ci;
            r1[k] = x1 + dr; i1[k] = y1 + di; r3[k] = x1 - dr; i3[k] = y1 - di;
        }
    }
}

/* non-normalised, written back as interleaved re/im (02 §4.3); in place of the imaginary part of bin 0 there is bin HALF */
static void real_fft_inplace(float *x)
{
    enum { BLOCK = 8 };
    double re[HALF], im[HALF];
    const double c = cosT[3], s = sinT[3];
    int i, j;

    for (i = 0; i < HALF / 4; i++) {                 /* the first two stages, from every fourth point on */
        const float *p0 = x + 2 * i, *p1 = p0 + HALF, *p2 = p0 + HALF / 2, *p3 = p1 + HALF / 2;
        const double ar = (double)p0[0] + p1[0], ai = (double)p0[1] + p1[1], br = (double)p0[0] - p1[0], bi = (double)p0[1] - p1[1];
        const double cr = (double)p2[0] + p3[0], ci = (double)p2[1] + p3[1], dr = (double)p2[0] - p3[0], di = (double)p2[1] - p3[1];
        const double tr = dr * c - di * s, ti = dr * s + di * c;
        double *r = re + 4 * reversed[i], *m = im + 4 * reversed[i];
        r[0] = ar + cr; m[0] = ai + ci; r[2] = ar - cr; m[2] = ai - ci;
        r[1] = br + tr; m[1] = bi + ti; r[3] = br - tr; m[3] = bi - ti;
    }
    join(re, im, 4);
    join(re, im, 16);
    join(re, im, 64);
    {
        double *restrict r0 = re, *restrict r1 = re + HALF / 2, *restrict i0 = im, *restrict i1 = im + HALF / 2;
        const double *cs = cosT + HALF / 2, *sn = sinT + HALF / 2;
        for (i = 0; i < HALF / 2; i++) {
            const double tr = r1[i] * cs[i] - i1[i] * sn[i], ti = r1[i] * sn[i] + i1[i] * cs[i];
            r1[i] = r0[i] - tr; i1[i] = i0[i] - ti;
            r0[i] += tr; i0[i] += ti;
        }
    }
    /* split: X[k] = (Z[k] + conj Z[m-k])/2 - i e^{-2πik/n} (Z[k] - conj Z[m-k])/2, and X[m-k] from the same two */
    x[0] = (float)(re[0] + im[0]);
    x[1] = (float)(re[0] - im[0]);                   /* folded bin Re(512), outside the retained range */
    for (i = 0; i < HALF / 2; i += BLOCK) {
        const double *ar = re + 1 + i, *ai = im + 1 + i, *c0 = cosS[0] + i, *s0 = sinS[0] + i, *c1 = cosS[1] + i, *s1 = sinS[1] + i;
        double br[BLOCK], bi[BLOCK];
        float kr[BLOCK], ki[BLOCK], mr[BLOCK], mi[BLOCK];
        for (j = 0; j < BLOCK; j++) { br[j] = re[HALF - 1 - i - j]; bi[j] = im[HALF - 1 - i - j]; }
        for (j = 0; j < BLOCK; j++) {
            const double er = 0.5 * (ar[j] + br[j]), ei = 0.5 * (ai[j] - bi[j]), dr = 0.5 * (ar[j] - br[j]), di = 0.5 * (ai[j] + bi[j]);
            kr[j] = (float)(er + (di * c0[j] - dr * s0[j])); ki[j] = (float)(ei - (dr * c0[j] + di * s0[j]));
            mr[j] = (float)(er + (dr * s1[j] + di * c1[j])); mi[j] = (float)(-ei - (di * s1[j] - dr * c1[j]));
        }
        for (j = 0; j < BLOCK; j++) {
            x[2 * (1 + i + j)] = kr[j]; x[2 * (1 + i + j) + 1] = ki[j];
            x[2 * (HALF - 1 - i - j)] = mr[j]; x[2 * (HALF - 1 - i - j) + 1] = mi[j];
        }
    }
}

vail_fe *vail_fe_new(void)
{
    vail_fe *fe = calloc(1, sizeof *fe);
    int i;
    if (!fe) return NULL;
    fe_init_tables();
    fe->window[FE_WINDOW_CENTER] = 1.0f;             /* 02 §4.1 */
    fe->window[0] = 0.0f;
    for (i = 1; i < FE_FFT_SIZE / 2; i++) {
        double x = FE_TWO_PI * i / FE_FFT_SIZE;
        double w = 0.42 - 0.5 * cos(x) + 0.08 * cos(2 * x);
        double d = FE_TWO_PI * FE_WINDOW_CUTOFF * (i - FE_WINDOW_CENTER);
        double s = (d == 0.0) ? 1.0 : sin(d) / d;
        fe->window[i] = (float)(w * s);
        fe->window[FE_FFT_SIZE - i] = (float)(w * s);
    }
    return fe;
}

void vail_fe_free(vail_fe *fe) { free(fe); }

const float *vail_fe_process(vail_fe *fe, const int16_t *samples)
{
    int n, j;
    memmove(fe->frameBuf, fe->frameBuf + FE_HOP_SAMPLES,
            (FE_FFT_SIZE - FE_HOP_SAMPLES) * sizeof(float));
    for (n = 0; n < FE_HOP_SAMPLES; n++)
        fe->frameBuf[FE_FFT_SIZE - FE_HOP_SAMPLES + n] = (float)(samples[n] * FE_SAMPLE_SCALE);
    for (n = 0; n < FE_FFT_SIZE; n++)
        fe->work[n] = fe->frameBuf[n] * fe->window[n];
    real_fft_inplace(fe->work);
    for (j = 0; j < FE_N_BINS; j++) {
        int k = FE_BIN_FIRST + j;
        double re = fe->work[2 * k], im = fe->work[2 * k + 1];
        double p = (re * re + im * im) * FE_POWER_SCALE;
        /* the window's centre is sample 512 of the FFT: with this sign every bin has the carrier's phase at that sample */
        double g = (k & 1) ? -sqrt(FE_POWER_SCALE) : sqrt(FE_POWER_SCALE);
        fe->out[j] = isfinite(p) ? (float)p : 0.0f;
        fe->cpx[2 * j] = (float)(re * g);
        fe->cpx[2 * j + 1] = (float)(im * g);
    }
    fe->outside = 0.0f;
    for (n = 1; n < FE_BIN_FIRST + FE_N_BINS + VAIL_OUTSIDE_BINS; n++) {
        const float p = fe->work[2 * n] * fe->work[2 * n] + fe->work[2 * n + 1] * fe->work[2 * n + 1];
        if (n == FE_BIN_FIRST) n += FE_N_BINS - 1;
        else if (p > fe->outside) fe->outside = p;
    }
    fe->outside = (float)(fe->outside * FE_POWER_SCALE);
    return fe->out;
}

const float *vail_fe_bins(const vail_fe *fe) { return fe->cpx; }
float vail_fe_outside(const vail_fe *fe) { return fe->outside; }
