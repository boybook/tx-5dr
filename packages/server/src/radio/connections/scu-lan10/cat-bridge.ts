import { createServer, type Socket } from 'node:net';
import type { ScuLan10Session } from './session.js';

// Hamlib opens a serial backend's rig_pathname as raw TCP. Only one local
// driver can attach, and the listener is retired as soon as it does.
export class ScuCatBridge {
  private readonly server = createServer(socket => this.attach(socket));
  private socket?: Socket;
  private closed = false;
  private remainder = '';

  constructor(private readonly session: ScuLan10Session, private readonly fail: (error: Error) => void) {}

  listen(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.once('close', () => reject(new Error('SCU-LAN10 CAT bridge closed')));
      this.server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
        const address = this.server.address();
        if (!address || typeof address === 'string' || this.closed) {
          this.server.close();
          reject(new Error('SCU-LAN10 CAT bridge unavailable'));
          return;
        }
        resolve('127.0.0.1:' + address.port);
      });
    });
  }

  private attach(socket: Socket): void {
    if (this.closed || this.socket) { socket.destroy(); return; }
    this.socket = socket;
    this.server.close();
    socket.setNoDelay(true);
    const fail = (error: Error) => { if (!this.closed) this.fail(error); };
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('SCU-LAN10 CAT driver disconnected')));
    this.session.attachCat(data => {
      if (this.closed) return;
      if (socket.writableLength > 65536) return fail(new Error('SCU-LAN10 CAT driver stalled'));
      socket.write(data);
    });
    socket.on('data', data => {
      if (this.closed) return;
      // TCP reads can split a command or contain multiple writes. Preserve
      // command boundaries so redundant UDP copies share one sequence ID.
      const commands = (this.remainder + data.toString('latin1')).split(';');
      this.remainder = commands.pop()!;
      try {
        if (this.remainder.length > 1024) throw new Error('SCU-LAN10 CAT frame overflow');
        for (const command of commands) {
          if (!command) continue;
          if (command.length > 1024) throw new Error('SCU-LAN10 CAT command overflow');
          this.session.writeCat(command + ';');
        }
      } catch (error) { fail(error as Error); }
    });
  }

  close(): void {
    this.closed = true;
    if (this.server.listening) this.server.close();
    this.socket?.destroy();
  }
}
