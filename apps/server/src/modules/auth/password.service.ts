import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/** Argon2id with OWASP-recommended parameters (19 MiB memory, 2 iterations, 1 lane). */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Burns comparable CPU when the user doesn't exist, so response time doesn't reveal accounts. */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('qa-dummy-password-for-timing');
    await this.verify(await this.dummyHash, password);
  }
}
