/*
 * An LD_PRELOAD fork() for the fork-delay test of openrc-run: in the parent, after
 * the real fork() returns and before fork() returns to openrc-run, it sleeps, as a
 * parent whose CPU stalls between the clone and the store of the child's pid. A
 * service whose start or stop returns at once has then ended during the sleep.
 *
 * It acts only in openrc-run, for the one service named, and only in the fork of
 * the service's script: openrc-run's other forks are of rc-services it starts. The
 * delay and the service are read when the library loads -- openrc-run clears its
 * environment before it forks -- from MICA_FORK_DELAY ("<ms> <service>"), else
 * from /etc/mica-fork-delay, the same line.
 *
 * After the sleep it reports, one line, what became of the child: "ended" when it
 * is a zombie -- it exited, and its SIGCHLD waits for openrc-run, which holds
 * signals across fork() -- or "reaped" when it is gone: a SIGCHLD handler ran
 * during the sleep, before openrc-run knew the pid, which is the race. The line
 * goes to MICA_FORK_DELAY_LOG when set, else to /dev/kmsg.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static long delay_ms;
static char service[256];
static char log_path[256] = "/dev/kmsg";

static void configure(const char *line)
{
	char name[256];
	long ms;

	if (!line || sscanf(line, "%ld %255s", &ms, name) != 2 || ms <= 0)
		return;
	delay_ms = ms;
	strcpy(service, name);
}

__attribute__((constructor)) static void load(int argc, char **argv, char **envp)
{
	const char *script;
	const char *log;
	char line[300] = "";
	int fd;
	ssize_t got;

	(void)envp;
	if (argc < 2 || strcmp(strrchr(argv[0], '/') ? strrchr(argv[0], '/') + 1 : argv[0], "openrc-run") != 0)
		return;
	if (getenv("MICA_FORK_DELAY")) {
		configure(getenv("MICA_FORK_DELAY"));
	} else if ((fd = open("/etc/mica-fork-delay", O_RDONLY | O_CLOEXEC)) >= 0) {
		got = read(fd, line, sizeof(line) - 1);
		close(fd);
		if (got > 0) {
			line[got] = '\0';
			configure(line);
		}
	}
	log = getenv("MICA_FORK_DELAY_LOG");
	if (log && strlen(log) < sizeof(log_path))
		strcpy(log_path, log);
	/* openrc-run <script> <command>: the service is the script's name. */
	script = strrchr(argv[1], '/') ? strrchr(argv[1], '/') + 1 : argv[1];
	if (strcmp(script, service) != 0)
		delay_ms = 0;
}

/* What the child is: "ended" (a zombie), "reaped" (gone) or "running". */
static const char *child_state(pid_t pid)
{
	char path[64], stat[512], *close_paren;
	int fd;
	ssize_t got;

	snprintf(path, sizeof(path), "/proc/%d/stat", (int)pid);
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return "reaped";
	got = read(fd, stat, sizeof(stat) - 1);
	close(fd);
	if (got <= 0)
		return "reaped";
	stat[got] = '\0';
	close_paren = strrchr(stat, ')');
	if (close_paren && close_paren[1] == ' ' && close_paren[2] == 'Z')
		return "ended";
	return "running";
}

pid_t fork(void)
{
	static pid_t (*real)(void);
	static int done;
	struct timespec left;
	char line[256];
	pid_t pid;
	int fd, n;

	if (!real)
		real = (pid_t (*)(void))dlsym(RTLD_NEXT, "fork");
	pid = real();
	if (pid <= 0 || delay_ms <= 0 || done)
		return pid;
	/* The script's fork is openrc-run's first; any later is a dependency's. */
	done = 1;
	left.tv_sec = delay_ms / 1000;
	left.tv_nsec = (delay_ms % 1000) * 1000000L;
	while (nanosleep(&left, &left) == -1 && errno == EINTR)
		;
	n = snprintf(line, sizeof(line), "fork-delay: openrc-run %s: the child %d %s during the %ld ms after fork\n", service, (int)pid, child_state(pid), delay_ms);
	fd = open(log_path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0644);
	if (fd >= 0) {
		if (write(fd, line, n) < 0) {
			/* The report is best effort; the delay is what the test needs. */
		}
		close(fd);
	}
	return pid;
}
