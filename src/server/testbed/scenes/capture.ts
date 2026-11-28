/**
 * `bun run testbed:capture` (docs/testbed/verification.md §6): the options,
 * the file names and the `index.md` beside each scene's captures. The script
 * itself (browser, server) is `scripts/testbed-capture.ts`.
 */
import type { SceneDefinition } from './index';

const THEMES = ['light', 'dark'] as const;
export type CaptureTheme = (typeof THEMES)[number];

interface CaptureSize {
  width: number;
  height: number;
}

export interface CaptureOptions {
  /** One scene; all when absent. */
  scene?: string;
  sizes: CaptureSize[];
  /** One more set with an agent holding the lease. */
  lease: boolean;
  /** `?view=` values, one set each; empty: the layout's default view (no `view` in the name). */
  views: string[];
  /** The whole page instead of the first view. */
  full: boolean;
  /** A running instance (the testbed's `prepare` is skipped). */
  url?: string;
  out: string;
}

const DEFAULT_SIZES = '1440x900,1024x768,390x844';

export const CAPTURE_USAGE = `bun run testbed:capture [options]

  --scene <name>      one scene (default: all)
  --widths <list>     sizes, default ${DEFAULT_SIZES}
  --lease             one more set with an agent holding the lease
  --views <list>      ?view= values, one set each (default: the layout's default view)
  --full              the whole page instead of the first view
  --url <base>        a running instance (the testbed's prepare is skipped)
  --out <dir>         where to write, default captures/`;

export class CaptureUsageError extends Error {}

function sizes(list: string): CaptureSize[] {
  return list.split(',').map((item) => {
    const match = /^(\d+)x(\d+)$/.exec(item.trim());
    if (!match) throw new CaptureUsageError(`--widths: '${item}' is not <width>x<height>`);
    return { width: Number(match[1]), height: Number(match[2]) };
  });
}

function names(flag: string, list: string): string[] {
  const items = list
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) throw new CaptureUsageError(`${flag}: give at least one value`);
  return items;
}

/** Throws `CaptureUsageError` on an unknown flag or a bad value. */
export function parseCaptureArgs(argv: readonly string[]): CaptureOptions {
  const options: CaptureOptions = {
    sizes: sizes(DEFAULT_SIZES),
    lease: false,
    views: [],
    full: false,
    out: 'captures',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new CaptureUsageError(`${flag} needs a value`);
      }
      index += 1;
      return next;
    };
    switch (flag) {
      case '--scene':
        options.scene = value();
        break;
      case '--widths':
        options.sizes = sizes(value());
        break;
      case '--lease':
        options.lease = true;
        break;
      case '--views':
        options.views = names('--views', value());
        break;
      case '--full':
        options.full = true;
        break;
      case '--url':
        options.url = value();
        break;
      case '--out':
        options.out = value();
        break;
      default:
        throw new CaptureUsageError(`unknown option ${flag}`);
    }
  }
  return options;
}

/** `<width>-<theme>[-<view>][-lease].png` */
export function captureFileName(
  width: number,
  theme: CaptureTheme,
  view: string | undefined,
  lease: boolean,
): string {
  return `${width}-${theme}${view === undefined ? '' : `-${view}`}${lease ? '-lease' : ''}.png`;
}

export interface CaptureShot {
  file: string;
  size: CaptureSize;
  theme: CaptureTheme;
  view?: string;
  lease: boolean;
}

/** Every shot one scene gets, in the order they are taken (the lease set last). */
export function captureShots(options: CaptureOptions): CaptureShot[] {
  const views: (string | undefined)[] = options.views.length === 0 ? [undefined] : options.views;
  const shots: CaptureShot[] = [];
  for (const lease of options.lease ? [false, true] : [false]) {
    for (const view of views) {
      for (const size of options.sizes) {
        for (const theme of THEMES) {
          shots.push({
            file: captureFileName(size.width, theme, view, lease),
            size,
            theme,
            ...(view === undefined ? {} : { view }),
            lease,
          });
        }
      }
    }
  }
  return shots;
}

/** `<out>/<scene>/index.md`: the scene's title, where it comes from, the files. Ready to paste in a PR. */
export function captureIndex(
  scene: SceneDefinition,
  shots: readonly CaptureShot[],
  options: CaptureOptions,
): string {
  const rows = shots.map(
    (shot) =>
      `| [${shot.file}](${shot.file}) | ${shot.size.width}×${shot.size.height} | ${shot.theme} | ${shot.view ?? '(기본)'} | ${shot.lease ? '에이전트' : '없음'} |`,
  );
  return [
    `# 장면 \`${scene.name}\``,
    '',
    scene.title,
    '',
    `- 근거: ${scene.spec}`,
    `- 화면 언어: ko, ${options.full ? '페이지 전체' : '첫 화면'}`,
    '',
    '| 파일 | 크기 | 테마 | 보기 | 락 |',
    '| ---- | ---- | ---- | ---- | -- |',
    ...rows,
    '',
  ].join('\n');
}
