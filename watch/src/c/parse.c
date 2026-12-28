#include "parse.h"
#include <stdlib.h>
#include <string.h>

#define RS '\x1e'
#define FS '\x1f'

static char s_empty[1] = "";

void parsed_list_free(ParsedList *l) {
  free(l->data);
  free(l->items);
  free(l->sections);
  memset(l, 0, sizeof(*l));
}

static int to_int(const char *s) {
  int v = 0;
  while (*s >= '0' && *s <= '9') v = v * 10 + (*s++ - '0');
  return v;
}

void parse_list(const char *buf, size_t len, ParsedList *out) {
  memset(out, 0, sizeof(*out));
  if (!buf || !len) return;
  out->data = malloc(len + 1);
  if (!out->data) return;
  memcpy(out->data, buf, len);
  out->data[len] = 0;

  int records = 1;
  for (size_t i = 0; i < len; i++) if (out->data[i] == RS) records++;
  out->items = calloc(records, sizeof(Item));
  out->sections = calloc(records + 1, sizeof(Section));
  if (!out->items || !out->sections) { parsed_list_free(out); return; }

  char *p = out->data;
  int sec = -1;
  for (int r = 0; r < records && p; r++) {
    char *end = strchr(p, RS);
    if (end) *end = 0;
    char *f[7];
    int nf = 0;
    char *q = p;
    while (nf < 7) {
      f[nf++] = q;
      char *e = strchr(q, FS);
      if (!e) break;
      *e = 0;
      q = e + 1;
    }
    for (int k = nf; k < 7; k++) f[k] = s_empty;
    uint16_t flags = (uint16_t)to_int(f[0]);
    if (flags & F_SECTION) {
      if (sec >= 0 && out->sections[sec].count == 0 && out->sections[sec].title == NULL) sec--;  // drop empty untitled
      sec++;
      out->sections[sec].title = f[2][0] ? f[2] : NULL;
      out->sections[sec].first = out->count;
      out->sections[sec].count = 0;
    } else if (nf >= 3) {
      if (sec < 0) { sec = 0; out->sections[0].title = NULL; out->sections[0].first = 0; }
      Item *it = &out->items[out->count++];
      it->flags = flags;
      it->key = f[1]; it->t1 = f[2]; it->t2 = f[3]; it->t3 = f[4]; it->t4 = f[5]; it->t5 = f[6];
      out->sections[sec].count++;
    }
    p = end ? end + 1 : NULL;
  }
  // drop sections with no rows
  int w = 0;
  for (int i = 0; i <= sec; i++) if (out->sections[i].count > 0) out->sections[w++] = out->sections[i];
  out->n_sections = w;
}

int parse_glance(const char *data, GlanceSlice *out, int max) {
  int n = 0;
  const char *p = data;
  while (p && *p && n < max) {
    const char *end = strchr(p, RS);
    size_t rec = end ? (size_t)(end - p) : strlen(p);
    const char *fs = memchr(p, FS, rec);
    size_t tl = fs ? (size_t)(fs - p) : rec;
    if (tl >= sizeof(out[n].text)) tl = sizeof(out[n].text) - 1;
    memcpy(out[n].text, p, tl);
    out[n].text[tl] = 0;
    out[n].expires = fs ? to_int(fs + 1) : 0;
    n++;
    p = end ? end + 1 : NULL;
  }
  return n;
}
