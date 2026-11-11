/*
 * Запускающий файл OpenDataConverter для Linux.
 *
 * Находит основной исполняемый файл приложения рядом с собой (по /proc/self/exe,
 * а не по рабочему каталогу) и запускает его. Если на компьютере недоступна
 * «песочница» Chromium — нет непривилегированных пространств имён пользователя
 * и вспомогательный файл chrome-sandbox не установлен администратором с правами
 * root и битом SUID — приложение запускается с ключом --no-sandbox, иначе оно
 * не смогло бы стартовать (типично для AppImage, архива в домашнем каталоге и
 * систем с отключёнными пространствами имён). Приложение открывает только
 * собственные локальные страницы и не обращается к сети.
 *
 * Переменная окружения ODC_SANDBOX: 0 — всегда добавлять --no-sandbox,
 * 1 — никогда не добавлять.
 *
 * Сборка: gcc -O2 -static -s -o OpenDataConverter launcher.c
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#ifndef ODC_BINARY
#define ODC_BINARY "OpenDataConverter-bin"
#endif

static int write_file(const char *path, const char *text) {
  int fd = open(path, O_WRONLY | O_CLOEXEC);
  if (fd < 0) return -1;
  size_t len = strlen(text);
  ssize_t n = write(fd, text, len);
  close(fd);
  return n == (ssize_t)len ? 0 : -1;
}

/* Проверка в дочернем процессе: можно ли создать пространство имён пользователя
   и получить в нём права, которые нужны песочнице Chromium. */
static int userns_usable(void) {
  uid_t uid = getuid();
  gid_t gid = getgid();
  pid_t pid = fork();
  if (pid < 0) return 0;
  if (pid == 0) {
    char buf[64];
    if (unshare(CLONE_NEWUSER) != 0) _exit(1);
    write_file("/proc/self/setgroups", "deny");
    snprintf(buf, sizeof buf, "%u %u 1", (unsigned)uid, (unsigned)uid);
    if (write_file("/proc/self/uid_map", buf) != 0) _exit(2);
    snprintf(buf, sizeof buf, "%u %u 1", (unsigned)gid, (unsigned)gid);
    if (write_file("/proc/self/gid_map", buf) != 0) _exit(3);
    if (unshare(CLONE_NEWPID | CLONE_NEWNET) != 0) _exit(4);
    _exit(0);
  }
  int status = 0;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) return 0;
  }
  return WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

static int suid_helper_usable(const char *dir) {
  char path[PATH_MAX];
  struct stat st;
  if (snprintf(path, sizeof path, "%s/chrome-sandbox", dir) >= (int)sizeof path) return 0;
  if (stat(path, &st) != 0) return 0;
  return st.st_uid == 0 && (st.st_mode & S_ISUID) && (st.st_mode & S_IXOTH);
}

int main(int argc, char **argv) {
  char self[PATH_MAX];
  char target[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
  if (n <= 0) {
    fprintf(stderr, "OpenDataConverter: не удалось определить расположение приложения (%s)\n", strerror(errno));
    return 127;
  }
  self[n] = '\0';
  char *slash = strrchr(self, '/');
  if (!slash) return 127;
  *slash = '\0';
  if (snprintf(target, sizeof target, "%s/%s", self, ODC_BINARY) >= (int)sizeof target) {
    fprintf(stderr, "OpenDataConverter: слишком длинный путь к приложению\n");
    return 127;
  }

  int no_sandbox = 0;
  const char *mode = getenv("ODC_SANDBOX");
  if (mode && strcmp(mode, "0") == 0) {
    no_sandbox = 1;
  } else if (mode && strcmp(mode, "1") == 0) {
    no_sandbox = 0;
  } else if (geteuid() == 0) {
    no_sandbox = 1; /* Chromium не запускается от root с песочницей */
  } else if (!userns_usable() && !suid_helper_usable(self)) {
    no_sandbox = 1;
  }
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--no-sandbox") == 0) no_sandbox = 0; /* ключ уже передан */
  }
  /* Служебный режим ELECTRON_RUN_AS_NODE (сверка сборок): окно не создаётся, ключ не нужен. */
  const char *as_node = getenv("ELECTRON_RUN_AS_NODE");
  if (as_node && *as_node) no_sandbox = 0;

  char **args = calloc((size_t)argc + 3, sizeof(char *));
  if (!args) return 127;
  int k = 0;
  args[k++] = target;
  if (no_sandbox) args[k++] = "--no-sandbox";
  for (int i = 1; i < argc; i++) args[k++] = argv[i];
  args[k] = NULL;
  execv(target, args);
  fprintf(stderr, "OpenDataConverter: не удалось запустить «%s» (%s)\n", target, strerror(errno));
  return 127;
}
