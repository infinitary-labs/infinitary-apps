/* Linux only. Stands between the app and one crew program, so that whatever the
 * program leaves running has a keeper as its parent, never the person's service
 * manager: a crewmate that ends a leftover's parent would otherwise stop the app
 * and everyone's work with it (docs/helper/leftover-parent.md).
 *
 *   front   the process the app started: leads the program's group, passes on its
 *           exit, and is gone as soon as the program is
 *   outer   waits for inner, and takes over when inner is killed
 *   inner   the program's parent, and each leftover's
 *
 * All three are child subreapers. Outer and inner share a process group of their
 * own, which the app's signals to the program's group never reach, and stay while
 * a leftover runs. Asked to stop, a keeper ends the leftovers and not the program.
 * Killed outright, the one that is left ends them at once, before a second kill
 * could reach what stands above, and keeps none past the program's end. Once all
 * three are killed outright, one after another, nothing stands between any more. */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define GRACE_MS 5000
/* No wait status is negative. */
#define STARTED (-1)
/* In place of a start time: leftovers whenever they started. */
#define EVERY (-1LL)

extern char __executable_start, _end;

static pid_t *program; /* Shared by the three; 0 until inner has started it. */
static pid_t below;    /* The keeper under this one, while it lives. */
static int signals;    /* Every signal, read here instead of delivered. */

static long now_ms(void) {
  struct timespec at;
  clock_gettime(CLOCK_MONOTONIC, &at);
  return at.tv_sec * 1000L + at.tv_nsec / 1000000L;
}

/* Not strtol or sscanf: built on a newer system, those ask for a libc that some
 * systems the app runs on do not have yet. 0 for what is no number. */
static long long number(const char *text) {
  long long value = 0;
  for (; *text >= '0' && *text <= '9'; text++) value = value * 10 + (*text - '0');
  return value;
}

/* In the ticks since boot that /proc counts a process's start in. */
static long long ticks_now(void) {
  struct timespec at;
  long rate = sysconf(_SC_CLK_TCK);
  clock_gettime(CLOCK_BOOTTIME, &at);
  return at.tv_sec * (long long)rate + at.tv_nsec / (1000000000L / rate);
}

struct row { pid_t pid, parent; long long start; char state; };

static struct row *read_table(size_t *count) {
  DIR *proc = opendir("/proc");
  struct row *rows = NULL;
  size_t used = 0, room = 0;
  if (!proc) return NULL;
  for (struct dirent *entry; (entry = readdir(proc));) {
    pid_t pid = (pid_t)number(entry->d_name);
    if (pid <= 0) continue;
    char path[64], text[512];
    snprintf(path, sizeof(path), "/proc/%ld/stat", (long)pid);
    int file = open(path, O_RDONLY | O_CLOEXEC);
    if (file < 0) continue;
    ssize_t size = read(file, text, sizeof(text) - 1);
    close(file);
    if (size <= 0) continue;
    text[size] = 0;
    /* A program's name may hold spaces and brackets: its last one ends it. */
    char *after = strrchr(text, ')');
    /* After it come the state, the parent and, 18 fields on, the start time. */
    if (!after || strlen(after) < 5) continue;
    char *start = after + 4;
    for (int field = 0; start && field < 18; field++)
      if ((start = strchr(start, ' '))) start++;
    if (!start) continue;
    if (used == room) {
      struct row *more = realloc(rows, (room = room ? room * 2 : 256) * sizeof(*rows));
      if (!more) break;
      rows = more;
    }
    rows[used++] = (struct row){ pid, (pid_t)number(after + 4), number(start), after[2] };
  }
  closedir(proc);
  *count = used;
  return rows;
}

/* Each one the last SIGTERM reached. The start times tell one asked from one left
 * since, but for the few that started in the same tick as the ask. */
static struct row *reached;
static size_t reached_count, reached_room;

static void reach(struct row row) {
  if (reached_count == reached_room) {
    size_t room = reached_room ? reached_room * 2 : 16;
    struct row *more = realloc(reached, room * sizeof(*reached));
    if (!more) return;
    reached = more;
    reached_room = room;
  }
  reached[reached_count++] = row;
}

static int was_reached(struct row row) {
  for (size_t i = 0; i < reached_count; i++)
    if (reached[i].pid == row.pid && reached[i].start == row.start) return 1;
  return 0;
}

/* Signals each leftover asked at `asked`, or EVERY one, with all that is under
 * it, and answers how many took it. */
static int signal_leftovers(int sig, long long asked) {
  size_t count = 0;
  int took = 0;
  pid_t self = getpid();
  struct row *rows = read_table(&count);
  for (size_t i = 0; i < count; i++) {
    pid_t at = rows[i].pid;
    if (rows[i].state == 'Z') continue;
    /* The bound ends a walk through a table that changed while it was read. */
    for (int depth = 0; depth < 1024; depth++) {
      if (at == *program || at == below) break;
      size_t k = 0;
      while (k < count && rows[k].pid != at) k++;
      if (k == count) break;
      if (rows[k].parent == self) {
        int one = asked == EVERY || rows[k].start < asked || was_reached(rows[k]);
        if (one && kill(rows[i].pid, sig) == 0) {
          took++;
          if (sig == SIGTERM) reach(rows[i]);
        }
        break;
      }
      at = rows[k].parent;
    }
  }
  free(rows);
  return took;
}

