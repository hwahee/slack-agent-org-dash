import { describe, expect, test } from 'bun:test';

import {
  CaptureUsageError,
  captureFileName,
  captureIndex,
  captureShots,
  parseCaptureArgs,
} from './capture';
import { defineScene } from './index';

describe('testbed:capture options', () => {
  test('defaults: three sizes, no lease, the default view, the first view, captures/', () => {
    expect(parseCaptureArgs([])).toEqual({
      sizes: [
        { width: 1440, height: 900 },
        { width: 1024, height: 768 },
        { width: 390, height: 844 },
      ],
      lease: false,
      views: [],
      full: false,
      out: 'captures',
    });
  });

  test('every option', () => {
    expect(
      parseCaptureArgs([
        '--scene',
        'sample-busy',
        '--widths',
        '800x600',
        '--lease',
        '--views',
        'live, history',
        '--full',
        '--url',
        'http://localhost:40000',
        '--out',
        'shots',
      ]),
    ).toEqual({
      scene: 'sample-busy',
      sizes: [{ width: 800, height: 600 }],
      lease: true,
      views: ['live', 'history'],
      full: true,
      url: 'http://localhost:40000',
      out: 'shots',
    });
  });

  test('a bad size, a missing value or an unknown option is a usage error', () => {
    expect(() => parseCaptureArgs(['--widths', '1440'])).toThrow(CaptureUsageError);
    expect(() => parseCaptureArgs(['--scene'])).toThrow('--scene needs a value');
    expect(() => parseCaptureArgs(['--scene', '--lease'])).toThrow('--scene needs a value');
    expect(() => parseCaptureArgs(['--views', ','])).toThrow(CaptureUsageError);
    expect(() => parseCaptureArgs(['--wide'])).toThrow('unknown option --wide');
  });

  test('file names: <width>-<theme>[-<view>][-lease].png', () => {
    expect(captureFileName(1440, 'light', undefined, false)).toBe('1440-light.png');
    expect(captureFileName(390, 'dark', 'history', true)).toBe('390-dark-history-lease.png');
  });

  test('6 shots by default, 12 with the lease, one set per view', () => {
    expect(captureShots(parseCaptureArgs([])).map((shot) => shot.file)).toEqual([
      '1440-light.png',
      '1440-dark.png',
      '1024-light.png',
      '1024-dark.png',
      '390-light.png',
      '390-dark.png',
    ]);
    const leased = captureShots(parseCaptureArgs(['--lease']));
    expect(leased).toHaveLength(12);
    expect(leased.slice(6).every((shot) => shot.lease && shot.file.endsWith('-lease.png'))).toBe(
      true,
    );
    const views = captureShots(
      parseCaptureArgs(['--views', 'live,history', '--widths', '1440x900']),
    );
    expect(views.map((shot) => shot.file)).toEqual([
      '1440-light-live.png',
      '1440-dark-live.png',
      '1440-light-history.png',
      '1440-dark-history.png',
    ]);
  });

  test('index.md: the title, where it comes from, every file', () => {
    const scene = defineScene({
      name: 'busy',
      title: '연결 3개',
      spec: 'docs/spec.md §10.1 장면 1',
      setup: () => Promise.resolve(),
    });
    const options = parseCaptureArgs(['--lease', '--widths', '390x844']);
    const index = captureIndex(scene, captureShots(options), options);
    expect(index).toContain('# 장면 `busy`');
    expect(index).toContain('연결 3개');
    expect(index).toContain('- 근거: docs/spec.md §10.1 장면 1');
    expect(index).toContain(
      '| [390-dark-lease.png](390-dark-lease.png) | 390×844 | dark | (기본) | 에이전트 |',
    );
    expect(index.match(/\.png\]/g)).toHaveLength(4);
  });
});
