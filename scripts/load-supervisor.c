/* The native half of the approved INF-2228 launch receipt. No argv or environment
 * leaves this process tree. In payload mode it forks without creating a new group
 * so the payload inherits the caller's SIGINT disposition rather than bash's
 * ignored disposition for asynchronous jobs; in _session mode it calls setsid()
 * so the waiting wrapper leads a new session with no controlling terminal. */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/* The wrapper's own cadence while it waits. */
#define RETRY_SECONDS 2

static volatile sig_atomic_t payload;
static void forward(int sig) {
  int saved = errno;
  if (payload > 0) kill((pid_t)payload, sig);
  errno = saved;
}

int main(int argc, char **argv) {
  /* Start a heavy run's waiting group in a new session of its own (PGID == SID
   * == PID, no controlling terminal, parent unchanged) so a program in the group
   * is never suspended by SIGTTIN or SIGTTOU when touching a terminal (#2887).
   * supervisor _session PROGRAM [ARG...] */
  if (argc >= 3 && strcmp(argv[1], "_session") == 0) {
    /* Bash without job control ignores SIGINT and SIGQUIT in asynchronous
     * children; restore default handling before setsid() creates the new
     * process group so an interrupt sent to -child right after setsid() is
     * never ignored. */
    signal(SIGINT, SIG_DFL);
    signal(SIGQUIT, SIG_DFL);
    if (setsid() < 0) {
      perror("setsid");
      return 1;
    }
    if (isatty(STDIN_FILENO)) {
      int null_fd = open("/dev/null", O_RDONLY);
      if (null_fd < 0) {
        perror("/dev/null");
        return 1;
      }
      if (null_fd != STDIN_FILENO) {
        if (dup2(null_fd, STDIN_FILENO) < 0) {
          perror("dup2");
          close(null_fd);
          return 1;
        }
        close(null_fd);
      }
    }
    execvp(argv[2], argv + 2);
    int failed = errno;
    perror(argv[2]);
    return failed == ENOENT ? 127 : 126;
  }

  /* supervisor RECEIPT_SCRIPT HOLD PROGRAM [ARG...] */
  if (argc < 4) return 2;
  int signals[] = { SIGINT, SIGTERM, SIGHUP, SIGQUIT };
  sigset_t blocked, old;
  sigemptyset(&blocked);
  for (unsigned i = 0; i < sizeof(signals) / sizeof(signals[0]); i++)
    sigaddset(&blocked, signals[i]);
  if (sigprocmask(SIG_BLOCK, &blocked, &old) < 0) return 1;
  pid_t child;
  int told = 0;
  /* The run's turn has come, so a full process table only delays its program,
   * for as long as the shortage lasts. A failed fork made no child, so asking
   * again never starts the program twice. */
  while ((child = fork()) < 0 && (errno == EAGAIN || errno == ENOMEM)) {
    if (!told)
      fprintf(stderr,
              "state: running; this computer cannot start another process right now, so "
              "the program has not started; this run tries again every %d seconds\n",
              RETRY_SECONDS);
    told = 1;
    /* A signal that comes meanwhile, or came during the fork, ends the run here. */
    sigprocmask(SIG_SETMASK, &old, NULL);
    sleep(RETRY_SECONDS);
    sigprocmask(SIG_BLOCK, &blocked, NULL);
  }
  if (child < 0) { perror("launch"); return 1; }
  if (child == 0) {
    sigprocmask(SIG_SETMASK, &old, NULL);
    execvp(argv[3], argv + 3);
    int failed = errno;
    perror(argv[3]);
    _exit(failed == ENOENT ? 127 : 126);
  }
  payload = child;
  struct sigaction action = {0};
  action.sa_handler = forward;
  sigemptyset(&action.sa_mask);
  for (unsigned i = 0; i < sizeof(signals) / sizeof(signals[0]); i++)
    sigaction(signals[i], &action, NULL);
  sigprocmask(SIG_SETMASK, &old, NULL);

  pid_t reporter = fork();
  if (reporter == 0) {
    for (unsigned i = 0; i < sizeof(signals) / sizeof(signals[0]); i++)
      signal(signals[i], SIG_DFL);
    /* Bookkeeping never owns the caller's streams and must not keep them open. */
    FILE *null = fopen("/dev/null", "r+");
    if (!null) _exit(1);
    for (int fd = 0; fd < 3; fd++) dup2(fileno(null), fd);
    char leader[32], pid[32];
    snprintf(leader, sizeof(leader), "%ld", (long)getppid());
    snprintf(pid, sizeof(pid), "%ld", (long)child);
    /* /bin/bash where there is one; NixOS has none, and its bash is on the
     * caller's search path. */
    execl("/bin/bash", "bash", argv[1], "_receipt", argv[2], leader, pid, (char *)NULL);
    execlp("bash", "bash", argv[1], "_receipt", argv[2], leader, pid, (char *)NULL);
    _exit(1);
  }
  /* Keep the payload's PID unreusable until receipt pursuit has stopped. A
   * zombie is explicitly refused by the host's live-process receipt check. */
  siginfo_t ended = {0};
  while (waitid(P_PID, (id_t)child, &ended, WEXITED | WNOWAIT) < 0) {
    if (errno == EINTR) continue;
    break;
  }
  payload = 0;
  if (reporter > 0) {
    kill(reporter, SIGTERM);
    while (waitpid(reporter, NULL, 0) < 0 && errno == EINTR) {}
  }
  int status;
  while (waitpid(child, &status, 0) < 0) {
    if (errno == EINTR) continue;
    status = 1 << 8;
    break;
  }
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) {
    int sig = WTERMSIG(status);
    signal(sig, SIG_DFL);
    sigset_t one;
    sigemptyset(&one);
    sigaddset(&one, sig);
    sigprocmask(SIG_UNBLOCK, &one, NULL);
    raise(sig);
    return 128 + sig;
  }
  return 1;
}
