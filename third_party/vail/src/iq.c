/* SPDX-License-Identifier: GPL-3.0-or-later */
/* IQ — front end for complex baseband (an extension of FE, 02): the power spectrum of I + jQ at any sample rate, in FE's
 * bins, frames, window and scale, so that a host can cut it into slices of VAIL_N_BINS bins and give each to an engine.
 *
 * FE's window is a Blackman window times a sinc of cutoff FE_WINDOW_CUTOFF cycles per sample at 8000 Hz, over 1024
 * samples (128 ms), and its bins are 7.8125 Hz apart. Here the same window is laid over the same 128 ms at the input
 * rate, so the FFT has rate / 7.8125 points: what a bin sees of a signal, and the time correlation of its noise, which ENV's
 * likelihoods are scaled for, stay those of FE. The window is scaled to FE's sum, so a tone of amplitude a in I + jQ
 * gives the power that a real tone of amplitude 2a gives in FE, and noise of the same density per Hz the same level.
 * Where rate / 7.8125 is not a product of 2, 3 and 5 the nearest such size is used, and the bins are a little closer or
 * further apart. A frame is 10.625 ms of input, rounded to whole samples and the remainder carried, so the frames keep
 * time with FE's over any length of input. The bins as complex numbers have the phase a carrier has at the middle of the
 * window, had the frame been at its exact time: what the rounding shifts is turned back in each bin. */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "vail_internal.h"

#define IQ_FRAME_SECONDS ((double)FE_HOP_SAMPLES / FE_SAMPLE_RATE)
#define IQ_BIN_HZ        ((double)FE_SAMPLE_RATE / FE_FFT_SIZE)
#define IQ_MAX_STAGES    64

typedef struct { float re, im; } cpx;

typedef struct {
    int radix, m, stride;        /* this stage: n = radix * m points at this stride */
    cpx *tw;                     /* m x (radix - 1) twiddles, w^(p * j) for p < m, 1 <= j < radix */
} stage;

struct vail_iq {
    int n;                       /* FFT size = bins */
    double rate, binHz, hopExact;
    long long frames;            /* frames made so far */
    cpx *ring;                   /* the last n input samples, a ring */
    int ringPos;                 /* where the next sample goes, which is the oldest */
    float *window;
    cpx *a, *b;                  /* FFT work, n each */
    float *out;                  /* n powers, in order of frequency */
    float *bins;                 /* and the bins, re and im */
    stage stages[IQ_MAX_STAGES];
    int nStages;
};

/* the smallest 5-smooth number of the two nearest n, preferring n itself */
static int is_smooth(long v)
{
    static const int p[3] = { 2, 3, 5 };
    int i;
    if (v < 1) return 0;
    for (i = 0; i < 3; i++) while (v % p[i] == 0) v /= p[i];
    return v == 1;
}

static int nearest_smooth(double x)
{
    long lo = (long)floor(x), hi = lo + 1;
    if (lo < 1) lo = 1;
    for (;;) {
        int okLo = is_smooth(lo), okHi = is_smooth(hi);
        if (okLo && okHi) return (x - lo <= hi - x) ? (int)lo : (int)hi;
        if (okLo) return (int)lo;
        if (okHi) return (int)hi;
        if (lo > 1) lo--;
        hi++;
    }
}

static int plan(vail_iq *q)
{
    int n = q->n, stride = 1, s = 0;
    while (n > 1) {
        int r = (n % 4 == 0) ? 4 : (n % 2 == 0) ? 2 : (n % 3 == 0) ? 3 : 5;   /* n is a product of 2, 3 and 5 */
        int m, p, j;
        stage *st;
        if (s == IQ_MAX_STAGES) return 0;
        m = n / r;
        st = &q->stages[s++];
        st->radix = r;
        st->m = m;
        st->stride = stride;
        st->tw = malloc((size_t)m * (size_t)(r - 1) * sizeof(cpx));
        if (!st->tw) return 0;
        for (p = 0; p < m; p++)
            for (j = 1; j < r; j++) {
                double t = -FE_TWO_PI * (double)p * j / n;
                st->tw[p * (r - 1) + j - 1].re = (float)cos(t);
                st->tw[p * (r - 1) + j - 1].im = (float)sin(t);
            }
        stride *= r;
        n = m;
    }
    q->nStages = s;
    return 1;
}

