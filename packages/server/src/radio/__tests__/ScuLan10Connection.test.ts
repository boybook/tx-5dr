import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScuLan10ConfigSchema } from '@tx5dr/contracts';
import { ScuLan10Session } from '../connections/scu-lan10/session.js';
import { readScopeRange, SCU_SPANS } from '../connections/scu-lan10/scope.js';
import { ScuYaesuControl } from '../connections/scu-lan10/yaesu-control.js';
import { Device, Message, decode, encode, readAudio } from '../connections/scu-lan10/protocol.js';

const { createSocket } = vi.hoisted(() => ({ createSocket: vi.fn() }));
vi.mock('node:dgram', () => ({ createSocket }));

const config = ScuLan10ConfigSchema.parse({
  ip: '192.0.2.10', model: 'FT-710', userName: 'operator', password: 'fixture-1234',
});

function pcm(seq: number) {
  const payload = Buffer.alloc(28);
  payload.writeUInt16LE(seq);
  payload[2] = 1;
  payload[3] = 2;
  payload.writeUInt32LE(16000, 4);
  payload.writeUInt16LE(4, 22);
  payload.writeInt16LE(16384, 24);
  payload.writeInt16LE(-16384, 26);
  return payload;
}

// Only replace the UDP peer. Exercise the real queue, message parser and session lifetime.
function peer() {
  const sockets = new Map<number, EventEmitter>();
  const commands: string[] = [];
  const outgoing: Buffer[] = [];
  let lastId = -1;
  let counter = 0;
  const replies = new Map([
    ['AI;', 'AI0;'], ['VS;', 'VS0;'], ['ST;', 'ST0;'], ['TX;', 'TX0;'],
    ['TX1;TX;', 'TX1;'], ['TX0;TX;', 'TX0;'],
    ['FA014074000;FA;', 'FA014074000;'], ['MD0C;MD0;', 'MD0C;'],
  ]);
  createSocket.mockImplementation(() => {
    const socket = new EventEmitter();
    return Object.assign(socket, {
      connect(port: number, _ip: string, ready: () => void) {
        sockets.set(port, socket);
        queueMicrotask(ready);
      },
      close() { socket.emit('close'); },
      send(packet: Buffer) {
        const { device, message, payload } = decode(packet)!;
        const reply = (mid: Message, data: Buffer) => {
          const wire = encode(device, mid, data, ++counter);
          queueMicrotask(() => socket.emit('message', wire));
        };
        if (message === Message.Login) {
          const answer = Buffer.alloc(14);
          answer.writeUInt32LE(42);
          reply(Message.LoginReply, answer);
        } else if (message === Message.Open) {
          reply(Message.OpenReply, Buffer.alloc(4));
        } else if (message === Message.Connect) {
          reply(Message.ConnectReply, Buffer.alloc(4));
        } else if (message === Message.Data && device === Device.Control) {
          const body = Buffer.alloc(32);
          body.writeUInt32LE(42);
          body.write(payload.readUInt16LE(4) === 0 ? 'Ready' : 'Receive', 8);
          reply(Message.DataReply, body);
        } else if (message === Message.Data && device === Device.Cat) {
          const id = payload.readUInt16LE(4);
          if (lastId === id) return;
          lastId = id;
          const command = payload.toString('ascii', 8);
          commands.push(command);
          const response = replies.get(command);
          if (response) {
            const answer = Buffer.alloc(4 + response.length);
            answer.writeUInt16LE(id);
            answer.write(response, 4);
            reply(Message.DataReply, answer);
          }
        } else if (message === Message.Data && device === Device.Audio) {
          if (payload.readUInt16LE(26) === 0) reply(Message.DataReply, pcm(65535));
          outgoing.push(payload);
        }
      },
    });
  });
  return { sockets, commands, replies, outgoing };
}

