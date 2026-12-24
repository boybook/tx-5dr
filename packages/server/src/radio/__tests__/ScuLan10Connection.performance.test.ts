import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScuLan10ConfigSchema } from '@tx5dr/contracts';
import { ScuLan10Connection } from '../connections/ScuLan10Connection.js';
import { ScuLan10SpectrumSource } from '../../spectrum/ScuLan10SpectrumSource.js';
import { SpectrumFrameSchema, type SpectrumFrame } from '@tx5dr/contracts';
import type { MeterData } from '../connections/IRadioConnection.js';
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
  const replies = new Map(Object.entries({
    'AI;':'AI0;', 'PS;':'PS1;', 'VS;':'VS0;', 'FT;':'FT0;', 'ST;':'ST0;', 'TX;':'TX0;',
    'SS05;':'SS0550000;', 'SS06;':'SS06A0000;',
    'KS;':'KS020;', 'IF;':'IF001014074000+000000200000;', 'EX030109;':'EX0301091;',
    'FA;':'FA014074000;', 'FB;':'FB007074000;', 'MD0;':'MD0C;', 'MD1;':'MD1C;',
    'SH0;':'SH000;', 'SH1;':'SH100;', 'PC;':'PC050;', 'RF0;':'RF00;', 'RF1;':'RF10;',
    'SM0;':'SM0120;', 'SM1;':'SM1120;', 'RM4;':'RM4020000;', 'RM6;':'RM6020000;', 'RM5;':'RM5090000;',
  }));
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
          const write = /^(VS|FT|ST|TX|PC|FA|FB|MD[01]|AI|SS0[56])([0-9A-F]+);$/.exec(command);
          if (write && !replies.has(command)) {
            replies.set(write[1] + ';', command);
            return;
          }
          if (command === 'EX0301091;' || command.startsWith('SH00')) return;
          const response = replies.get(command) ?? '?;';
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


describe('SCU-LAN10 serial CAT through the native Hamlib host', () => {
  const radio = new ScuLan10Connection();
  afterEach(async () => {
    await radio.disconnect();
    radio.removeAllListeners();
    createSocket.mockReset();
  });

  it.each([
    ['FT-710', '0761', 'VFOA', 'VFOB'],
    ['FTDX10', '0760', 'VFOA', 'VFOB'],
    ['FTDX101', '0674', 'Main', 'Sub'],
    ['FTDX101', '0682', 'Main', 'Sub'],
  ] as const)('controls %s with ID%s', async (model, id, first, second) => {
    const { commands, sockets, outgoing, replies } = peer();
    replies.set('ID;', 'ID' + id + ';');
    await radio.connect({ type: 'scu-lan10', scuLan10: { ...config, model } });
    expect([...sockets.keys()]).toEqual([50000, 50001, 50002]);
    const initialMode = ({ '0761': '1', '0760': '2', '0674': '7', '0682': 'A' } as const)[id];
    replies.set('SS06;', 'SS06' + initialMode + '0000;');
    const source = new ScuLan10SpectrumSource(radio);
    const lines: SpectrumFrame[] = [];
    await source.start(frame => lines.push(SpectrumFrameSchema.parse(frame)));
    expect(await radio.getSpectrumDisplayState()).toMatchObject({ mode: 'center', spanHz: 50000 });
    await radio.setSpectrumSpan(10000);
    expect(commands).toContain(model === 'FTDX101' ? 'SS0640000;' : 'SS0600000;');
    expect(commands).toContain('SS0530000;');
    expect(await radio.getCurrentSpectrumSpan()).toBe(10000);
    await expect(radio.configureSpectrumDisplay({ mode: 'fixed' })).rejects.toThrow();
    const raw = Buffer.alloc(4096);
    raw.write('0014074000', 2964, 'hex');
    raw[0] = 32;
    raw[2932] = 3;
    raw.fill(Buffer.from([255, 1, 238, 1]), 4080);
    sockets.get(50003)!.emit('message', encode(Device.Scope, Message.DataReply, raw, 1));
    expect(lines[0].frequencyRange).toEqual({ min: 14069000, max: 14079000 });
    expect(Buffer.from(lines[0].binaryData.data, 'base64').readInt16LE()).toBe(223);
    await radio.sendAudio(new Float32Array(1024));
    expect(lines).toHaveLength(1);
    await source.stop();
    expect(JSON.stringify(radio.getConnectionInfo())).not.toContain(config.password);
    expect(radio.getMeterCapabilities()).toMatchObject({ strength: true, power: true, alc: true, swr: true });
    expect(await radio.getSupportedVfos()).toEqual([first, second]);
    expect(await radio.getVfo()).toBe(first);
    expect(await radio.getRFPower()).toBeGreaterThan(0);
    await radio.setRFPower(0.25);
    expect(await radio.getRFPower()).toBeCloseTo(0.25, 2);
    const result = await radio.applyOperatingState({ frequency: 14074000, mode: 'USB', options: { intent: 'digital' } });
    expect(result).toMatchObject({ targetVfo: first, frequencyConfirmed: true, modeConfirmed: true, observedMode: 'PKTUSB' });
    await radio.setPTT(true);
    await radio.sendAudio(new Float32Array(160).fill(0.5));
    await radio.setPTT(false);
    expect(commands).toContain('TX1;');
    expect(commands).toContain('TX0;');
    const last = outgoing[outgoing.length - 1];
    expect(last).toEqual(outgoing[outgoing.length - 2]);
    expect(last.readInt16LE(28)).toBe(16384);
    expect(last.readInt16LE(30)).toBe(16384);
    await radio.setVfo(second);
    expect(await radio.getFrequency()).toBe(7074000);
    await radio.setFrequency(7075000);
    expect(replies.get('FB;')).toBe('FB007075000;');
    expect(replies.get('FA;')).toBe('FA014074000;');
    replies.set('VS;', 'VS0;');
    expect(await radio.getFrequency()).toBe(14074000);
    replies.set('ST;', 'ST1;');
    await expect(radio.setPTT(true)).rejects.toThrow(/split/);
    expect(commands.filter(value => value === 'TX1;')).toHaveLength(1);
    const frames: MeterData[] = [];
    radio.on('meterData', frame => frames.push(frame));
    radio.startBackgroundTasks();
    await vi.waitFor(() => expect(frames.length, commands.join(' ')).toBeGreaterThan(0), { timeout: 5000 });
    expect(frames[0], commands.join(' ')).toMatchObject({
      power: { raw: expect.any(Number) }, level: expect.any(Object),
      swr: { raw: 20 }, alc: { raw: 20 },
    });
  }, 30000);
});