/* One stage of a self-sorting (Stockham) decimation-in-frequency FFT: x holds radix * m groups of `stride` interleaved
 * transforms; y gets them with the radix-point DFTs done and twiddled. */
static void run_stage(const stage *st, const cpx *x, cpx *y)
{
    const int r = st->radix, m = st->m, s = st->stride;
    int p, qq;
    if (r == 4) {
        for (p = 0; p < m; p++) {
            const cpx w1 = st->tw[3 * p], w2 = st->tw[3 * p + 1], w3 = st->tw[3 * p + 2];
            const cpx *x0 = x + s * p, *x1 = x + s * (p + m), *x2 = x + s * (p + 2 * m), *x3 = x + s * (p + 3 * m);
            cpx *y0 = y + s * 4 * p, *y1 = y0 + s, *y2 = y0 + 2 * s, *y3 = y0 + 3 * s;
            for (qq = 0; qq < s; qq++) {
                float t0r = x0[qq].re + x2[qq].re, t0i = x0[qq].im + x2[qq].im;
                float t1r = x0[qq].re - x2[qq].re, t1i = x0[qq].im - x2[qq].im;
                float t2r = x1[qq].re + x3[qq].re, t2i = x1[qq].im + x3[qq].im;
                float t3r = x1[qq].re - x3[qq].re, t3i = x1[qq].im - x3[qq].im;
                float b1r = t1r + t3i, b1i = t1i - t3r;          /* t1 - j t3 */
                float b2r = t0r - t2r, b2i = t0i - t2i;
                float b3r = t1r - t3i, b3i = t1i + t3r;          /* t1 + j t3 */
                y0[qq].re = t0r + t2r;
                y0[qq].im = t0i + t2i;
                y1[qq].re = b1r * w1.re - b1i * w1.im;
                y1[qq].im = b1r * w1.im + b1i * w1.re;
                y2[qq].re = b2r * w2.re - b2i * w2.im;
                y2[qq].im = b2r * w2.im + b2i * w2.re;
                y3[qq].re = b3r * w3.re - b3i * w3.im;
                y3[qq].im = b3r * w3.im + b3i * w3.re;
            }
        }
    } else if (r == 2) {
        for (p = 0; p < m; p++) {
            const cpx w1 = st->tw[p];
            const cpx *x0 = x + s * p, *x1 = x + s * (p + m);
            cpx *y0 = y + s * 2 * p, *y1 = y0 + s;
            for (qq = 0; qq < s; qq++) {
                float dr = x0[qq].re - x1[qq].re, di = x0[qq].im - x1[qq].im;
                y0[qq].re = x0[qq].re + x1[qq].re;
                y0[qq].im = x0[qq].im + x1[qq].im;
                y1[qq].re = dr * w1.re - di * w1.im;
                y1[qq].im = dr * w1.im + di * w1.re;
            }
        }
    } else if (r == 3) {
        const float c = -0.5f, sn = -0.86602540378443865f;  /* e^(-2 pi j / 3) */
        for (p = 0; p < m; p++) {
            const cpx w1 = st->tw[2 * p], w2 = st->tw[2 * p + 1];
            const cpx *x0 = x + s * p, *x1 = x + s * (p + m), *x2 = x + s * (p + 2 * m);
            cpx *y0 = y + s * 3 * p, *y1 = y0 + s, *y2 = y0 + 2 * s;
            for (qq = 0; qq < s; qq++) {
                float sr = x1[qq].re + x2[qq].re, si = x1[qq].im + x2[qq].im;
                float dr = x1[qq].re - x2[qq].re, di = x1[qq].im - x2[qq].im;
                float mr = x0[qq].re + c * sr, mi = x0[qq].im + c * si;
                float b1r = mr - sn * di, b1i = mi + sn * dr;    /* m + j sn d */
                float b2r = mr + sn * di, b2i = mi - sn * dr;
                y0[qq].re = x0[qq].re + sr;
                y0[qq].im = x0[qq].im + si;
                y1[qq].re = b1r * w1.re - b1i * w1.im;
                y1[qq].im = b1r * w1.im + b1i * w1.re;
                y2[qq].re = b2r * w2.re - b2i * w2.im;
                y2[qq].im = b2r * w2.im + b2i * w2.re;
            }
        }
    } else {                                                  /* r == 5 */
        const float c1 = 0.30901699437494742f, c2 = -0.80901699437494742f;
        const float s1 = -0.95105651629515357f, s2 = -0.58778525229247313f;   /* e^(-2 pi j k / 5), k = 1, 2 */
        for (p = 0; p < m; p++) {
            const cpx *tw = st->tw + 4 * p;
            const cpx *x0 = x + s * p, *x1 = x + s * (p + m), *x2 = x + s * (p + 2 * m);
            const cpx *x3 = x + s * (p + 3 * m), *x4 = x + s * (p + 4 * m);
            cpx *yy = y + s * 5 * p;
            for (qq = 0; qq < s; qq++) {
                float a1r = x1[qq].re + x4[qq].re, a1i = x1[qq].im + x4[qq].im;
                float a2r = x2[qq].re + x3[qq].re, a2i = x2[qq].im + x3[qq].im;
                float d1r = x1[qq].re - x4[qq].re, d1i = x1[qq].im - x4[qq].im;
                float d2r = x2[qq].re - x3[qq].re, d2i = x2[qq].im - x3[qq].im;
                float m1r = x0[qq].re + c1 * a1r + c2 * a2r, m1i = x0[qq].im + c1 * a1i + c2 * a2i;
                float m2r = x0[qq].re + c2 * a1r + c1 * a2r, m2i = x0[qq].im + c2 * a1i + c1 * a2i;
                float n1r = s1 * d1r + s2 * d2r, n1i = s1 * d1i + s2 * d2i;   /* imaginary parts, times j below */
                float n2r = s2 * d1r - s1 * d2r, n2i = s2 * d1i - s1 * d2i;
                float b[4][2];
                int j;
                b[0][0] = m1r - n1i; b[0][1] = m1i + n1r;        /* X1 = m1 + j n1 */
                b[1][0] = m2r - n2i; b[1][1] = m2i + n2r;        /* X2 = m2 + j n2 */
                b[2][0] = m2r + n2i; b[2][1] = m2i - n2r;        /* X3 = m2 - j n2 */
                b[3][0] = m1r + n1i; b[3][1] = m1i - n1r;        /* X4 = m1 - j n1 */
                yy[qq].re = x0[qq].re + a1r + a2r;
                yy[qq].im = x0[qq].im + a1i + a2i;
                for (j = 0; j < 4; j++) {
                    cpx *o = yy + (j + 1) * s + qq;
                    o->re = b[j][0] * tw[j].re - b[j][1] * tw[j].im;
                    o->im = b[j][0] * tw[j].im + b[j][1] * tw[j].re;
                }
            }
        }
    }
}

