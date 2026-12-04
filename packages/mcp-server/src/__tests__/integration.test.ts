import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = fileURLToPath(import.meta.url).split('/').slice(0, -1).join('/');

describe('integration: page_user over stdio + live server', async () => {
  let serverProcess: ChildProcess | null = null;
  let mcpClient: Client | null = null;
  let mcpTransport: StdioClientTransport | null = null;
  let serverUrl: string = '';
  const channelId = 'test-integration';
  const operatorToken = randomBytes(32).toString('hex');
  const testData = mkdtempSync(join(tmpdir(), 'signal99-mcp-test-'));
  const serverEnv = { ...process.env, HOME: testData, SIGNAL99_STATE_FILE: join(testData, 'pages.json'), HOST: '127.0.0.1', SIGNAL99_OPERATOR_TOKEN: operatorToken };
  for (const name of ['SIGNAL99_KIRO_BIN', 'SIGNAL99_KIRO_HOME', 'SIGNAL99_EVIDENCE_DIR']) {
    delete (serverEnv as NodeJS.ProcessEnv)[name];
  }

  beforeAll(async () => {
    // Step 1: Build and start the real apps/server on an ephemeral port
    const serverDir = join(__dirname, '../../../../apps/server');
    const distDir = join(serverDir, 'dist');

    // Check if dist exists; if not, build it
    try {
      const fs = await import('fs/promises');
      await fs.stat(distDir);
    } catch {
      // dist missing; build server first
      console.log('[integration] Building apps/server...');
      const { execSync } = await import('child_process');
      try {
        execSync('npm run build', { cwd: serverDir, stdio: 'pipe' });
      } catch (err) {
        console.error('[integration] Failed to build server:', err);
        throw new Error('Failed to build apps/server');
      }
    }

    // Start server on ephemeral port (PORT=0 to let OS choose)
    return new Promise<void>((resolve, reject) => {
      const env = { ...serverEnv, PORT: '0' };
      serverProcess = spawn('node', [join(distDir, 'index.js')], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'], // stdin, stdout, stderr
      });

      let serverOutput = '';
      let serverStarted = false;

      const stdout = serverProcess!.stdout!;
      const stderr = serverProcess!.stderr!;

      stdout.on('data', (chunk) => {
        serverOutput += chunk.toString();
      });

      stderr.on('data', (chunk) => {
        serverOutput += chunk.toString();
        // Look for port indicator in server output
        // The server uses console.log which goes to stdout, but let's also check stderr
      });

      // Server-side startup: it will log the port it's listening on or we detect it via health check
      // Since the server uses process.env.PORT, it will listen on the port we set.
      // But with PORT=0, the OS chooses. We need a different approach.
      // Let's spawn with a fixed port within test range
      const testPort = 9000 + Math.floor(Math.random() * 1000);
      
      serverProcess!.kill();
      
      // Restart with fixed port
      serverProcess = spawn('node', [join(distDir, 'index.js')], {
        env: { ...serverEnv, PORT: testPort.toString() },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      serverProcess!.on('error', (err) => {
        reject(new Error(`Failed to spawn server: ${err.message}`));
      });

      serverUrl = `http://127.0.0.1:${testPort}`;

      // Give the server a moment to start
      setTimeout(async () => {
        // Health check to verify server is up
        try {
          const response = await fetch(`${serverUrl}/api/health`);
          if (response.ok) {
            serverStarted = true;
            resolve();
          } else {
            reject(new Error(`Health check failed: ${response.status}`));
          }
        } catch (err) {
          reject(new Error(`Failed to reach server: ${err instanceof Error ? err.message : String(err)}`));
        }
      }, 500);

      // Timeout after 10 seconds
      const timeoutHandle = setTimeout(() => {
        reject(new Error('Server startup timeout'));
      }, 10000);

      serverProcess!.on('exit', () => {
        clearTimeout(timeoutHandle);
        if (!serverStarted) {
          reject(new Error('Server exited before becoming ready'));
        }
      });
    });
  }, 30000); // 30 second timeout for beforeAll

  afterAll(async () => {
    // Close MCP client
    if (mcpClient) {
      try {
        await mcpClient.close();
      } catch (err) {
        console.error('[integration] Error closing MCP client:', err);
      }
    }

    // Kill MCP process
    if (mcpTransport) {
      try {
        mcpTransport.close();
      } catch (err) {
        console.error('[integration] Error closing transport:', err);
      }
    }

    // Kill server process
    if (serverProcess) {
      return new Promise<void>((resolve) => {
        serverProcess!.on('exit', () => resolve());
        serverProcess!.kill();
        setTimeout(() => {
          if (!serverProcess?.killed) {
            serverProcess?.kill('SIGKILL');
          }
          resolve();
        }, 2000);
      });
    }
  });

  it('calls page_user tool with PASS 911 and verifies signal in channel stream', async () => {
    expect(serverUrl).toBeTruthy();

    // Skip if stdio spawn is unavailable
    let supportsStdioSpawn = true;
    try {
      // Test spawn availability by trying to spawn a simple command
      const testSpawn = spawn('node', ['--version']);
      testSpawn.kill();
    } catch {
      supportsStdioSpawn = false;
    }

    if (!supportsStdioSpawn) {
      console.log('[integration] Skipping: stdio spawn unavailable in this environment');
      return;
    }

    // Set webhook URL for the MCP server
    const webhookUrl = `${serverUrl}/api/signal/${channelId}`;

    // Step 2: Spawn the real MCP server over stdio
    const mcpDir = join(__dirname, '../..');
    const mcpDistIndex = join(mcpDir, 'dist/index.js');

    // Verify MCP dist exists
    try {
      const fs = await import('fs/promises');
      await fs.stat(mcpDistIndex);
    } catch {
      throw new Error(`MCP server dist not found at ${mcpDistIndex}`);
    }

    // Create transport and client
    mcpTransport = new StdioClientTransport({
      command: 'node',
      args: [mcpDistIndex],
      env: {
        ...process.env,
        SIGNAL99_WEBHOOK_URL: webhookUrl,
      },
    });

    mcpClient = new Client(
      { name: 'integration-test-client', version: '1.0.0' },
      { capabilities: {} }
    );

    // Connect to MCP server
    await mcpClient.connect(mcpTransport);

    try {
      // Step 3: Call page_user tool with Stripe 504 summary
      const toolResult = await mcpClient.callTool({
        name: 'page_user',
        arguments: {
          summary: 'Stripe payment 504 timeout - prod checkout down',
        },
      });

      expect(toolResult.isError).toBe(false);
      expect(toolResult.content).toBeDefined();

      // Narrow the type: toolResult.content is an array of content objects
      const content = toolResult.content as Array<{ type: string; text: string }>;
      expect(Array.isArray(content)).toBe(true);
      expect(content.length).toBeGreaterThan(0);

      const resultText = content[0];
      expect(resultText.type).toBe('text');

      // Step 4: Parse and assert the result
      const parsed = JSON.parse(resultText.text);

      expect(parsed.decision).toBe('PENDING');
      expect(parsed.urgency_code).toBe('');
      expect(parsed.pager_text).toBe('');
      expect(parsed.signal_id).toBeTruthy();
      expect(parsed.channel).toBe(channelId);

      // Step 5: Verify signal is visible in the channel SSE init snapshot
      // Open a stream to get the init event
      const streamResponse = await fetch(
        `${serverUrl}/api/stream/${channelId}`
      );

      expect(streamResponse.ok).toBe(true);
      expect(streamResponse.headers.get('content-type')).toContain(
        'text/event-stream'
      );

      // Parse SSE events from the response body
      const streamBody = streamResponse.body;
      expect(streamBody).toBeTruthy();

      // We need to read the SSE stream and find the init event
      // SSE format: "event: <type>\ndata: <json>\n\n"
      let initEvent: {
        signals: Array<{
          id: string;
          triage?: { urgency_code: string };
        }>;
      } | null = null;
      let streamEnded = false;

      const reader = streamBody!.getReader();
      const textDecoder = new TextDecoder();

      let buffer = '';
      let currentEventType = '';
      let currentEventData = '';

      const readChunk = async (): Promise<void> => {
        const { done, value } = await reader.read();

        if (done) {
          streamEnded = true;
          return;
        }

        buffer += textDecoder.decode(value, { stream: true });

        // Parse SSE events from buffer
        const lines = buffer.split('\n');
        buffer = lines[lines.length - 1]; // Keep incomplete line in buffer

        for (let i = 0; i < lines.length - 1; i++) {
          const line = lines[i]!;

          if (line.startsWith('event: ')) {
            currentEventType = line.slice(7);
          } else if (line.startsWith('data: ')) {
            currentEventData = line.slice(6);
          } else if (line === '') {
            // End of event
            if (currentEventType === 'init' && currentEventData) {
              try {
                initEvent = JSON.parse(currentEventData);
              } catch (err) {
                // Ignore parse errors
              }
              streamEnded = true;
            }
            currentEventType = '';
            currentEventData = '';
          }
        }
      };

      // Read SSE stream until init event is received (with timeout)
      const streamTimeout = new Promise<void>((resolveTimeout, rejectTimeout) => {
        const timeoutHandle = setTimeout(() => {
          reader.cancel().catch(() => {
            /* ignore */
          });
          rejectTimeout(
            new Error('SSE stream timeout: init event not received within 5s')
          );
        }, 5000);

        (async () => {
          try {
            while (!streamEnded && !initEvent) {
              await readChunk();
            }
            clearTimeout(timeoutHandle);
            resolveTimeout();
          } catch (err) {
            clearTimeout(timeoutHandle);
            rejectTimeout(err);
          }
        })();
      });

      await streamTimeout;

      // Cancel the stream reader
      reader.cancel().catch(() => {
        /* ignore */
      });

      // Assert init event contains the signal
      expect(initEvent).toBeTruthy();
      expect(initEvent!.signals).toBeDefined();
      expect(Array.isArray(initEvent!.signals)).toBe(true);

      const signal = initEvent!.signals.find(
        (s: any) => s.id === parsed.signal_id
      );
      expect(signal).toBeTruthy();
      expect(signal?.triage).toBeTruthy();
      expect(signal?.triage?.urgency_code).toBe('');
    } finally {
      // Clean up MCP client
      if (mcpClient) {
        await mcpClient.close();
      }
    }
  }, 30000); // 30 second timeout for the test

  it('delivers four authenticated local operator codes and keeps ordinary hints advisory', async () => {
    const channel = 'test-operator';
    const headers = { 'Content-Type': 'application/json' };
    const post = (path: string, body: object, token?: string) => fetch(serverUrl + path, {
      method: 'POST',
      headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const payload = { source: 'kiro-operator', sender: 'mcp:page_user', urgency_hint: '200', content: 'SIGNAL-99 READY', dedup_key: 'operator:200' };
    expect((await post(`/api/operator/page/${channel}`, payload)).status).toBe(401);
    expect((await post(`/api/operator/page/${channel}`, payload, 'wrong-token')).status).toBe(401);
    const ordinary = await post(`/api/signal/${channel}`, payload, operatorToken);
    expect(await ordinary.json()).toMatchObject({ triage: { decision: 'PENDING' } });

    const client = new Client({ name: 'operator-integration', version: '1.0.0' }, { capabilities: {} });
    const env = { ...process.env, SIGNAL99_WEBHOOK_URL: `${serverUrl}/api/signal/${channel}`,
      SIGNAL99_OPERATOR_TOKEN: operatorToken };
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(__dirname, '../../dist/index.js'), '--presence', 'operator'],
      env,
    }));
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(false);
        const content = result.content as Array<{ text: string }>;
        return JSON.parse(content[0].text);
      };
      expect(await call('check_page', {})).toMatchObject({ pending: 0, pages: [] });
      const codes = [['911', 'PROD OFFLINE'], ['404', 'CHOOSE A OR B'], ['200', 'SIGNAL-99 READY'], ['001', 'CALL ME']];
      for (const [code, summary] of codes) {
        const args = { urgency_hint: code, summary, dedup_key: `operator:${code}` };
        const first = await call('page_user', args);
        expect(first).toMatchObject({ decision: 'PASS', urgency_code: code, pager_text: summary, channel });
        expect(await call('page_user', args)).toMatchObject({ duplicate: true, signal_id: first.signal_id });
        expect((await post(`/api/pages/${channel}/${first.signal_id}/ack`, {})).status).toBe(200);
        expect(await call('check_page', { signal_id: first.signal_id })).toMatchObject({
          page: { signalId: first.signal_id, state: 'acked', text: summary, code },
        });
        expect((await fetch(`${serverUrl}/api/pages/other?id=${first.signal_id}`)).status).toBe(404);
      }
      const firstRead = await call('check_page', {});
      expect(firstRead.pending).toBe(4);
      expect(firstRead.pages.map((page: { state: string }) => page.state)).toEqual(Array(4).fill('acked'));
      expect(await call('check_page', {})).toEqual(firstRead);
    } finally {
      await client.close();
    }
  });
});
