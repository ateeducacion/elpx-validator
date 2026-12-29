// The types of js/cli.js, written by hand: tests/types.test.ts checks them against the code.
import type { AssetSummary, Counts, Finding, Format, IdeviceSummary, Metadata } from './validator';

export interface EdiaCriterion {
    id: string;
    section: string;
    title: string;
    description: string;
    validationType: 'automatic' | 'heuristic' | 'manual';
    links: { label: string; url: string }[];
    sectionLabel: string;
    sectionIcon: string;
    status: 'green' | 'orange' | 'red';
    statusLabel: string;
    evidence: string;
    details: string;
    recommendation: string;
}

/** The report that `--json` prints, without its `file`. */
export interface ValidationResult {
    format: Format;
    verdict: 'valid' | 'valid-with-warnings' | 'invalid';
    counts: Counts;
    findings: Finding[];
    metadata: Metadata | null;
    /** The titles of the pages. */
    pages: string[];
    ideviceSummary: IdeviceSummary | null;
    assetSummary: AssetSummary | null;
    /** Only with the `edia` option. */
    edia?: { green: number; orange: number; red: number; criteria: EdiaCriterion[] };
}

/** Validate the bytes of a package. A file that is not a ZIP is an 'invalid' result, not an error. */
export function validateBuffer(data: ArrayBuffer | Uint8Array, options?: { edia?: boolean }): Promise<ValidationResult>;

/** Run the command with these arguments. Gives the exit status. */
export function main(
    argv: string[],
    io: {
        stdout(text: string): void;
        stderr(text: string): void;
        env: Record<string, string | undefined>;
        color: boolean;
    }
): Promise<number>;

export const EXIT: { OK: 0; INVALID: 1; ERROR: 2 };
