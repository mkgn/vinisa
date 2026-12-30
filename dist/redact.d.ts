export interface RedactionResult {
    text: string;
    count: number;
}
export declare function redactSecrets(input: string, extraTerms?: string[]): RedactionResult;
