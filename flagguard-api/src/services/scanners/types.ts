import { CodeFlagReference, DynamicReference } from '../../types/flagsight';

export interface ScannerOutput {
  references: CodeFlagReference[];
  dynamicReferences: DynamicReference[];
}

export interface LanguageScanner {
  readonly name: string;
  supports(filePath: string): boolean;
  scan(filePath: string, relativePath: string, content: string): ScannerOutput;
}
