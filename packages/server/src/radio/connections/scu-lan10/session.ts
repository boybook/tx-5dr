import { createSocket, type Socket } from 'node:dgram';
import { createLogger } from '../../../utils/logger.js';
import type { ScuLan10Config } from '@tx5dr/contracts';
import {
  AUDIO_FRAME_SAMPLES, Device, Message, audioPayload, commandTable, decode, encode,
  loginPayload, readAudio, sessionPayload, type Frame,
} from './protocol.js';

const logger = createLogger('ScuLan10Session');

class ReplyTimeout extends Error {}

type ReplyFilter = (frame: Frame, cat?: string) => boolean;

// A session owns all connected UDP sockets. The connection's RadioIoQueue
// permits one outstanding transaction. Audio and health replies never wait on CAT.
export class ScuLan10Session {
  private readonly sockets = new Map<Device, Socket>();
  private readonly lastSeen = new Map<Device, number>();
  private pending?: { accept: ReplyFilter; finish: (error?: Error, frame?: Frame) => void };
  private sid?: number;
  private counter = 0;
  private catId = 0;
  private audioSeq = 0;
  private previousCat?: number;
  private previousAudio?: number;
  private closed = false;
  private mayBeKeyed = false;
  private catSink?: (data: Buffer) => void;
  private catRemainder = '';
  private scopeSink?: (payload: Buffer) => void;
  private scopeRetryAt = 0;
  private scopeLastData = 0;

  constructor(
    private readonly config: ScuLan10Config,
    private readonly onAudio: (samples: Float32Array, seq: number) => void,
    private readonly onFailure: (error: Error) => void,
  ) {}

  private async openSocket(device: Device, port: number): Promise<void> {
    if (this.closed) throw new Error('SCU-LAN10 session closed');
    const socket = createSocket('udp4');
    this.sockets.set(device, socket);
    socket.on('message', packet => {
      if (this.sockets.get(device) === socket) this.receive(device, packet);
    });
    socket.on('error', error => {
      if (this.closed || this.sockets.get(device) !== socket) return;
      if (device === Device.Scope) this.resetScope();
      else this.onFailure(error);
    });
    await new Promise<void>((resolve, reject) => {
      const cancelled = () => reject(new Error('SCU-LAN10 socket closed'));
      socket.once('close', cancelled);
      socket.connect(port, this.config.ip, () => {
        socket.off('close', cancelled);
        resolve();
      });
    });
  }

  private send(path: Device, device: Device, message: Message, body: Buffer, duplicate = false): void {
    const socket = this.sockets.get(path);
    if (this.closed || !socket) throw new Error('SCU-LAN10 session closed');
    socket.send(encode(device, message, body, ++this.counter));
    if (duplicate) socket.send(encode(device, message, body, ++this.counter));
  }

  private receive(path: Device, packet: Buffer): void {
    if (this.closed) return;
    const frame = decode(packet);
    if (!frame) return;
    const { device, message, payload } = frame;
    if (path !== device && !(path === Device.Control && message === Message.OpenReply)) return;
    if (device === Device.Scope && !this.sockets.has(Device.Scope)) return;
    if (message === Message.HealthReply) {
      if (payload.length && payload[0] === 0) this.lastSeen.set(path, performance.now());
      return;
    }
    if (message === Message.DataReply && path === Device.Scope) {
      if (payload.length !== 4096) return;
      this.scopeLastData = performance.now();
      this.lastSeen.set(path, this.scopeLastData);
      if (this.pending?.accept(frame)) this.pending.finish(undefined, frame);
      this.scopeSink?.(payload);
      return;
    }
    if (message === Message.DataReply && path === Device.Audio) {
      const audio = readAudio(payload, this.previousAudio);
      if (!audio) return;
      this.previousAudio = audio.seq;
      this.lastSeen.set(path, performance.now());
      if (this.pending?.accept(frame)) this.pending.finish(undefined, frame);
      this.onAudio(audio.samples, audio.seq);
      return;
    }
    if (message === Message.DataReply && path === Device.Cat) {
      if (payload.length <= 4 || payload.length > 16388) return;
      const id = payload.readUInt16LE();
      if (this.previousCat !== undefined && ((id - this.previousCat - 1) & 0xffff) >= 0x7fff) return;
      this.previousCat = id;
      this.lastSeen.set(path, performance.now());
      if (this.catSink) {
        this.catSink(payload.subarray(4));
        return;
      }
      const replies = (this.catRemainder + payload.toString('latin1', 4)).split(';');
      const rest = replies.pop() ?? '';
      this.catRemainder = rest.length <= 64 ? rest : '';
      for (const reply of replies) {
        if (this.pending?.accept(frame, reply)) this.pending.finish(undefined, frame);
      }
      return;
    }
    if (this.pending?.accept(frame)) this.pending.finish(undefined, frame);
  }

