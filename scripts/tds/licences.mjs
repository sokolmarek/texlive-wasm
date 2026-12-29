// What the files of a TeX tree say about their licence.
//
// No side effects, so the tests can import it.

/** The names that a font file has for itself: copyright, licence, address and others. */
function fontNames(font) {
  const names = [];
  for (let table = 12; table < 12 + font.readUInt16BE(4) * 16; table += 16) {
    if (font.toString('latin1', table, table + 4) !== 'name') continue;
    const start = font.readUInt32BE(table + 8);
    const strings = start + font.readUInt16BE(start + 4);
    for (let i = 0; i < font.readUInt16BE(start + 2); i++) {
      const record = start + 6 + i * 12;
      const from = strings + font.readUInt16BE(record + 10);
      const bytes = font.subarray(from, from + font.readUInt16BE(record + 8));
      // Only the Macintosh platform has single bytes. The others have UTF-16.
      names.push(bytes.toString('latin1').replaceAll('\0', ''));
    }
  }
  return names.join('\n');
}

/** The part of a file that can state a licence: a text, or the header of a font. */
export function licenceText(path, body) {
  // Pictures and metrics can contain any three letters.
  if (/\.(pdf|eps|png|jpe?g|tfm|ofm|vf|fmt)$/i.test(path)) return '';
  if (/\.(otf|ttf)$/i.test(path)) return fontNames(body);
  const text = body.toString('latin1');
  // From this word on a Type 1 font is encrypted.
  const header = /\.pf[ab]$/i.test(path) ? text.split('eexec', 1)[0] : text;
  // A sentence goes on in the next line of a comment.
  return header.replace(/%+(Copyright:)?/g, '');
}

const GNU = new RegExp(
  [
    /\b(GNU\s+)?((lesser|library|affero)\s+)?general\s+public\s+licen[sc]e/,
    /\bGNU\s+(public|free\s+documentation)\s+licen[sc]e/,
    // The fonts of newtx have 'GNU 3.0'.
    /\bGNU\s*\d\.\d/,
    /\b([LA]?GPL|GFDL)(v?\d[\d.]*)?\b/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'i',
);
export const namesGnu = (text) => GNU.test(text);
// Also as in the address of a licence, 'licenses/by-sa/4.0', and with '-nc' between.
export const namesShareAlike = (text) => /\bBY[- ](NC[- ])?SA\b|\bshare[- ]?alike\b/i.test(text);

/** The files that may name a copyleft licence, by the reason why. */
const MAY_NAME_COPYLEFT = [
  // Many of these fonts are under the GPL alone: the symbols, and the italics for
  // mathematics. The maintainer decided to ship them, because the classes of several
  // publishers need them. With the Czech and Slovak patterns they are all there is.
  /^fonts\/type1\/public\/new(px|tx)\//,

  // Whoever takes one of these may choose another licence: the OFL for Libertine, and
  // the LPPL for the others.
  /^fonts\/(opentype|type1)\/public\/libertine\//,
  /\/babel-hungarian\/magyar\.ldf$/,
  /\/beamer-fuberlin\/beamer(font|outer)?themeBerlinFU\.sty$/,
  /\/biblatex-ext\/biblatex-ext-oa\.sty$/,
  /\/hobete\/(beamer(color|outer)?themehohenheim(poster)?|hobete)\.sty$/,
  /\/iscram\/iscram\.cls$/,
  /\/tuda-ci\/beamerinnerthemeTUDa2023\.sty$/,

  // These print the name of a licence into a document.
  /\/acmart\/acmart\.cls$/,
  /\/langsci\/langscibook\.cls$/,
  /\/tuda-ci\/tudathesis\.cfg$/,

  // The header of a pattern file lists its licences, and refusedPatterns() reads that.
  /^tex\/generic\/hyph-utf8\/patterns\//,
];

/** The files that name a copyleft licence, which nobody has agreed to pass on. */
export const underCopyleft = (files) =>
  [...files]
    .filter(([path]) => !MAY_NAME_COPYLEFT.some((allowed) => allowed.test(path)))
    .filter(([path, body]) => {
      const text = licenceText(path, body);
      return namesGnu(text) || namesShareAlike(text);
    })
    .map(([path]) => path);
