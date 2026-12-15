import { describe, expect, it } from 'vitest';
import { stackFrames } from './stack-frames.js';

describe('stackFrames', () => {
  it('reads V8 stacks, outermost call first, and tells our code from dependencies', () => {
    const stack = [
      'TypeError: Cannot read properties of undefined',
      '    at AuditService.load (/app/dist/modules/audit.service.js:42:17)',
      '    at async Promise.all (index 0)',
      '    at async run (file:///app/node_modules/.pnpm/bullmq@6.7.10_pg@8/node_modules/bullmq/dist/esm/worker.js:10:5)',
      '    at parse (file:///app/node_modules/.pnpm/@qa+engine@file+packages+engine/node_modules/@qa/engine/dist/rules.js:7:3)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)',
    ].join('\n');
    expect(stackFrames(stack)).toEqual([
      {
        function: 'process.processTicksAndRejections',
        filename: 'node:internal/process/task_queues',
        lineno: 104,
        colno: 5,
        in_app: false,
      },
      {
        function: 'parse',
        filename: 'node_modules/@qa/engine/dist/rules.js',
        lineno: 7,
        colno: 3,
        in_app: true,
      },
      {
        function: 'run',
        filename: 'node_modules/bullmq/dist/esm/worker.js',
        lineno: 10,
        colno: 5,
        in_app: false,
      },
      {
        function: 'AuditService.load',
        filename: '/app/dist/modules/audit.service.js',
        lineno: 42,
        colno: 17,
        in_app: true,
      },
    ]);
  });

  it('reads stacks of other browsers and leaves query strings out', () => {
    expect(
      stackFrames('render@https://app.example.com/_next/static/chunks/a.js?token=abc:1:200\n@:0'),
    ).toEqual([
      {
        function: 'render',
        filename: 'https://app.example.com/_next/static/chunks/a.js',
        lineno: 1,
        colno: 200,
        in_app: true,
      },
    ]);
  });

  it('makes nothing up without a stack, and stops at the limit', () => {
    expect(stackFrames(undefined)).toEqual([]);
    expect(stackFrames('just a message')).toEqual([]);
    const deep = Array.from({ length: 80 }, (_, i) => `    at f${i} (/app/a.js:${i + 1}:1)`);
    expect(stackFrames(deep.join('\n'))).toHaveLength(50);
  });
});
