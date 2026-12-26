// SPDX-License-Identifier: GPL-3.0-or-later
// TX-5DR bridge. One isolated WebAssembly instance per receive channel.
#include "src/vail.h"
static vail_api *decoder;
static vail_fe *front;
static int16_t block[VAIL_HOP_SAMPLES];

int16_t *init(void) {
    decoder = API_New();
    front = vail_fe_new();
    if (!decoder || !front) return 0;
    API_ModeSet(decoder, 1);
    API_PitchLock(decoder, 800);
    return block;
}

int feed(void) {
    vail_fe_process(front, block);
    API_FeedBins(decoder, vail_fe_bins(front), vail_fe_outside(front));
    return API_DeleteCount(decoder);
}

int count(void) { return API_CharCount(decoder); }
int letter(int index) { return API_CharAt(decoder, index).ch; }
float confidence(int index) { return API_CharAt(decoder, index).confidence; }
