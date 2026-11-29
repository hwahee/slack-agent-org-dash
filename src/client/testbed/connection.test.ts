import { describe, expect, test } from 'bun:test';

import {
  claudeMdSnippet,
  mcpJsonSnippet,
  mcpServerName,
  workerCommand,
  workerUrl,
} from './connection';

const manifest = {
  name: 'testbed-llm',
  publicUrl: 'http://testbed.example:40100',
  control: { rest: '/testbed/api', mcp: '/testbed/mcp', ws: '/testbed/ws' },
  cores: [
    {
      id: 'llm',
      endpoints: [{ name: 'openai', protocol: 'http', url: 'http://testbed.example:40101' }],
    },
  ],
};

describe('.mcp.json snippet', () => {
  test('without a control token: just the URL under publicUrl', () => {
    expect(JSON.parse(mcpJsonSnippet({ ...manifest, auth: { control: 'none' } }))).toEqual({
      mcpServers: {
        'tb-llm': { type: 'http', url: 'http://testbed.example:40100/testbed/mcp' },
      },
    });
  });

  test('with a control token: the Bearer header reads it from the env', () => {
    expect(JSON.parse(mcpJsonSnippet({ ...manifest, auth: { control: 'bearer' } }))).toEqual({
      mcpServers: {
        'tb-llm': {
          type: 'http',
          url: 'http://testbed.example:40100/testbed/mcp',
          headers: { Authorization: 'Bearer ${TESTBED_CONTROL_TOKEN}' },
        },
      },
    });
  });

  test('the server name drops a leading "testbed-"', () => {
    expect(mcpServerName('testbed-base')).toBe('tb-base');
    expect(mcpServerName('echo')).toBe('tb-echo');
  });
});

describe('CLAUDE.md snippet', () => {
  test('names the MCP server, the basic flow and every data-plane address', () => {
    const text = claudeMdSnippet({ ...manifest, auth: { control: 'none' } });
    expect(text).toContain('`tb-llm`');
    expect(text).toContain('http://testbed.example:40100/testbed/mcp');
    expect(text).toContain(
      '`testbed_info` → `start_run` → 제품 작업 → `check` → `end_run` → `release_control`',
    );
    expect(text).toContain('- llm openai: http://testbed.example:40101');
  });
});

describe('remote workers', () => {
  test('the worker URL is publicUrl as ws:// or wss:// with /testbed/workers', () => {
    expect(workerUrl({ publicUrl: 'http://testbed.example:40100' })).toBe(
      'ws://testbed.example:40100/testbed/workers',
    );
    expect(workerUrl({ publicUrl: 'https://testbed.example' })).toBe(
      'wss://testbed.example/testbed/workers',
    );
  });

  test('the command per worker core; with a control token, only a reference to it', () => {
    const open = { publicUrl: 'http://h:40000', auth: { control: 'none' as const } };
    expect(workerCommand(open, ['py-echo-remote'])).toBe(
      'python3 -m testbed_core.worker <core-file.py> --url ws://h:40000/testbed/workers --core py-echo-remote',
    );
    const closed = { ...open, auth: { control: 'bearer' as const } };
    const command = workerCommand(closed, ['a', 'b']);
    expect(command.split('\n')).toHaveLength(2);
    expect(command).toStartWith('TESTBED_CONTROL_TOKEN="${TESTBED_CONTROL_TOKEN}" python3 -m');
    expect(command).toContain('--core b');
  });
});
