import { describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as formatsModule from '../scripts/tds/formats.mjs';

const releaseProblems = formatsModule.releaseProblems as (log: string, latex: Buffer) => string[];
const formatProblems = formatsModule.formatProblems as (log: string, latex: Buffer) => string[];

/** The lines of a latex.ltx that name its release. */
const latex = (date: string, patch: number) =>
  Buffer.from(
    `\\def\\fmtname{LaTeX2e}\n\\edef\\fmtversion\n     {${date}}\n\\def\\patch@level{${patch}}\n`,
  );
/** What an engine writes when it starts with the format of a release. */
const log = (release: string) =>
  `This is pdfTeX (preloaded format=pdflatex)\n**main.tex\n(./main.tex\n${release}\nL3 programming layer\n)`;
const PATCHED = 'LaTeX2e <2023-11-01> patch level 1';

describe('the release of LaTeX in a format', () => {
  it('is the one of the packages', () => {
    expect(releaseProblems(log(PATCHED), latex('2023-11-01', 1))).toEqual([]);
    expect(releaseProblems(log('LaTeX2e <2023-11-01>'), latex('2023-11-01', 0))).toEqual([]);
  });

  it('is no development version, not even next to its own packages', () => {
    const named = 'LaTeX2e <2024-06-01> pre-release-0 (develop 2026-12-29 branch)';
    for (const release of [latex('2023-11-01', 1), latex('2024-06-01', 0)]) {
      expect(releaseProblems(log(named), release)).toEqual([`a development version: ${named}`]);
    }
  });

  it('is neither older nor on another patch level', () => {
    const of = (name: string) => [
      `the format is ${name}, but the packages are LaTeX2e <2023-11-01> patch level 1`,
    ];
    for (const name of [
      'LaTeX2e <2022-11-01> patch level 1',
      'LaTeX2e <2023-11-01>',
      'LaTeX2e <2023-11-01> patch level 11',
    ]) {
      expect(releaseProblems(log(name), latex('2023-11-01', 1)), name).toEqual(of(name));
    }
  });

  it('is not the one that a document goes back to', () => {
    const older = 'LaTeX2e <2022-06-01> patch level 1';
    expect(releaseProblems(log(`${PATCHED}\n${older}`), latex('2023-11-01', 1))).toEqual([]);
    expect(releaseProblems(log(`${older}\n${PATCHED}`), latex('2023-11-01', 1))).toHaveLength(1);
  });

  it('has to be known', () => {
    expect(releaseProblems('This is pdfTeX', latex('2023-11-01', 1))).toEqual([
      'the log names no release of LaTeX',
    ]);
    expect(() => releaseProblems(log(PATCHED), Buffer.from('% nothing'))).toThrow(
      /names no release/,
    );
  });
});

describe('the log of building a format', () => {
  const problems = (text: string) => formatProblems(text, latex('2023-11-01', 1));

  it('has to be there, with the release and without an error', () => {
    expect(problems(log(PATCHED))).toEqual([]);
    expect(problems('')).toEqual(['no log']);
    expect(problems('This is pdfTeX')).toEqual(['the log names no release of LaTeX']);
    expect(problems(`${log(PATCHED)}\n! Undefined control sequence.\nl.1 \\x`)).toEqual([
      'TeX error in the log: ! Undefined control sequence.',
    ]);
    expect(problems(`${log(PATCHED)}\nEmergency stop\nFatal error occurred`)).toEqual([
      'Emergency stop in the log',
      'fatal error in the log',
    ]);
  });
});
