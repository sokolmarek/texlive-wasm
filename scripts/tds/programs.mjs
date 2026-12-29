// Programs that need an operating system. The stores for tablets do not let an app
// download any, and nothing here can start one: TeX, BibTeX, makeindex and Biber run
// without them.
//
// No side effects, so the tests can import it.

const NATIVE = /\.(bat|cmd|com|dll|dylib|exe|jar|ps1|sh|so)$/i;
const SCRIPT = /\.(perl|pl|py|tcl|tlu)$/i;

/** What the system of a computer runs by itself. In the files of Biber only this is
 *  too much, because its engine runs the Perl files among them. */
export const isNative = (path) => NATIVE.test(path);

/** Any program in a TeX tree. A Lua file is none, because LuaTeX reads those. */
export const isProgram = (path, body) =>
  isNative(path) ||
  SCRIPT.test(path) ||
  /^web2c\/mktex/.test(path) ||
  (!path.endsWith('.lua') && body.toString('latin1', 0, 2) === '#!');