  private request(name: string, send: () => void, accept: ReplyFilter, timeout = 3000): Promise<Frame> {
    if (this.pending) throw new Error('Overlapping SCU-LAN10 requests');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new ReplyTimeout('SCU-LAN10 timeout: ' + name)), timeout);
      const finish = (error?: Error, frame?: Frame) => {
        clearTimeout(timer);
        this.pending = undefined;
        if (frame) resolve(frame);
        else reject(error);
      };
      this.pending = { accept, finish };
      try { send(); } catch (error) { finish(error as Error); }
    });
  }

  async open(): Promise<void> {
    const { controlPort, catPort, audioPort, model } = this.config;
    await this.openSocket(Device.Control, controlPort);
    await this.openSocket(Device.Cat, catPort);
    await this.openSocket(Device.Audio, audioPort);
    const login = () => this.request('login',
      () => this.send(Device.Control, Device.Control, Message.Login, loginPayload(this.config)),
      f => f.device === Device.Control && f.message === Message.LoginReply && f.payload.length >= 14);
    const reply = await login().catch(error => {
      if (error instanceof ReplyTimeout) return login();
      throw error;
    });
    if (reply.payload.readUInt32LE(4) !== 0) throw new Error('SCU-LAN10 login rejected');
    const sid = this.sid = reply.payload.readUInt32LE();
    const put = sessionPayload(sid, 264);
    put.write('putfile catcmd_table', 8, 'ascii');
    for (const [data, status] of [[put, 'Ready'], [commandTable(sid, model), 'Receive']] as const) {
      await this.request(status, () => this.send(Device.Control, Device.Control, Message.Data, data),
        f => f.device === Device.Control && f.message === Message.DataReply && f.payload.length >= 8
          && f.payload.readUInt32LE() === sid && f.payload.readUInt16LE(4) === 0
          && f.payload.toString('ascii', 8).split('\0', 1)[0] === status);
    }
    const rates = model === 'FT-710' ? [115200, 38400, 19200, 9600, 4800] : [38400, 19200, 9600, 4800];
    const cat = sessionPayload(sid, 10);
    cat.writeUInt16LE(catPort, 4);
    cat.writeUInt32LE(rates[0], 6);
    const audio = sessionPayload(sid, 6);
    audio.writeUInt16LE(audioPort, 4);
    await this.deviceRequest(Device.Cat, Message.Open, cat);
    await this.deviceRequest(Device.Audio, Message.Open, audio);
    await this.deviceRequest(Device.Cat, Message.Connect, sessionPayload(sid));
    for (const rate of rates) {
      if (rate !== rates[0]) {
        const body = sessionPayload(sid, 8);
        body.writeUInt32LE(rate, 4);
        this.send(Device.Cat, Device.Cat, Message.CatRate, body);
      }
      try {
        await this.query('AI;', /^AI[01]$/, 650);
        break;
      } catch (error) {
        if (!(error instanceof ReplyTimeout) || rate === 4800) throw error;
      }
    }
    await this.deviceRequest(Device.Audio, Message.Connect, sessionPayload(sid));
    this.previousAudio = undefined;
    await this.request('PCM stream', () => {
      this.sendAudio(new Float32Array(0));
      this.sendAudio(new Float32Array(AUDIO_FRAME_SAMPLES));
    }, f => f.device === Device.Audio && f.message === Message.DataReply);
    for (const path of this.sockets.keys()) this.lastSeen.set(path, performance.now());
  }

  private async deviceRequest(device: Device, message: Message.Open | Message.Connect, body: Buffer) {
    const opening = message === Message.Open;
    const path = opening ? Device.Control : device;
    const expected = opening ? Message.OpenReply : Message.ConnectReply;
    const reply = await this.request(Device[device] + ' ' + Message[message],
      () => this.send(path, device, message, body),
      f => f.device === device && ((f.message === expected && f.payload.length >= 4)
        || (!opening && f.message === Message.DataReply)));
    // Some units start streaming immediately, before the connect reply arrives.
    if (reply.message === Message.DataReply) return;
    if (reply.payload.readUInt32LE() !== 0) throw new Error('SCU-LAN10 rejected ' + Device[device] + ' ' + Message[message]);
  }

  // Only after attachCat: the handshake slot is now free and all serial
  // traffic goes to the bridge. Scope retries never block a CAT transaction.
  subscribeScope(sink: (payload: Buffer) => void): void {
    if (!this.catSink || this.closed) throw new Error('SCU-LAN10 session unavailable');
    this.scopeSink = sink;
    if (!this.sockets.has(Device.Scope)) void this.openScope();
  }

  unsubscribeScope(): void {
    this.scopeSink = undefined;
    this.resetScope();
  }

  private async openScope(): Promise<void> {
    const port = this.config.scopePort;
    const opening = this.openSocket(Device.Scope, port);
    const socket = this.sockets.get(Device.Scope);
    try {
      await opening;
      if (this.sockets.get(Device.Scope) !== socket) return;
      const body = sessionPayload(this.sid!, 6);
      body.writeUInt16LE(port, 4);
      await this.deviceRequest(Device.Scope, Message.Open, body);
      if (this.sockets.get(Device.Scope) !== socket) return;
      this.scopeLastData = performance.now();
      await this.deviceRequest(Device.Scope, Message.Connect, sessionPayload(this.sid!));
      if (this.sockets.get(Device.Scope) === socket) this.lastSeen.set(Device.Scope, performance.now());
    } catch (error) {
      if (this.sockets.get(Device.Scope) !== socket) return;
      logger.debug('SCU-LAN10 scope unavailable', error);
      this.resetScope();
    }
  }

  private resetScope(): void {
    const socket = this.sockets.get(Device.Scope);
    if (!socket) return;
    this.scopeRetryAt = performance.now() + 5000;
    this.pending?.finish(new Error('SCU-LAN10 scope cancelled'));
    this.lastSeen.delete(Device.Scope);
    try { this.send(Device.Scope, Device.Scope, Message.Close, sessionPayload(this.sid!)); }
    catch (error) { logger.debug('SCU-LAN10 scope close failed', error); }
    this.sockets.delete(Device.Scope);
    socket.close();
  }

  heartbeat(): void {
    const body = sessionPayload(this.sid!);
    if (this.scopeSink && !this.sockets.has(Device.Scope) && performance.now() >= this.scopeRetryAt) {
      void this.openScope();
    }
    for (const [path, seen] of this.lastSeen) {
      if (path === Device.Scope) {
        if (performance.now() - this.scopeLastData > 10000) this.resetScope();
        else {
          try { this.send(path, path, Message.Health, body); }
          catch { this.resetScope(); }
        }
        continue;
      }
      if (performance.now() - seen > 10000) throw new Error('SCU-LAN10 heartbeat lost: ' + Device[path]);
      this.send(path, path, Message.Health, body);
    }
  }

  // After the handshake Hamlib owns the serial stream, including binary replies.
  attachCat(sink: (data: Buffer) => void): void {
    if (this.closed || this.pending || this.catSink) throw new Error('SCU-LAN10 CAT unavailable');
    this.catSink = sink;
  }

  writeCat(command: string): void {
    const body = sessionPayload(this.sid!, 8 + command.length);
    body.writeUInt16LE(++this.catId & 0xffff, 4);
    body.write(command, 8, 'latin1');
    if (command === 'TX1;') this.mayBeKeyed = true;
    if (command === 'TX0;') this.mayBeKeyed = false;
    this.send(Device.Cat, Device.Cat, Message.Data, body, true);
  }

  async query(command: string, pattern: RegExp, timeout = 900): Promise<string> {
    let result = '';
    await this.request(command.slice(0, 2), () => this.writeCat(command), (_, text) => {
      if (!text || !(pattern.test(text) || text === '?')) return false;
      result = text;
      return true;
    }, timeout);
    if (result === '?') throw new Error('SCU-LAN10 CAT rejected ' + command.slice(0, 2));
    return result;
  }

  async resolveRigModel(): Promise<number> {
    switch (this.config.model) {
      case 'FT-710': return 1049;
      case 'FTDX10': return 1042;
      case 'FTDX101': {
        // RemoteShare ModelParam.is_200W identifies the MP by ID0682.
        const id = await this.query('ID;', /^ID[0-9]{4}$/);
        return id === 'ID0682' ? 1044 : 1040;
      }
    }
  }

  sendAudio(samples: Float32Array): void {
    let i = 0;
    do {
      const mono = samples.length <= AUDIO_FRAME_SAMPLES ? samples : samples.subarray(i, i + AUDIO_FRAME_SAMPLES);
      const body = audioPayload(this.sid!, this.audioSeq++, this.config, mono);
      this.send(Device.Audio, Device.Audio, Message.Data, body, this.config.redundantAudio);
      i += AUDIO_FRAME_SAMPLES;
    } while (i < samples.length);
  }

  close(): void {
    if (this.closed) return;
    this.unsubscribeScope();
    this.pending?.finish(new Error('SCU-LAN10 session cancelled'));
    if (this.mayBeKeyed) {
      try { this.writeCat('TX0;'); }
      catch (error) { logger.warn('SCU-LAN10 release on close failed', error); }
    }
    try {
      if (this.sid !== undefined) {
        const logout = Buffer.alloc(9);
        logout[0] = 1;
        logout.writeUInt32LE(this.sid, 1);
        this.send(Device.Control, Device.Control, Message.Logout, logout);
      }
    } catch (error) {
      logger.debug('SCU-LAN10 logout failed', error);
    } finally {
      this.closed = true;
      for (const socket of this.sockets.values()) socket.close();
      this.sockets.clear();
    }
  }
}