static void tell_front(int report, int word) {
  while (write(report, &word, sizeof(word)) < 0 && errno == EINTR) {}
}

/* Whether none that started before `asked` is left; past `kill_at`, kills them. */
static int none_left(long kill_at, long long asked) {
  return signal_leftovers(now_ms() < kill_at ? 0 : SIGKILL, asked) == 0;
}

/* Outer's and inner's life: until nothing they are the parent of is left. */
static void keep(int report, pid_t above) {
  int front_gone = 0, last = 0; /* Last: the other keeper was killed. */
  long kill_at = 0; /* When leftovers asked to stop are killed; 0 while none are. */
  long long asked = EVERY; /* Which those are: one left since then was not asked. */
  for (;;) {
    int lost = 0;
    /* Looked at before any that ended is reaped, so that a leftover started once
     * they are gone from the system's table is never taken for one of them. What
     * one of them had started is here by the time its own end is told. */
    if (kill_at && none_left(kill_at, asked)) kill_at = 0;
    for (;;) {
      /* The program stays a zombie until front is gone, so that front never
       * signals a number the system has given to another program. */
      siginfo_t child = {0};
      if (waitid(P_ALL, 0, &child, WEXITED | WNOHANG | WNOWAIT) < 0) {
        if (errno == EINTR) continue;
        _exit(0);
      }
      if (!child.si_pid) break;
      int status = 0;
      if (child.si_pid == *program) {
        if (!front_gone) {
          tell_front(report, child.si_code == CLD_EXITED ? child.si_status << 8 : child.si_status);
          struct pollfd front = { report, 0, 0 };
          while (poll(&front, 1, -1) < 0 && errno == EINTR) {}
          close(report);
          report = -1;
          front_gone = 1;
        }
        /* Its number is free from here on, and may come back as a leftover's. */
        *program = 0;
      }
      waitpid(child.si_pid, &status, 0);
      if (child.si_pid == below) {
        below = 0;
        lost = WIFSIGNALED(status);
      }
    }
    if (lost) last = 1;
    if (lost || (last && front_gone)) {
      asked = EVERY;
      kill_at = none_left(0, asked) ? 0 : now_ms();
    }
    /* Front was killed before the program ended, which killed the program itself
     * when the app started it with nothing between. */
    if (front_gone && !below && *program) kill(*program, SIGKILL);

    long left = kill_at - now_ms();
    int wait = left > 0 ? (int)left : -1;
    struct pollfd on[2] = { { signals, POLLIN, 0 }, { report, 0, 0 } };
    if (poll(on, 2, wait) <= 0) continue;
    if (on[1].revents) {
      close(report);
      report = -1;
      front_gone = 1;
    }
    struct signalfd_siginfo got;
    if (!(on[0].revents & POLLIN) || read(signals, &got, sizeof(got)) != sizeof(got)) continue;
    switch (got.ssi_signo) {
      case SIGUSR1:
        /* Outer is gone, so nothing would stand above inner's leftovers. */
        if (above && getppid() != above) {
          above = 0;
          last = 1;
          kill_at = now_ms();
          asked = EVERY;
        }
        break;
      case SIGTERM: case SIGINT: case SIGHUP: case SIGQUIT:
        if (below) kill(below, SIGTERM);
        else if (!kill_at || asked != EVERY) {
          long long at = ticks_now();
          reached_count = 0;
          if (signal_leftovers(SIGTERM, EVERY) > 0) {
            kill_at = now_ms() + GRACE_MS;
            asked = at;
          }
        }
        break;
    }
  }
}

/* What a keeper must not hold or show: the program's folder and streams, and its
 * command line, which `pkill -f` and `pgrep -f` would find long after it ended. */
static void let_go(char *words, size_t length) {
  int null = open("/dev/null", O_RDWR | O_CLOEXEC);
  for (int fd = 0; null >= 0 && fd < 3; fd++) dup2(null, fd);
  if (null > 2) close(null);
  if (chdir("/") < 0) {}
  memset(words, 0, length);
  snprintf(words, length, "infinitary-keeper");
  /* An AppImage's files go when the app quits, and a page read back after that
   * would end the keeper. */
  mlock(&__executable_start, (size_t)(&_end - &__executable_start));
}

static int end_as(int status) {
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  int sig = WTERMSIG(status);
  signal(sig, SIG_DFL);
  sigset_t one;
  sigemptyset(&one);
  sigaddset(&one, sig);
  prctl(PR_SET_DUMPABLE, 0);
  raise(sig);
  sigprocmask(SIG_UNBLOCK, &one, NULL);
  return 128 + sig;
}

