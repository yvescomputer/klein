/* Looks at the screen and plays the hand for bench.py. Times are CLOCK_MONOTONIC in milliseconds.
   watch ready <still ms> <limit ms>   until the screen has stood still: "first <t> ready <t>"
   watch type <n>                      n letters, each until the screen shows it: one delay per line
   watch wheel <n> <every ms>          n steps of the wheel over the chat: "frames <changes seen> ms <time>"
   watch picture <file>                the screen as a PPM */
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XTest.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static Display *d;
static Window root;
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static XImage *look(int x, int y, int w, int h) { return XGetImage(d, root, x, y, w, h, AllPlanes, ZPixmap); }
/* Pixels that differ. */
static long differ(XImage *a, XImage *b) {
  const unsigned *p = (const unsigned *)a->data, *q = (const unsigned *)b->data;
  long n = (long)a->width * a->height, c = 0;
  for (long i = 0; i < n; i++) c += p[i] != q[i];
  return c;
}
static long colours(XImage *a) {
  static unsigned char seen[1 << 16];
  memset(seen, 0, sizeof seen);
  const unsigned *p = (const unsigned *)a->data;
  long n = (long)a->width * a->height, c = 0;
  for (long i = 0; i < n; i += 3) {
    unsigned h = (p[i] * 2654435761u) >> 16;
    if (!seen[h]) seen[h] = 1, c++;
  }
  return c;
}

/* The caret blinks and a clock may tick: so few pixels are no change. */
#define FEW 400
static int ready(double still, double limit) {
  double begin = now(), first = 0, changed = begin;
  XImage *last = look(0, 0, 1440, 900);
  while (now() - begin < limit) {
    double t = now();
    XImage *i = look(0, 0, 1440, 900);
    if (differ(i, last) > FEW) {
      changed = t;
      XDestroyImage(last);
      last = i;
    } else XDestroyImage(i);
    /* Words have many shades at their edges, an empty window has a few. */
    if (!first && colours(last) >= 40) first = changed;
    if (first && now() - changed > still) return printf("first %.1f ready %.1f\n", first, changed), 0;
    usleep(2000);
  }
  return fprintf(stderr, "the screen never stood still with something on it\n"), 1;
}

static void press(int x, int y) {
  XTestFakeMotionEvent(d, -1, x, y, 0);
  XSync(d, False);
  Window above, under = 0;
  int i;
  unsigned mask;
  XQueryPointer(d, root, &above, &under, &i, &i, &i, &i, &mask);
  if (under) XSetInputFocus(d, under, RevertToPointerRoot, CurrentTime);
  XSync(d, False);
  usleep(200000);
  XTestFakeButtonEvent(d, 1, True, 0);
  XTestFakeButtonEvent(d, 1, False, 0);
  XFlush(d);
  usleep(500000);
}

static int type(int n) {
  KeyCode key = XKeysymToKeycode(d, XK_a);
  /* Into the message field. Without a window manager nobody else gives the keyboard to a window. */
  press(860, 757);
  const int x = 400, y = 700, w = 900, h = 180;
  for (int k = 0; k < n; k++) {
    XImage *before = look(x, y, w, h);
    double t = now(), shown = 0;
    XTestFakeKeyEvent(d, key, True, 0);
    XTestFakeKeyEvent(d, key, False, 0);
    XFlush(d);
    while (!shown && now() - t < 1000) {
      XImage *i = look(x, y, w, h);
      /* More than a caret that blinks, which is 1 to 2 by 20. */
      if (differ(i, before) > 45) shown = now();
      XDestroyImage(i);
    }
    XDestroyImage(before);
    if (!shown) return fprintf(stderr, "letter %d never came\n", k), 1;
    printf("%.2f\n", shown - t);
    /* Not in step with a screen of 60 pictures a second. */
    usleep(90000 + rand() % 40000);
  }
  return 0;
}

static int wheel(int n, double every) {
  XTestFakeMotionEvent(d, -1, 860, 400, 0);
  XFlush(d);
  usleep(300000);
  const int x = 500, y = 100, w = 700, h = 500;
  XImage *last = look(x, y, w, h);
  double begin = now(), changed = begin;
  long frames = 0;
  int sent = 0;
  while (sent < n || now() - changed < 400) {
    if (sent < n && now() - begin >= sent * every) {
      XTestFakeButtonEvent(d, 4, True, 0);
      XTestFakeButtonEvent(d, 4, False, 0);
      XFlush(d);
      sent++;
    }
    XImage *i = look(x, y, w, h);
    if (differ(i, last) > FEW) {
      frames++;
      changed = now();
      XDestroyImage(last);
      last = i;
    } else XDestroyImage(i);
    usleep(1000);
  }
  return printf("frames %ld ms %.1f\n", frames, changed - begin), 0;
}

static int picture(const char *to) {
  XImage *i = look(0, 0, 1440, 900);
  FILE *f = fopen(to, "wb");
  if (!f) return 1;
  fprintf(f, "P6 1440 900 255\n");
  for (long p = 0; p < 1440L * 900; p++) {
    unsigned c = ((unsigned *)i->data)[p];
    putc(c >> 16 & 255, f), putc(c >> 8 & 255, f), putc(c & 255, f);
  }
  return fclose(f);
}

int main(int c, char **v) {
  if (c < 3 || !(d = XOpenDisplay(NULL))) return fprintf(stderr, "no screen, or no task\n"), 2;
  root = DefaultRootWindow(d);
  if (!strcmp(v[1], "ready") && c > 3) return ready(atof(v[2]), atof(v[3]));
  if (!strcmp(v[1], "type")) return type(atoi(v[2]));
  if (!strcmp(v[1], "wheel") && c > 3) return wheel(atoi(v[2]), atof(v[3]));
  if (!strcmp(v[1], "picture")) return picture(v[2]);
  return 2;
}
