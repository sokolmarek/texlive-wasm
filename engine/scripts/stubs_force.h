/*
 * Force-included into every TL compilation unit to provide stubs for libc
 * functions Emscripten's libc doesn't have.
 *
 * Static inline keeps each translation unit's copy local — no link-time
 * symbol clash, no libtool/library-build complications.
 */

#ifndef TLWASM_STUBS_FORCE_H
#define TLWASM_STUBS_FORCE_H

#ifdef __EMSCRIPTEN__

#include <stddef.h>
#include <sys/types.h>

#ifndef TLWASM_HAS_GETPASS
#define TLWASM_HAS_GETPASS 1
static inline char *getpass(const char *prompt) {
    (void)prompt;
    return (char *)0;
}
#endif

/* zziplib (pulled in by luatex's luazip module) references off64_t, which
   Emscripten's libc doesn't define (it only has off_t). They're the same
   type in our build, so just alias. */
#ifndef TLWASM_HAS_OFF64_T
#define TLWASM_HAS_OFF64_T 1
typedef off_t off64_t;
#endif

/* Called from the generated C of the engines (patches/01-pdftex-restore-points.patch),
   defined in restore-points.c. Without a prototype the call would be typed
   `int ()`, and wasm traps on a call with the wrong type. */
void texlivecheckpoint(void);
int texliveresuming(void);
void texlivesizeasked(int name);

#endif /* __EMSCRIPTEN__ */

#ifdef __wasi__
#include <sys/types.h>
#include <stdio.h>
#include <unistd.h>
#include <pwd.h>
#ifndef TLWASM_WASI_FORCE
#define TLWASM_WASI_FORCE 1
#ifdef __cplusplus
extern "C" {
#endif
uid_t getuid(void);
uid_t geteuid(void);
gid_t getgid(void);
gid_t getegid(void);
char *getpass(const char *);
typedef off_t off64_t;

void  flockfile(FILE *);
int   ftrylockfile(FILE *);
void  funlockfile(FILE *);
FILE *popen(const char *, const char *);
int   pclose(FILE *);
int   system(const char *);
struct passwd *getpwnam(const char *);
struct passwd *getpwuid(uid_t);
pid_t fork(void);
pid_t vfork(void);
pid_t wait(int *);
pid_t waitpid(pid_t, int *, int);
int   execvp(const char *, char *const[]);
int   execv(const char *, char *const[]);
int   execve(const char *, char *const[], char *const[]);
int   pipe(int[2]);
int   dup(int);
int   dup2(int, int);
int   kill(pid_t, int);

/* No restore points here: a WASI host runs the engine as one command. */
static inline void texlivecheckpoint(void) {}
static inline int texliveresuming(void) { return 0; }
static inline void texlivesizeasked(int name) { (void)name; }
#ifdef __cplusplus
}
#endif
#endif
#endif /* __wasi__ */

#if !defined(__EMSCRIPTEN__) && !defined(__wasi__) && !defined(__ASSEMBLER__)
/* The native helpers of the cross build are made from the same patched source, and
   web2c builds a whole pdfTeX along with them. Nothing ever runs it. ICU assembles a
   file with the same flags. */
#ifdef __cplusplus
extern "C" {
#endif
static inline void texlivecheckpoint(void) {}
static inline int texliveresuming(void) { return 0; }
static inline void texlivesizeasked(int name) { (void)name; }
#ifdef __cplusplus
}
#endif
#endif

#endif /* TLWASM_STUBS_FORCE_H */
