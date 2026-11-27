import { scanContentWithRegex } from '@flagsight/core';
import { config } from '../../config';
import { LanguageScanner, ScannerCustomConfig, ScannerOutput } from './types';

export class RegexScanner implements LanguageScanner {
  readonly name = 'Python/Vue/Svelte Pattern Scanner';
  private readonly exts = new Set(['.py', '.vue', '.svelte']);

  supports(filePath: string): boolean {
    const idx = filePath.lastIndexOf('.');
    return idx >= 0 && this.exts.has(filePath.slice(idx).toLowerCase());
  }

  scan(
    filePath: string,
    relativePath: string,
    rawContent: string,
    customConfig?: ScannerCustomConfig
  ): ScannerOutput {
    return scanContentWithRegex(filePath, relativePath, rawContent, {
      customFlagMethods: [
        ...config.customFlagMethods,
        ...(customConfig?.customFlagMethods || []),
      ],
      customFlagReceivers: [
        ...config.customFlagReceivers,
        ...(customConfig?.customFlagReceivers || []),
      ],
      resolveConstants: false,
    });
  }
}