void vail_iq_free(vail_iq *q)
{
    int i;
    if (!q) return;
    for (i = 0; i < q->nStages; i++) free(q->stages[i].tw);
    free(q->ring);
    free(q->window);
    free(q->a);
    free(q->b);
    free(q->out);
    free(q->bins);
    free(q);
}

vail_iq *vail_iq_new(double sampleRate)
{
    vail_iq *q;
    double exact, feSum = 0.0, sum = 0.0, cutoff, gain;
    int i, c;
    if (!(sampleRate >= FE_SAMPLE_RATE) || sampleRate > 1e9) return NULL;
    q = calloc(1, sizeof *q);
    if (!q) return NULL;
    exact = sampleRate / IQ_BIN_HZ;
    q->n = (fabs(exact - floor(exact + 0.5)) < 1e-9 && is_smooth((long)floor(exact + 0.5))) ? (int)floor(exact + 0.5)
                                                                                           : nearest_smooth(exact);
    q->rate = sampleRate;
    q->binHz = sampleRate / q->n;
    q->hopExact = sampleRate * IQ_FRAME_SECONDS;
    q->ring = calloc((size_t)q->n, sizeof(cpx));
    q->window = malloc((size_t)q->n * sizeof(float));
    q->a = malloc((size_t)q->n * sizeof(cpx));
    q->b = malloc((size_t)q->n * sizeof(cpx));
    q->out = calloc((size_t)q->n, sizeof(float));
    q->bins = calloc((size_t)q->n, 2 * sizeof(float));
    if (!q->ring || !q->window || !q->a || !q->b || !q->out || !q->bins || !plan(q)) {
        vail_iq_free(q);
        return NULL;
    }
    /* FE's window (02 §4.1) and its sum, then the same shape over the same time at this rate */
    for (i = 0; i < FE_FFT_SIZE; i++) {
        double x = FE_TWO_PI * i / FE_FFT_SIZE, d = FE_TWO_PI * FE_WINDOW_CUTOFF * (i - FE_WINDOW_CENTER);
        feSum += (0.42 - 0.5 * cos(x) + 0.08 * cos(2 * x)) * (d == 0.0 ? 1.0 : sin(d) / d);
    }
    c = q->n / 2;
    cutoff = FE_WINDOW_CUTOFF * FE_SAMPLE_RATE / sampleRate;    /* the same 18.4 Hz, in cycles per sample here */
    for (i = 0; i < q->n; i++) {
        double u = (double)(i - c) / q->n;                      /* -1/2 .. 1/2 of the window's length */
        double bl = 0.42 + 0.5 * cos(FE_TWO_PI * u) + 0.08 * cos(2 * FE_TWO_PI * u);
        double d = FE_TWO_PI * cutoff * (i - c);
        double w = bl * (d == 0.0 ? 1.0 : sin(d) / d);
        if (i == 0 && (q->n & 1) == 0) w = 0.0;                 /* as FE's first sample */
        q->window[i] = (float)w;
        sum += w;
    }
    gain = feSum / sum;
    for (i = 0; i < q->n; i++) q->window[i] = (float)(q->window[i] * gain);
    return q;
}

