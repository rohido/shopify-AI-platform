import { describe, expect, it } from 'vitest';
import { Turns } from '../src/index.js';

/** Work that runs until it is told to end, and notes when it started and ended. */
function pieceOfWork(name: string, log: string[]) {
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  return {
    end: () => end(),
    run: async () => {
      log.push(`${name} starts`);
      await ended;
      log.push(`${name} ends`);
    },
  };
}

/** Lets everything that can go on do so. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('turns at the machine (S-019)', () => {
  it('shares it between sessions, and gives it to a measurement alone', async () => {
    const turns = new Turns();
    const log: string[] = [];
    const [one, two, measurement, late] = ['one', 'two', 'measurement', 'late'].map((name) =>
      pieceOfWork(name, log),
    ) as [
      ReturnType<typeof pieceOfWork>,
      ReturnType<typeof pieceOfWork>,
      ReturnType<typeof pieceOfWork>,
      ReturnType<typeof pieceOfWork>,
    ];
    const all = Promise.all([
      turns.share(one.run),
      turns.share(two.run),
      turns.alone(measurement.run),
      // Comes after the measurement asked, so it doesn't get in before it.
      turns.share(late.run),
    ]);
    await settled();
    expect(log).toEqual(['one starts', 'two starts']);
    one.end();
    await settled();
    expect(log.at(-1)).toBe('one ends');
    two.end();
    await settled();
    expect(log.slice(3)).toEqual(['two ends', 'measurement starts']);
    measurement.end();
    await settled();
    expect(log.slice(5)).toEqual(['measurement ends', 'late starts']);
    late.end();
    await all;
  });

  it('lets two measurements run one after the other, whatever becomes of the first', async () => {
    const turns = new Turns();
    const log: string[] = [];
    const failing = turns.alone(async () => {
      log.push('first');
      await settled();
      log.push('first fails');
      throw new Error('Lighthouse gave up');
    });
    const second = turns.alone(async () => {
      log.push('second');
      return 'measured';
    });
    await expect(failing).rejects.toThrow('gave up');
    await expect(second).resolves.toBe('measured');
    expect(log).toEqual(['first', 'first fails', 'second']);
    // Nobody is left inside.
    await expect(turns.share(async () => 'in')).resolves.toBe('in');
  });

  it('counts whoever leaves twice once', async () => {
    const turns = new Turns();
    const leave = await turns.enter();
    const other = await turns.enter();
    leave();
    leave();
    let alone = false;
    const measured = turns.alone(async () => {
      alone = true;
    });
    await settled();
    expect(alone).toBe(false);
    other();
    await measured;
    expect(alone).toBe(true);
  });
});
