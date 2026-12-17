/**
 * Who has the machine (S-019): any number of sessions share it, a speed measurement has it to itself.
 * Chromium takes all the processor it can get, so a page that is measured while others are being
 * rendered comes out slower than it is.
 *
 * First come, first served: whoever needs the machine alone waits for what is running now, and whoever
 * comes after that waits behind them. So work that has a turn must never wait for another one.
 */
export class Turns {
  private sharing = 0;
  private taken = false;
  private readonly waiting: { alone: boolean; start: () => void }[] = [];

  /** Waits until the machine may be shared; the answer ends the turn. */
  async enter(): Promise<() => void> {
    await this.turn(false);
    let over = false;
    return () => {
      if (!over) {
        over = true;
        this.sharing -= 1;
        this.next();
      }
    };
  }

  /** Runs `work` next to that of others. */
  async share<T>(work: () => Promise<T>): Promise<T> {
    const leave = await this.enter();
    try {
      return await work();
    } finally {
      leave();
    }
  }

  /** Runs `work` while nothing else does. */
  async alone<T>(work: () => Promise<T>): Promise<T> {
    await this.turn(true);
    try {
      return await work();
    } finally {
      this.taken = false;
      this.next();
    }
  }

  private turn(alone: boolean): Promise<void> {
    return new Promise((start) => {
      this.waiting.push({ alone, start });
      this.next();
    });
  }

  /** Starts whoever is first in line, and everybody right behind them who can join. */
  private next(): void {
    for (;;) {
      const first = this.waiting[0];
      if (!first || this.taken || (first.alone && this.sharing > 0)) {
        return;
      }
      this.waiting.shift();
      if (first.alone) {
        this.taken = true;
      } else {
        this.sharing += 1;
      }
      first.start();
    }
  }
}
