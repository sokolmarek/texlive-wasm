/*
 * restore-points.c: lets the host take copies of a running engine and go back
 * to them (src/core/session.ts).
 *
 * The state of an engine is its linear memory plus the stack pointer. The host
 * keeps copies of the pages that changed; to find them it compares hashes, which
 * are computed here because reading 150 MB from JavaScript would take longer than
 * the typesetting that a restore point saves.
 */
#include <emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/stack.h>
#include <stdint.h>
#include <string.h>

/* From the js-library: takes a copy if it is time to, and returns after how many
 * commands it wants to be asked again. */
extern int texlive_checkpoint_js(uintptr_t stack);

static int countdown;
static int resuming;

void texlivecheckpoint(void) {
  if (--countdown <= 0) countdown = texlive_checkpoint_js(emscripten_stack_get_current());
}

int texliveresuming(void) { return resuming; }

extern __attribute__((weak)) unsigned char *strpool;
extern __attribute__((weak)) int *strstart;

/* LaTeX tests whether a file is there by asking for its size, on every \\input. It
 * drops the answer, and has a private name for the primitive: \\__file_size:n. */
static const char TEST[] = "__file_size:n";
static int only_a_test;

void texlivesizeasked(int name) {
  int length = name ? strstart[name + 1] - strstart[name] : 0;
  only_a_test = length == sizeof TEST - 1 && !memcmp(strpool + strstart[name], TEST, length);
}

/* \\pdffilesize. The host is asked for the size of a file whenever one is looked for,
 * and has to know when the answer reaches the document (1), or only LaTeX (2).
 * Linked with --wrap. */
extern void texlive_size_matters_js(int how);
__attribute__((weak)) void __real_getfilesize(int name) { (void)name; }
void __wrap_getfilesize(int name) {
  texlive_size_matters_js(only_a_test ? 2 : 1);
  __real_getfilesize(name);
  texlive_size_matters_js(0);
}

/* Every engine without restore points links this file too, for the hashes. */
__attribute__((weak)) void texlivegoon(void) {}
__attribute__((weak)) void texlivefinish(void) {}

/* Goes on from a restore point. The host has put the memory and the stack pointer
 * back. Ends in exit(), like main(). */
EMSCRIPTEN_KEEPALIVE void texlive_resume(void) {
  resuming = 1;
  texlivegoon();
}

/* Closes the PDF file with the pages that are done. Nothing can go on after that
 * except from a copy that was taken before. */
EMSCRIPTEN_KEEPALIVE void texlive_finish(void) { texlivefinish(); }

/* TeX allocates its largest tables for the largest documents. What it has not reached
 * of them yet is empty, and most of the memory. Absent in the other engines. */
#define TABLE extern __attribute__((weak))
TABLE char *fontinfo, *yzmem;
TABLE int fmemptr, fontmemsize, memmin, lomemmax, himemmin, totalpages;

/* Pages that are in the PDF file by now. */
EMSCRIPTEN_KEEPALIVE int texlive_pages(void) { return &totalpages ? totalpages : 0; }

static uintptr_t skip[6];

/* Three ranges, [from, to) each, that hold nothing yet: two tables, and what is left
 * of the memory. */
EMSCRIPTEN_KEEPALIVE uintptr_t *texlive_unused(void) {
  if (&fontinfo && fontinfo) {
    skip[0] = (uintptr_t)fontinfo + 4 * (uintptr_t)fmemptr;
    skip[1] = (uintptr_t)fontinfo + 4 * (uintptr_t)fontmemsize;
  }
  if (&yzmem && yzmem && himemmin > lomemmax) {
    skip[2] = (uintptr_t)yzmem + 8 * (uintptr_t)(lomemmax + 1 - memmin);
    skip[3] = (uintptr_t)yzmem + 8 * (uintptr_t)(himemmin - memmin);
  }
  skip[4] = *emscripten_get_sbrk_ptr();
  skip[5] = 0xFFFFF000u;
  return skip;
}

#define PAGE 4096
#define BATCH 512

/* Its page changes with every use, which costs one page per copy. */
static uint64_t hashes[BATCH];

EMSCRIPTEN_KEEPALIVE uint64_t *texlive_hash_buffer(void) { return hashes; }

static inline uint64_t mix(uint64_t lane, uint64_t word) {
  lane = (lane ^ word) * 0x9E3779B185EBCA87ull;
  return lane ^ (lane >> 29);
}

/* Hashes `count` pages (at most BATCH) from `start` on. A page of zeros gets 0. */
EMSCRIPTEN_KEEPALIVE void texlive_hash_pages(const uint64_t *start, int count) {
  for (int i = 0; i < count; i++) {
    const uint64_t *p = start, *end = start + PAGE / 8;
    uint64_t any = 0;
    for (; p < end && !any; p += 8) any = p[0] | p[1] | p[2] | p[3] | p[4] | p[5] | p[6] | p[7];
    if (any) {
      uint64_t a = 1, b = 2, c = 3, d = 4;
      for (p = start; p < end; p += 4) {
        a = mix(a, p[0]);
        b = mix(b, p[1]);
        c = mix(c, p[2]);
        d = mix(d, p[3]);
      }
      any = mix(mix(mix(a, b), c), d) | 1;
    }
    hashes[i] = any;
    start = end;
  }
}
