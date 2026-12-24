export interface VoiceTxOutputSinkState {
  available: boolean;
  kind: 'rtaudio' | 'icom-wlan' | 'scu-lan10' | 'tci' | 'android';
  outputSampleRate: number;
  outputBufferSize: number;
}
