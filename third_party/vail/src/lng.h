/* SPDX-License-Identifier: GPL-3.0-or-later */
/* LNG — the joint decoder's language model: how likely each character, or the end of the word, is after the text so far
 * (docs/joint-decoder.md). The table, src/lng_table.h, is made by tools/lnggen.py. */
#ifndef VAIL_LNG_H
#define VAIL_LNG_H

#include <stdint.h>

#define LNG_N 42                    /* symbols: LNG_SYM_CHARS, and the word's end */
#define LNG_END (LNG_N - 1)

/* what the model remembers of the text; two texts with the same state are followed by the same with the same probability */
typedef int32_t LngState;
#define LNG_TEXT 0x3FFFFFF          /* the part of it that is about the text itself: the rest is how far that seems to be code groups */

void lng_init(void);                /* builds what the table leaves out; not thread-safe, only read afterwards */
int lng_symbol(char c);             /* the symbol of a character, -1 if the model does not know it */
LngState lng_start(void);           /* the beginning of an over */
LngState lng_next(LngState s, int sym);
void lng_probs(LngState s, float p[LNG_N]);
float lng_text(LngState s, int sym);    /* that of one symbol if the text is not code groups */

#endif
