/** Static "how it works" page proving the README's claims. */

import { For } from 'solid-js';

const ENGINES = [
  ['pdfLaTeX', 'pdflatex.wasm', '1.7 MB', 'pdfTeX 3.141592653-2.6-1.40.29'],
  ['XeLaTeX', 'xelatex.wasm', '2.8 MB', 'XeTeX 0.999998, ICU 78.2'],
  ['LuaLaTeX', 'lualatex.wasm', '4.8 MB', 'LuaHBTeX 1.24.0'],
  ['BibTeXu', 'bibtexu.wasm', '877 KB', 'BibTeXu 0.99d-x4.03, ICU 78.2'],
  ['biber', 'biber.wasm', '9.1 MB + 14 MB VFS', 'biber 2.19 on Perl 5.42'],
  ['xdvipdfmx', 'xdvipdfmx.wasm', '765 KB', '.xdv → PDF driver'],
  ['makeindex', 'makeindex.wasm', '193 KB', 'index processor'],
] as const;

export function AboutTab() {
  const cell = { padding: '6px 12px', 'border-bottom': '1px solid #eee' } as const;
  return (
    <div style={{ padding: '16px 24px', overflow: 'auto', 'max-width': '760px', 'line-height': '1.6' }}>
      <h2 style={{ margin: '0 0 8px 0' }}>How this works</h2>
      <p style={{ 'font-size': '14px', color: '#444' }}>
        Every PDF on this site is produced <strong>entirely in your browser</strong>: TeX Live 2026
        (<code>branch2026</code> @ <code>fb61589266</code>) compiled to WebAssembly, one{' '}
        <code>.wasm</code> per engine, each running in its own Web Worker behind the{' '}
        <code>@typeward/texlive-wasm</code> npm API (<code>createEngine</code> +{' '}
        <code>latexmk</code>). Open the Network tab: after the initial asset downloads there are no
        server calls, because there is no LaTeX backend.
      </p>

      <h3 style={{ margin: '20px 0 8px 0' }}>The engines</h3>
      <table style={{ 'border-collapse': 'collapse', 'font-size': '13px' }}>
        <thead>
          <tr>
            <th style={{ ...cell, 'text-align': 'left' }}>Engine</th>
            <th style={{ ...cell, 'text-align': 'left' }}>Artifact</th>
            <th style={{ ...cell, 'text-align': 'right' }}>Size</th>
            <th style={{ ...cell, 'text-align': 'left' }}>Version</th>
          </tr>
        </thead>
        <tbody>
          <For each={ENGINES}>
            {([name, artifact, size, version]) => (
              <tr>
                <td style={cell}>{name}</td>
                <td style={{ ...cell, 'font-family': 'monospace' }}>{artifact}</td>
                <td style={{ ...cell, 'text-align': 'right' }}>{size}</td>
                <td style={cell}>{version}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>

      <h3 style={{ margin: '20px 0 8px 0' }}>What gets downloaded</h3>
      <ul style={{ 'font-size': '14px', color: '#444', 'padding-left': '20px' }}>
        <li>
          A gzipped TeX tree (<code>texmf.tar.gz</code>: LaTeX packages, fonts, formats). The
          status bar shows the exact size. It is fetched once and shared by every engine via the
          browser HTTP cache.
        </li>
        <li>The engine you use, on demand (sizes above).</li>
        <li>
          22 MB of ICU locale data (<code>icudt78l.dat</code>), only when XeLaTeX or BibTeXu
          start.
        </li>
      </ul>

      <h3 style={{ margin: '20px 0 8px 0' }}>Notes and limitations</h3>
      <ul style={{ 'font-size': '14px', color: '#444', 'padding-left': '20px' }}>
        <li>
          The engines are single-threaded wasm: no SharedArrayBuffer, no COOP/COEP headers, no
          service worker. Plain static hosting is enough, and mobile WebViews run them.
        </li>
        <li>
          Bibliographies: classic BibTeX, biblatex with <code>backend=bibtex</code> (through BibTeXu),
          CSL styles inside LuaLaTeX, and biblatex with its default backend{' '}
          <strong>biber</strong>, which is Perl 5.42 + biber 2.19 compiled to wasm. Its{' '}
          <code>.bbl</code> is byte-identical to that of the native program. It is fetched only when
          a document needs it.
        </li>
        <li>SyncTeX: the parser lists the input files. Forward and reverse lookup are not there yet.</li>
        <li>Desktop browsers are the target; mobile devices may hit memory limits.</li>
      </ul>

      <p style={{ 'font-size': '14px' }}>
        <a href="https://github.com/sokolmarek/texlive-wasm">GitHub repository</a> ·{' '}
        <a href="https://github.com/sokolmarek/texlive-wasm#install">Install &amp; usage docs</a> ·
        The wrapper is under the MIT licence; the engines and the TeX tree keep the licences of TeX
        Live.
      </p>
    </div>
  );
}
