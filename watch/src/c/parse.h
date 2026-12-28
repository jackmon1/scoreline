// Turns the phone's compact list format into rows the watch can draw.
// Records are separated by 0x1E, fields by 0x1F: flags, key, t1, t2, t3, t4, t5.
#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

enum {
  F_SECTION = 1, F_LIVE = 2, F_FAV = 4, F_PIN = 8, F_FINAL = 16, F_TEXT = 32, F_ACTION = 64,
  F_CHECKED = 128, F_GAME = 256, F_UNCHECKED = 512, F_BIG = 1024, F_WRAP = 2048, F_MUTED = 4096
};

typedef struct {
  uint16_t flags;
  int16_t height;  // cached row height for wrapped rows
  char *key, *t1, *t2, *t3, *t4, *t5;
} Item;

typedef struct {
  const char *title;  // NULL for an untitled section
  int first;
  int count;
} Section;

typedef struct {
  char *data;
  Item *items;
  int count;
  Section *sections;
  int n_sections;
} ParsedList;

typedef struct {
  char text[152];
  int32_t expires;  // unix time; 0 = never
} GlanceSlice;

void parse_list(const char *buf, size_t len, ParsedList *out);
void parsed_list_free(ParsedList *l);
int parse_glance(const char *data, GlanceSlice *out, int max);