int main(int argc, char **argv) {
  /* infinitary-keeper PROGRAM [ARG...] */
  if (argc < 2) return 2;
  char *words = argv[0];
  size_t length = (size_t)(argv[argc - 1] + strlen(argv[argc - 1]) + 1 - argv[0]);
  pid_t group = getpgrp(), front = getpid();
  sigset_t all, old;
  sigfillset(&all);
  sigprocmask(SIG_BLOCK, &all, &old);
  /* An ignored SIGCHLD would lose every exit status; the program gets it back. */
  struct sigaction plain = { .sa_handler = SIG_DFL }, was;
  sigaction(SIGCHLD, &plain, &was);
  program = mmap(NULL, sizeof(*program), PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  int report[2], go[2];
  if (program == MAP_FAILED || pipe2(report, O_CLOEXEC) < 0 || pipe2(go, O_CLOEXEC) < 0 ||
      (signals = signalfd(-1, &all, SFD_CLOEXEC | SFD_NONBLOCK)) < 0 ||
      prctl(PR_SET_CHILD_SUBREAPER, 1) < 0) {
    /* The program without a keeper is better than no program. */
    sigaction(SIGCHLD, &was, NULL);
    sigprocmask(SIG_SETMASK, &old, NULL);
    execvp(argv[1], argv + 1);
    perror(argv[1]);
    return errno == ENOENT ? 127 : 126;
  }

  pid_t outer = fork();
  if (outer < 0) { perror("fork"); return 126; }
  if (outer == 0) {
    close(report[0]);
    close(go[1]);
    setpgid(0, 0);
    prctl(PR_SET_CHILD_SUBREAPER, 1);
    pid_t self = getpid();
    pid_t inner = fork();
    if (inner < 0) { perror("fork"); _exit(126); }
    if (inner == 0) {
      prctl(PR_SET_CHILD_SUBREAPER, 1);
      prctl(PR_SET_PDEATHSIG, SIGUSR1);
      pid_t child = fork();
      if (child < 0) { perror("fork"); _exit(126); }
      if (child == 0) {
        setpgid(0, group);
        *program = getpid();
        tell_front(report[1], STARTED);
        char word;
        if (read(go[0], &word, 1) != 1) _exit(126);
        sigaction(SIGCHLD, &was, NULL);
        sigprocmask(SIG_SETMASK, &old, NULL);
        execvp(argv[1], argv + 1);
        int failed = errno;
        perror(argv[1]);
        _exit(failed == ENOENT ? 127 : 126);
      }
      *program = child;
      let_go(words, length);
      /* A signal of its own, for an outer that ended before it could be told of. */
      if (getppid() != self) raise(SIGUSR1);
      keep(report[1], self);
    }
    below = inner;
    let_go(words, length);
    keep(report[1], 0);
  }

  close(report[1]);
  close(go[0]);
  let_go(words, length);
  /* A signal to the program's group reaches the program by itself. Only a program
   * the app started outside a group of its own is signalled through front. */
  int passes = group != front, alone = 0, forcing = 0, word = 0;
  if (read(report[0], &word, sizeof(word)) != sizeof(word)) return 126;
  /* One that came first may have found no program in the group yet, so it goes on
   * to it. The program still blocks every signal, so one it has already merges. */
  for (struct signalfd_siginfo got; read(signals, &got, sizeof(got)) == sizeof(got);)
    if (got.ssi_signo != SIGCHLD && got.ssi_code != SI_KERNEL) kill(*program, (int)got.ssi_signo);
  if (write(go[1], "", 1) != 1) {}
  close(go[1]);
  for (;;) {
    if (alone) {
      int status;
      pid_t pid;
      if (forcing) forcing = signal_leftovers(SIGKILL, EVERY) > 0;
      while ((pid = waitpid(-1, &status, WNOHANG)) > 0)
        if (pid == *program) {
          *program = 0;
          signal_leftovers(SIGKILL, EVERY);
          return end_as(status);
        }
      if (pid < 0 && errno == ECHILD) return end_as(SIGKILL);
    }
    struct pollfd on[2] = { { signals, POLLIN, 0 }, { alone ? -1 : report[0], POLLIN, 0 } };
    if (poll(on, 2, -1) < 0) continue;
    if (on[1].revents) {
      if (read(report[0], &word, sizeof(word)) == sizeof(word)) return end_as(word);
      /* Both keepers were killed, so the program and its leftovers came here. */
      alone = forcing = 1;
      continue;
    }
    struct signalfd_siginfo got;
    if (read(signals, &got, sizeof(got)) != sizeof(got)) continue;
    /* A terminal's own signal has reached the program too. */
    if (passes && got.ssi_code != SI_KERNEL && got.ssi_signo != SIGCHLD && *program)
      kill(*program, (int)got.ssi_signo);
  }
}
