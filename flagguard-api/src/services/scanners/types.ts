import { CodeFlagReference, DynamicReference } from '../../types/flagsight';

export interface ScannerCustomConfig {
  customFlagMethods?: string[];
  customFlagReceivers?: string[];
}

export interface ScannerOutput {
  references: CodeFlagReference[];
  dynamicReferences: DynamicReference[];
}

export interface LanguageScanner {
  readonly name: string;
  supports(filePath: string): boolean;
  scan(
    filePath: string,
    relativePath: string,
    content: string,
    customConfig?: ScannerCustomConfig
  ): ScannerOutput;
}
