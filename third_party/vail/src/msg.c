/* SPDX-License-Identifier: GPL-3.0-or-later */
/* MSG — message model (08-message-model.md). */
#include <string.h>
#include "vail_internal.h"

void msg_init(Msg *m)
{
    memset(m, 0, sizeof *m);
    m->lastIdxE = -2147483647 - 1;
}

static int char_equal(const Char *a, const Char *b)
{
    return a->charCode == b->charCode && a->wordType == b->wordType &&
           a->elementOrdinal == b->elementOrdinal && a->lowSnr == b->lowSnr && a->confidence == b->confidence &&
           a->wordSpaceProb == b->wordSpaceProb && a->wordEnd == b->wordEnd;
}

int msg_rendered_len(const Char *c)
{
    return 1 + (c->wordEnd == WE_SHORT ? 1 : (c->wordEnd == WE_LONG ? 2 : 0));
}

static int rendered_len(const Msg *m, int n)               /* of the last n */
{
    int i, len = 0;
    for (i = m->count - n; i < m->count; i++) len += msg_rendered_len(&m->chars[i]);
    return len;
}

void msg_merge_chars(Msg *m, const Char *batch, int n)     /* 08 §4.1 */
{
    int overlap = 0, veq = 0;
    m->newTailCount = m->replacedLen = m->cutLen = 0;
    if (n <= 0) return;
    if (n > MSG_CAPACITY) { batch += n - MSG_CAPACITY; n = MSG_CAPACITY; }    /* 12-open-items C7 */
    while (overlap < m->count && m->chars[m->count - 1 - overlap].elementOrdinal >= batch[0].elementOrdinal)
        overlap++;
    while (veq < overlap && veq < n && char_equal(&m->chars[m->count - overlap + veq], &batch[veq]))
        veq++;
    m->replacedLen = rendered_len(m, overlap);
    m->cutLen = rendered_len(m, overlap - veq);
    m->newTailCount = n - veq;
    m->count -= overlap - veq;
    if (m->count + m->newTailCount > MSG_CAPACITY) {
        m->count -= MSG_SHIFT;
        m->dropped += MSG_SHIFT;
        memmove(m->chars, m->chars + MSG_SHIFT, (size_t)m->count * sizeof(Char));
    }
    if (m->newTailCount == 0) {
        m->clearFlagA = m->clearFlagB = 0;
    } else {
        memcpy(m->chars + m->count, batch + veq, (size_t)m->newTailCount * sizeof(Char));
        m->count += m->newTailCount;
    }
}

void msg_cut(Msg *m, int32_t ordinal)                      /* takes back the characters from ordinal on */
{
    int n = 0;
    while (n < m->count && m->chars[m->count - 1 - n].elementOrdinal >= ordinal) n++;
    m->replacedLen = m->cutLen = rendered_len(m, n);
    m->newTailCount = 0;
    m->count -= n;
}

int msg_chars_since(const Msg *m, int32_t idIdx, Char *out)  /* 08 §4.5, default of 12-open-items D1 */
{
    int i = m->count - 1, scanned = 0, start, n;
    while (i >= 0 && scanned < MSG_BACKSCAN && m->chars[i].elementOrdinal > idIdx) { i--; scanned++; }
    /* the locating character is excluded; with no match inside the window the scanned
     * suffix (at most MSG_BACKSCAN characters) is returned */
    start = i + 1;
    n = m->count - start;
    memcpy(out, m->chars + start, (size_t)n * sizeof(Char));
    return n;
}

int msg_render(const Msg *m, char *buf, int cap)
{
    int i, n = 0;
    for (i = 0; i < m->count && n < cap - 3; i++) {
        buf[n++] = (char)m->chars[i].charCode;
        if (m->chars[i].wordEnd == WE_SHORT) buf[n++] = ' ';
        else if (m->chars[i].wordEnd == WE_LONG) { buf[n++] = ' '; buf[n++] = ' '; }
    }
    buf[n] = 0;
    return n;
}
