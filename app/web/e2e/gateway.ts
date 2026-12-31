import { createServer, type Server } from 'node:http';

/** One account of the host's, as the calendar gateway knows it. */
export interface Account {
  connectionId: string;
  email: string;
  calendars: string[];
  /** Its calendars cannot be listed right now. */
  broken?: boolean;
}

/** Stands in for the calendar gateway: just enough of it for settings and bookings. */
export class Gateway {
  accounts: Account[] = [];
  /** The names of the events that were written. */
  readonly events: string[] = [];
  /** Writing an event waits for this. */
  writing: Promise<unknown> = Promise.resolve();

  private constructor(private readonly server: Server) {}

  static async listen(port: number): Promise<Gateway> {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        const ask = JSON.parse(body || '{}') as {
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: Record<string, string> };
        };
        if (ask.id === undefined) return void res.writeHead(202).end();
        let result: unknown = { protocolVersion: '2025-06-18', capabilities: {} };
        if (ask.method === 'tools/call') {
          const answer = await gateway
            .answer(ask.params?.name, ask.params?.arguments ?? {}, req.headers['x-redbtn-connection-id'])
            .catch((error: Error) => error);
          const isError = answer instanceof Error;
          const text = JSON.stringify(isError ? { message: answer.message } : answer);
          result = { isError, content: [{ type: 'text', text }] };
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: ask.id, result }));
      });
    });
    const gateway = new Gateway(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    return gateway;
  }

  get url(): string {
    const address = this.server.address();
    return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }

  private async answer(tool: string | undefined, args: Record<string, string>, connection: unknown) {
    const account = this.accounts.find((a) => a.connectionId === connection);
    switch (tool) {
      case 'google_accounts_list':
        return {
          accounts: this.accounts.map(({ connectionId, email }, i) => ({
            connectionId, email, isDefault: i === 0, status: 'active',
          })),
        };
      case 'gcal_calendarlist_list':
        if (!account || account.broken) throw new Error('cannot be read');
        return {
          items: account.calendars.map((id, i) => ({ id, summary: id, primary: i === 0, accessRole: 'owner' })),
        };
      case 'gcal_freebusy_query':
        return { calendars: {} };
      case 'gcal_events_insert':
        await this.writing;
        this.events.push(args.summary ?? '');
        return { id: `event-${this.events.length}` };
      default:
        throw new Error(`no such tool here: ${tool}`);
    }
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