int vail_iq_bins(const vail_iq *q) { return q->n; }
double vail_iq_bin_hz(const vail_iq *q) { return q->binHz; }

int vail_iq_hop(const vail_iq *q)
{
    return (int)(floor((double)(q->frames + 1) * q->hopExact) - floor((double)q->frames * q->hopExact));
}

const float *vail_iq_process(vail_iq *q, const float *iq)
{
    const int n = q->n, hop = vail_iq_hop(q), c = n / 2;
    const double gain = sqrt(FE_POWER_SCALE);
    double turn, late, tr, ti, wr, wi;
    cpx *x = q->a, *y = q->b;
    int i, k, s;
    for (i = 0; i < hop; i++) {
        float re = iq[2 * i], im = iq[2 * i + 1];
        q->ring[q->ringPos].re = isfinite(re) ? re : 0.0f;
        q->ring[q->ringPos].im = isfinite(im) ? im : 0.0f;
        if (++q->ringPos == n) q->ringPos = 0;
    }
    q->frames++;
    for (i = 0, k = q->ringPos; i < n; i++) {                  /* oldest first, windowed */
        x[i].re = q->ring[k].re * q->window[i];
        x[i].im = q->ring[k].im * q->window[i];
        if (++k == n) k = 0;
    }
    for (s = 0; s < q->nStages; s++) {
        cpx *t;
        run_stage(&q->stages[s], x, y);
        t = x; x = y; y = t;
    }
    late = (double)q->frames * q->hopExact;
    late -= floor(late);                                        /* samples by which the frame is before its exact time */
    turn = FE_TWO_PI * (c + late) / n;                          /* bin k - c is to be turned by k - c times this */
    wr = cos(turn * c); wi = -sin(turn * c);
    tr = cos(turn); ti = sin(turn);
    for (k = 0; k < n; k++) {                                   /* bin k - c is at index (k - c) mod n */
        int j = k - c;
        double re, im, p;
        if (j < 0) j += n;
        re = x[j].re;
        im = x[j].im;
        p = (re * re + im * im) * FE_POWER_SCALE;
        if (isfinite(p)) {
            q->out[k] = (float)p;
            q->bins[2 * k] = (float)(gain * (re * wr - im * wi));
            q->bins[2 * k + 1] = (float)(gain * (re * wi + im * wr));
        } else {
            q->out[k] = q->bins[2 * k] = q->bins[2 * k + 1] = 0.0f;
        }
        p = wr * tr - wi * ti; wi = wr * ti + wi * tr; wr = p;
    }
    return q->out;
}

const float *vail_iq_complex(const vail_iq *q) { return q->bins; }
