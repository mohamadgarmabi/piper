import * as path from 'node:path';
import { PIPER_DIR } from './artifact-store.js';
import { PiperError } from './errors.js';
import { exists, readJson, writeJsonAtomic } from './fs-utils.js';

export const CHANNEL_DIR = `${PIPER_DIR}/channels`;

export interface ChannelEntry {
  version: string;
  integrity: string;
  promotedAt: string;
}

export type ChannelState = Record<string, ChannelEntry>;

/**
 * Release channels (dev -> staging -> production). A channel is a pointer
 * from package name to an existing artifact; promotion copies the pointer, so
 * artifact identity (integrity) is preserved across channels.
 */
export class ChannelManager {
  constructor(
    readonly workspaceRoot: string,
    readonly channels: string[],
  ) {}

  private file(channel: string) {
    return path.join(this.workspaceRoot, CHANNEL_DIR, `${channel}.json`);
  }

  assertKnown(channel: string) {
    if (!this.channels.includes(channel)) {
      throw new PiperError(`Unknown channel "${channel}". Configured channels: ${this.channels.join(', ')}`);
    }
  }

  async read(channel: string): Promise<ChannelState> {
    this.assertKnown(channel);
    const f = this.file(channel);
    return (await exists(f)) ? readJson<ChannelState>(f) : {};
  }

  /** The channel a package must already be in before promotion to `channel`. */
  previous(channel: string): string | null {
    const i = this.channels.indexOf(channel);
    return i > 0 ? this.channels[i - 1]! : null;
  }

  async set(channel: string, pkg: string, entry: ChannelEntry): Promise<void> {
    const state = await this.read(channel);
    state[pkg] = entry;
    await writeJsonAtomic(this.file(channel), state);
  }
}
