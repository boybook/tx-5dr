import { SCU_LAN10_SAMPLE_RATE, type ScuLan10Config } from '@tx5dr/contracts';

export enum Device { Control = 0, Cat = 1, Audio = 2, Scope = 6 }
export enum Message {
  Login = 0x101, Logout, Open, Connect, Data, Close, Health, CatRate,
  LoginReply = 0x181, LogoutReply, OpenReply, ConnectReply, DataReply, CloseReply, HealthReply,
}

export interface Frame {
  device: Device;
  message: Message;
  payload: Buffer;
}

// RemoteShare's mask is part of the framing. It provides no confidentiality.
function applyMask(packet: Buffer): void {
  const mask = packet[6] ^ packet[7];
  for (let i = 8; i < packet.length; i++) packet[i] ^= mask ^ (8 - i);
}

export function encode(device: Device, message: Message, payload: Buffer, counter: number): Buffer {
  const packet = Buffer.allocUnsafe(14 + payload.length);
  packet.writeUInt16LE(0x5a5a);
  packet.writeUInt16LE(packet.length - 4, 2);
  packet.writeUInt16LE(0x100, 4);
  let word = counter;
  word ^= word << 13;
  word ^= word >>> 17;
  word ^= word << 15;
  packet.writeUInt16LE(word & 0xffff, 6);
  packet.writeUInt16LE(device, 8);
  packet.writeUInt16LE(message, 10);
  packet.writeUInt16LE(payload.length, 12);
  payload.copy(packet, 14);
  applyMask(packet);
  return packet;
}

// The UDP callback transfers ownership of the buffer. Decode in place, including PCM.
export function decode(packet: Buffer): Frame | null {
  if (packet.length < 14 || packet.length > 16640 || packet.readUInt16LE() !== 0x5a5a
      || packet.readUInt16LE(2) !== packet.length - 4 || packet.readUInt16LE(4) !== 0x100) return null;
  applyMask(packet);
  if (packet.readUInt16LE(12) !== packet.length - 14) return null;
  return { device: packet.readUInt16LE(8), message: packet.readUInt16LE(10), payload: packet.subarray(14) };
}

export function loginPayload(config: ScuLan10Config): Buffer {
  const body = Buffer.alloc(68);
  body[0] = 1;
  body.write(config.userName, 2, 32, 'ascii');
  body.write(config.password, 35, 32, 'ascii');
  return body;
}

export function sessionPayload(sid: number, size = 4): Buffer {
  const body = Buffer.alloc(size);
  body.writeUInt32LE(sid);
  return body;
}

export function commandTable(sid: number, model: ScuLan10Config['model']): Buffer {
  // Binary CAT replies contain embedded delimiters. The bridge needs their exact lengths.
  const table = [
    '16,3,SPM', '9,3,SPW', '9,3,SPR', '9,3,SPw', '9,3,SPr', '427,3,SPA',
    '7,3,SPN', '229,2,E0', model === 'FT-710' ? '10674,2,E8' : '10573,2,E8', '21,8,EX040101', '',
  ].join('\r\n');
  const page = sessionPayload(sid, 16 + table.length);
  page.writeUInt16LE(1, 4);
  page.writeUInt16LE(table.length, 10);
  page[13] = 1; // final page, request acknowledgement
  page.write(table, 16, 'ascii');
  return page;
}

export const AUDIO_FRAME_SAMPLES = SCU_LAN10_SAMPLE_RATE / 100;

// The session already rejected duplicate and late datagrams. Compare the frames
// actually consumed so a bounded ingest queue dropping a frame also leaves a gap.
// Above 500 ms let the capture clock re-anchor instead of replaying a long pause.
export function fillScuAudioGap(samples: Float32Array, previous?: number, seq?: number): Float32Array {
  if (previous === undefined || seq === undefined) return samples;
  const missing = (seq - previous - 1) & 0xffff;
  if (missing === 0 || missing > 50) return samples;
  const offset = missing * AUDIO_FRAME_SAMPLES;
  const result = new Float32Array(offset + samples.length);
  result.set(samples, offset);
  return result;
}

export function audioPayload(sid: number, seq: number, config: ScuLan10Config, mono: Float32Array): Buffer {
  if (mono.length > AUDIO_FRAME_SAMPLES) throw new RangeError('SCU-LAN10 audio packet exceeds 10 ms');
  const body = sessionPayload(sid, 28 + mono.length * 4);
  body.writeUInt16LE(seq & 0xffff, 4);
  body[6] = 1; // signed 16-bit PCM
  body[7] = 2;
  body.writeUInt32LE(SCU_LAN10_SAMPLE_RATE, 8);
  body[12] = Number(config.redundantAudio);
  body.writeUInt16LE(config.sendBufferMs * 10, 20);
  body.writeUInt16LE(2000, 22);
  body.writeUInt16LE(0x6464, 24);
  body.writeUInt16LE(mono.length * 4, 26);
  for (let i = 0; i < mono.length; i++) {
    const value = Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32768)));
    body.writeInt16LE(value, 28 + i * 4);
    body.writeInt16LE(value, 30 + i * 4);
  }
  return body;
}

export function readAudio(body: Buffer, previous?: number): { seq: number; samples: Float32Array } | null {
  // Unlike outgoing packets the response starts directly at the audio header.
  if (body.length <= 24 || body.length > 24 + 1280 || body[2] !== 1
      || body.readUInt32LE(4) !== SCU_LAN10_SAMPLE_RATE || body.readUInt16LE(22) !== body.length - 24) return null;
  const stride = body[3] * 2;
  if ((stride !== 2 && stride !== 4) || (body.length - 24) % stride !== 0) return null;
  const seq = body.readUInt16LE();
  if (previous !== undefined && ((seq - previous - 1) & 0xffff) >= 0x7fff) return null;
  // Only the main receiver belongs to the active dial. Never mix in the sub receiver.
  const samples = new Float32Array((body.length - 24) / stride);
  for (let i = 0; i < samples.length; i++) samples[i] = body.readInt16LE(24 + i * stride) / 32768;
  return { seq, samples };
}