describe('SCU-LAN10', () => {
  let session: ScuLan10Session;
  afterEach(async () => {
    session?.close();
    createSocket.mockReset();
  });

  it('rejects invalid endpoints and colliding ports', () => {
    for (const invalid of [{ ip: 'radio' }, { catPort: 50002 }, { scopePort: 50001 }, { password: 'short' }, { model: 'unknown' }]) {
      expect(ScuLan10ConfigSchema.safeParse({ ...config, ...invalid }).success).toBe(false);
    }
  });

  it('drops truncated, duplicate and late audio before forwarding the main channel', () => {
    expect(readAudio(pcm(1).subarray(0, 27))).toBeNull();
    expect(readAudio(pcm(1), 1)).toBeNull();
    expect(readAudio(pcm(65535), 0)).toBeNull();
    expect(readAudio(pcm(0), 65535)?.samples).toEqual(Float32Array.of(0.5));
  });

  it.each([
    ['FT-710', '0761', 1049], ['FTDX10', '0760', 1042],
    ['FTDX101', '0674', 1040], ['FTDX101', '0682', 1044],
  ] as const)('maps %s ID%s to its USB backend', async (model, id, expected) => {
    const { replies, sockets } = peer();
    replies.set('ID;', 'ID' + id + ';');
    session = new ScuLan10Session({ ...config, model }, vi.fn(), vi.fn());
    await session.open();
    expect([...sockets.keys()]).toEqual([50000, 50001, 50002]);
    expect(await session.resolveRigModel()).toBe(expected);
  });

  it('decodes BCD main frequency and full spans, rejecting invalid and placeholder frames', () => {
    const raw = Buffer.alloc(4096);
    raw.fill(Buffer.from([255, 1, 238, 1]), 4080);
    expect(readScopeRange(raw)).toBeNull();
    raw.write('0014074000', 2964, 'hex');
    for (const [code, width] of SCU_SPANS.entries()) {
      raw[2932] = code;
      expect(readScopeRange(raw)).toEqual({ min: 14074000 - width / 2, max: 14074000 + width / 2 });
    }
    raw[2966] = 0xfa;
    expect(readScopeRange(raw)).toBeNull();
    expect(readScopeRange(Buffer.alloc(4096, 255))).toBeNull();
    expect(readScopeRange(raw.subarray(1))).toBeNull();
  });

  it('isolates optional scope failure and ignores retired sockets', async () => {
    const { sockets } = peer();
    const fail = vi.fn();
    const receive = vi.fn();
    const audio = vi.fn();
    session = new ScuLan10Session({ ...config, scopePort: 50008 }, audio, fail);
    await session.open();
    session.attachCat(vi.fn());
    session.subscribeScope(receive);
    const first = sockets.get(50008)!;
    await new Promise(resolve => setImmediate(resolve));
    const send = (peer: EventEmitter) => peer.emit('message', encode(Device.Scope, Message.DataReply, Buffer.alloc(4096), 100));
    send(first);
    first.emit('error', new Error('scope unavailable'));
    session.heartbeat();
    session.subscribeScope(receive);
    await new Promise(resolve => setImmediate(resolve));
    send(first);
    send(sockets.get(50008)!);
    session.unsubscribeScope();
    send(sockets.get(50008)!);
    sockets.get(50002)!.emit('message', encode(Device.Audio, Message.DataReply, pcm(0), 1));
    expect(receive).toHaveBeenCalledTimes(2);
    expect(audio).toHaveBeenCalledTimes(2);
    expect(fail).not.toHaveBeenCalled();
  });

  it('cancels an outstanding read when retired', async () => {
    peer();
    session = new ScuLan10Session(config, vi.fn(), vi.fn());
    await session.open();
    const pending = expect(session.query('FA;', /^FA/)).rejects.toThrow(/cancelled/);
    session.close();
    await pending;
  });
});

describe('SCU-LAN10 PTT release', () => {
  function control(txReadback: string) {
    const written: string[] = [];
    const rig = {
      sendRaw: async () => Buffer.from(txReadback),
      sendRawWrite: async (data: Buffer) => { written.push(data.toString('ascii')); },
    };
    const args = [rig, 1049] as unknown as ConstructorParameters<typeof ScuYaesuControl>;
    return { written, control: new ScuYaesuControl(...args) };
  }

  it.each(['TX0;', 'TX2;'])('confirms a release when the radio reports %s', async (readback) => {
    const { written, control: scu } = control(readback);
    await expect(scu.setPtt(false)).resolves.toBeUndefined();
    expect(written).toEqual(['TX0;']);
  });

  it('retries and reports a release while CAT keying is still on', async () => {
    const { written, control: scu } = control('TX1;');
    await expect(scu.setPtt(false)).rejects.toThrow(/readback mismatch/);
    expect(written).toEqual(['TX0;', 'TX0;']);
  });
});
