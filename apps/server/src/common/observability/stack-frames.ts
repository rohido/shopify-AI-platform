/** One line of a stack trace, as Sentry's event format names the parts. */
export interface StackFrame {
  function: string;
  filename: string;
  lineno?: number;
  colno?: number;
  /** Our own code, as opposed to dependencies and the runtime. */
  in_app: boolean;
}

/** `at name (file:line:col)` or `at file:line:col` (V8), and `name@file:line:col` (Firefox, Safari). */
const V8 =
  /^\s*at (?:(?:async )?(.*?) \()?((?:file|https?|node|webpack-internal):.*?|\/.*?|<anonymous>)(?::(\d+):(\d+))?\)?$/;
const GECKO = /^(.*?)@((?:file|https?):.*?|\/.*?):(\d+):(\d+)$/;

const isOwn = (filename: string): boolean =>
  !/node_modules|^node:|^<anonymous>$/.test(filename) || /node_modules\/.*@qa\//.test(filename);

/** Deployment paths and query strings say nothing about the error and may say too much. */
const shorten = (filename: string): string =>
  filename
    .replace(/^file:\/\//, '')
    .replace(/[?#].*$/, '')
    .replace(/^.*\/node_modules\/\.pnpm\/[^/]+\/node_modules\//, 'node_modules/');

/** The frames of an error's stack, outermost call first, as Sentry expects them. */
export function stackFrames(stack: string | undefined, limit = 50): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of (stack ?? '').split('\n')) {
    const match = V8.exec(line) ?? GECKO.exec(line);
    const [, name, filename, lineno, colno] = match ?? [];
    if (filename === undefined) {
      continue;
    }
    frames.push({
      function: name || '<anonymous>',
      filename: shorten(filename),
      ...(lineno ? { lineno: Number(lineno) } : {}),
      ...(colno ? { colno: Number(colno) } : {}),
      in_app: isOwn(filename),
    });
    if (frames.length === limit) {
      break;
    }
  }
  return frames.reverse();
}
