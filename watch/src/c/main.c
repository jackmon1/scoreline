// Scoreline for Pebble Time 2.
// The watch draws screens; the phone side (src/pkjs/index.js) fetches and organizes the data.
// Nothing runs in the background: data loads only while the app is open.

#include <pebble.h>
#include "parse.h"

// ---- message protocol (must match index.js) ----
enum { K_LIST = 0, K_TEXT = 1, K_TOAST = 2, K_GLANCE = 3, K_ERROR = 4, K_READY = 5, K_REFRESH = 6, K_RELOAD = 7 };

#define MAX_SCREENS 10
#define GLANCE_KEY 1
#define TITLE_H 24
#define TIMEOUT_MS 20000

#define C_ACCENT GColorCobaltBlue
#define C_FAV GColorChromeYellow
#define C_PIN GColorVividCerulean
#define C_LIVE GColorRed

typedef struct {
  Window *win;
  TextLayer *title;
  MenuLayer *menu;
  ScrollLayer *scroll;
  TextLayer *text;
  TextLayer *toast;
  AppTimer *toast_timer;
  bool is_text;
  char cmd[72];
  char title_text[44];
  int32_t req;
  // incoming chunks
  char *buf;
  size_t buf_len;
  int32_t got, expect;
  // parsed result
  ParsedList list;
  char *text_data;
  // state
  bool loading, refreshing, error, shown;
  char status[96];
  int32_t refresh_s;
  AppTimer *refresh_timer;
  AppTimer *timeout_timer;
} Screen;

static Screen *s_stack[MAX_SCREENS];
static int s_depth = 0;
static int32_t s_req = 0;
static bool s_ready = false;
static bool s_exiting = false;
static Screen *s_pending_send = NULL;
static AppTimer *s_retry_timer = NULL;

static Screen *push_screen(const char *cmd, bool is_text);

// ---------------------------------------------------------------- helpers
static Screen *top_screen(void) { return s_depth ? s_stack[s_depth - 1] : NULL; }
static bool is_top(Screen *s) { return s && top_screen() == s; }

static Screen *screen_for_req(int32_t req) {
  for (int i = 0; i < s_depth; i++) if (s_stack[i]->req == req) return s_stack[i];
  return NULL;
}

static void set_title(Screen *s, const char *t) {
  snprintf(s->title_text, sizeof(s->title_text), "%s", t && *t ? t : "Scoreline");
  if (s->title) text_layer_set_text(s->title, s->title_text);
}

// ---------------------------------------------------------------- sending
static void timeout_cb(void *ctx);
static void retry_cb(void *ctx);

static void send_now(Screen *s) {
  if (!s_ready) { s_pending_send = s; return; }
  DictionaryIterator *it;
  AppMessageResult r = app_message_outbox_begin(&it);
  if (r != APP_MSG_OK) {  // busy: try again shortly
    s_pending_send = s;
    if (!s_retry_timer) s_retry_timer = app_timer_register(150, retry_cb, NULL);
    return;
  }
  dict_write_cstring(it, MESSAGE_KEY_CMD, s->cmd);
  dict_write_int32(it, MESSAGE_KEY_REQ, s->req);
  app_message_outbox_send();
}

static char s_action_cmd[72];
static int32_t s_action_req = 0;
static AppTimer *s_action_timer = NULL;
static void send_action_now(void *ctx) {
  s_action_timer = NULL;
  if (!s_action_cmd[0]) return;
  DictionaryIterator *it;
  if (app_message_outbox_begin(&it) != APP_MSG_OK) { s_action_timer = app_timer_register(150, send_action_now, NULL); return; }
  dict_write_cstring(it, MESSAGE_KEY_CMD, s_action_cmd);
  dict_write_int32(it, MESSAGE_KEY_REQ, s_action_req);
  app_message_outbox_send();
  s_action_cmd[0] = 0;
}
static void send_action(const char *cmd, int32_t req) {
  snprintf(s_action_cmd, sizeof(s_action_cmd), "%s", cmd);
  s_action_req = req;
  send_action_now(NULL);
}

static void retry_cb(void *ctx) {
  s_retry_timer = NULL;
  Screen *s = s_pending_send;
  s_pending_send = NULL;
  if (s) send_now(s);
}

static void request(Screen *s, bool quiet) {
  s->req = ++s_req;
  s->got = 0;
  s->expect = 0;
  s->buf_len = 0;
  s->error = false;
  s->refreshing = quiet;
  if (!quiet) {
    s->loading = true;
    snprintf(s->status, sizeof(s->status), "Loading...");
    if (s->menu) menu_layer_reload_data(s->menu);
    if (s->text) text_layer_set_text(s->text, s->status);
  }
  if (s->timeout_timer) app_timer_cancel(s->timeout_timer);
  s->timeout_timer = app_timer_register(TIMEOUT_MS, timeout_cb, s);
  send_now(s);
}

static void timeout_cb(void *ctx) {
  Screen *s = ctx;
  s->timeout_timer = NULL;
  if (s->refreshing) { s->refreshing = false; return; }  // keep showing what we had
  if (!s->loading) return;
  s->loading = false;
  s->error = true;
  snprintf(s->status, sizeof(s->status), "Your phone didn't answer. Check that the Pebble app is running, then tap to retry.");
  if (s->menu) menu_layer_reload_data(s->menu);
  if (s->text) text_layer_set_text(s->text, s->status);
}

// ---------------------------------------------------------------- refresh & toast
static void refresh_cb(void *ctx) {
  Screen *s = ctx;
  s->refresh_timer = NULL;
  if (is_top(s) && !s->loading) request(s, true);
}
static void schedule_refresh(Screen *s) {
  if (s->refresh_timer) { app_timer_cancel(s->refresh_timer); s->refresh_timer = NULL; }
  if (s->refresh_s > 0 && is_top(s)) s->refresh_timer = app_timer_register(s->refresh_s * 1000, refresh_cb, s);
}

static void hide_toast(void *ctx) {
  Screen *s = ctx;
  s->toast_timer = NULL;
  if (s->toast) layer_set_hidden(text_layer_get_layer(s->toast), true);
}
static char s_toast_text[96];
static void show_toast(const char *msg) {
  Screen *s = top_screen();
  if (!s || !s->toast) return;
  snprintf(s_toast_text, sizeof(s_toast_text), "%s", msg);
  text_layer_set_text(s->toast, s_toast_text);
  layer_set_hidden(text_layer_get_layer(s->toast), false);
  if (s->toast_timer) app_timer_cancel(s->toast_timer);
  s->toast_timer = app_timer_register(2200, hide_toast, s);
  vibes_short_pulse();
}

// ---------------------------------------------------------------- menu callbacks
static bool showing_status(Screen *s) { return (s->loading && !s->list.count) || s->error || s->list.count == 0; }

static uint16_t num_sections(MenuLayer *m, void *ctx) {
  Screen *s = ctx;
  return showing_status(s) ? 1 : (uint16_t)s->list.n_sections;
}
static uint16_t num_rows(MenuLayer *m, uint16_t sec, void *ctx) {
  Screen *s = ctx;
  return showing_status(s) ? 1 : (uint16_t)s->list.sections[sec].count;
}
static int16_t header_h(MenuLayer *m, uint16_t sec, void *ctx) {
  Screen *s = ctx;
  if (showing_status(s)) return 0;
  return s->list.sections[sec].title ? 22 : 0;
}
static void draw_header(GContext *g, const Layer *cell, uint16_t sec, void *ctx) {
  Screen *s = ctx;
  if (showing_status(s) || !s->list.sections[sec].title) return;
  GRect b = layer_get_bounds(cell);
  graphics_context_set_fill_color(g, GColorLightGray);
  graphics_fill_rect(g, b, 0, GCornerNone);
  graphics_context_set_text_color(g, GColorBlack);
  graphics_draw_text(g, s->list.sections[sec].title, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(8, 2, b.size.w - 16, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static Item *item_at(Screen *s, MenuIndex *idx) {
  if (showing_status(s)) return NULL;
  Section *sec = &s->list.sections[idx->section];
  if (idx->row >= sec->count) return NULL;
  return &s->list.items[sec->first + idx->row];
}

static int right_gap(Item *it) {
  return (it->flags & (F_CHECKED | F_UNCHECKED)) ? 34 : (it->t3[0] ? 48 : 8);
}
static int16_t wrap_height(Item *it, int16_t row_w) {
  if (it->height) return it->height;
  GSize t1 = graphics_text_layout_get_content_size(it->t1, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                                                   GRect(0, 0, row_w - 10 - right_gap(it), 200), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  GSize t2 = {0, 0};
  if (it->t2[0])
    t2 = graphics_text_layout_get_content_size(it->t2, fonts_get_system_font(FONT_KEY_GOTHIC_14),
                                               GRect(0, 0, row_w - 18, 400), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  int16_t h = t1.h + t2.h + (it->t4[0] ? 18 : 0) + 10;
  it->height = h < 34 ? 34 : h;
  return it->height;
}

static int16_t cell_h(MenuLayer *m, MenuIndex *idx, void *ctx) {
  Screen *s = ctx;
  Item *it = item_at(s, idx);
  if (!it) return 120;
  if (it->flags & F_GAME) return 52;
  if (it->flags & F_BIG) return 60;
  if (it->flags & F_WRAP) {
    GRect b = layer_get_bounds(menu_layer_get_layer(m));
    return wrap_height(it, b.size.w);
  }
  return it->t2[0] ? 44 : 32;
}

static void draw_marker(GContext *g, GRect b, Item *it) {
  if (it->flags & F_FAV) { graphics_context_set_fill_color(g, C_FAV); graphics_fill_rect(g, GRect(0, 0, 4, b.size.h), 0, GCornerNone); }
  else if (it->flags & F_PIN) { graphics_context_set_fill_color(g, C_PIN); graphics_fill_rect(g, GRect(0, 0, 4, b.size.h), 0, GCornerNone); }
}

static void draw_check(GContext *g, GRect box, bool on, bool hl) {
  graphics_context_set_stroke_color(g, hl ? GColorWhite : GColorBlack);
  graphics_context_set_stroke_width(g, 2);
  graphics_draw_round_rect(g, box, 3);
  if (on) {
    graphics_context_set_fill_color(g, hl ? GColorWhite : C_ACCENT);
    graphics_fill_rect(g, grect_inset(box, GEdgeInsets(4)), 1, GCornersAll);
  }
}

static void draw_row(GContext *g, const Layer *cell, MenuIndex *idx, void *ctx) {
  Screen *s = ctx;
  GRect b = layer_get_bounds(cell);
  bool hl = menu_cell_layer_is_highlighted(cell);
  GColor fg = hl ? GColorWhite : GColorBlack;
  GColor dim = hl ? GColorWhite : GColorDarkGray;
  GFont f18b = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  GFont f18 = fonts_get_system_font(FONT_KEY_GOTHIC_18);
  GFont f14 = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  GFont f24b = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  GFont f28b = fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);

  Item *it = item_at(s, idx);
  if (!it) {  // loading / error / empty
    graphics_context_set_text_color(g, fg);
    const char *msg = s->list.count == 0 && !s->loading && !s->error ? "Nothing to show" : s->status;
    graphics_draw_text(g, msg, f18, GRect(10, 8, b.size.w - 20, b.size.h - 10), GTextOverflowModeWordWrap,
                       GTextAlignmentCenter, NULL);
    return;
  }
  draw_marker(g, b, it);
  bool muted = (it->flags & F_MUTED) && !hl;
  graphics_context_set_text_color(g, muted ? GColorDarkGray : fg);

  if (it->flags & F_GAME) {
    // two teams on the left, scores in the middle, status on the right
    int sx = b.size.w - 64;
    bool fin = it->flags & F_FINAL;
    graphics_draw_text(g, it->t1, f18b, GRect(10, 3, sx - 46, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_draw_text(g, it->t2, f18b, GRect(10, 25, sx - 46, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_draw_text(g, it->t4, f18b, GRect(sx - 40, 3, 36, 22), GTextOverflowModeFill, GTextAlignmentRight, NULL);
    graphics_draw_text(g, it->t5, f18b, GRect(sx - 40, 25, 36, 22), GTextOverflowModeFill, GTextAlignmentRight, NULL);
    graphics_context_set_text_color(g, (it->flags & F_LIVE) && !hl ? C_LIVE : (fin ? dim : fg));
    graphics_draw_text(g, it->t3, f14, GRect(sx + 4, 8, 60, 36), GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    if (it->flags & F_LIVE) {
      graphics_context_set_fill_color(g, hl ? GColorWhite : C_LIVE);
      graphics_fill_circle(g, GPoint(b.size.w - 7, 7), 3);
    }
    return;
  }
  if (it->flags & F_BIG) {
    graphics_draw_text(g, it->t1, f24b, GRect(10, 2, b.size.w - 70, 30), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(g, dim);
    graphics_draw_text(g, it->t2, f14, GRect(10, 34, b.size.w - 70, 20), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(g, (it->flags & F_FINAL) && !hl ? GColorDarkGray : fg);
    graphics_draw_text(g, it->t4, f28b, GRect(b.size.w - 66, 10, 58, 34), GTextOverflowModeFill, GTextAlignmentRight, NULL);
    return;
  }
  bool toggle = it->flags & (F_CHECKED | F_UNCHECKED);
  int right = right_gap(it);
  if (it->flags & F_WRAP) {
    GSize t1 = graphics_text_layout_get_content_size(it->t1, f18b, GRect(0, 0, b.size.w - 10 - right, 200),
                                                     GTextOverflowModeWordWrap, GTextAlignmentLeft);
    graphics_draw_text(g, it->t1, f18b, GRect(10, 2, b.size.w - 10 - right, t1.h + 4), GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(g, dim);
    graphics_draw_text(g, it->t2, f14, GRect(10, 4 + t1.h, b.size.w - 18, b.size.h - t1.h), GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    if (it->t4[0]) {
      graphics_context_set_text_color(g, fg);
      graphics_draw_text(g, it->t4, f14, GRect(10, b.size.h - 20, b.size.w - 18, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    }
  } else {
    int y = it->t2[0] ? 2 : 5;
    graphics_draw_text(g, it->t1, f18b, GRect(10, y, b.size.w - 10 - right, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    if (it->t2[0]) {
      graphics_context_set_text_color(g, dim);
      graphics_draw_text(g, it->t2, f14, GRect(10, 23, b.size.w - 10 - right, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    }
  }
  if (it->t3[0] && !toggle) {
    bool red = (it->flags & F_LIVE) || !strcmp(it->t3, "OUT");
    graphics_context_set_text_color(g, red && !hl ? C_LIVE : fg);
    graphics_draw_text(g, it->t3, f14, GRect(b.size.w - 46, 4, 40, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
  if (toggle) draw_check(g, GRect(b.size.w - 28, (b.size.h - 18) / 2, 18, 18), it->flags & F_CHECKED, hl);
}

static void select_click(MenuLayer *m, MenuIndex *idx, void *ctx) {
  Screen *s = ctx;
  Item *it = item_at(s, idx);
  if (!it) {  // tap the status row to retry
    if (s->error || (!s->loading && s->list.count == 0)) request(s, false);
    return;
  }
  if (!it->key[0]) return;
  if (it->flags & F_ACTION) {
    // send the action; the phone answers with a short message and refreshes this screen
    send_action(it->key, s->req);
    return;
  }
  push_screen(it->key, (it->flags & F_TEXT) != 0);
}

// ---------------------------------------------------------------- incoming data
static void apply_list(Screen *s) {
  parsed_list_free(&s->list);
  parse_list(s->buf, s->buf_len, &s->list);
  s->loading = false;
  s->refreshing = false;
  if (s->menu) {
    MenuIndex sel = menu_layer_get_selected_index(s->menu);
    menu_layer_reload_data(s->menu);
    if (!showing_status(s) && sel.section < s->list.n_sections && sel.row < s->list.sections[sel.section].count)
      menu_layer_set_selected_index(s->menu, sel, MenuRowAlignNone, false);
  }
  schedule_refresh(s);
}

static void apply_text(Screen *s) {
  free(s->text_data);
  s->text_data = malloc(s->buf_len + 1);
  if (!s->text_data) return;
  memcpy(s->text_data, s->buf, s->buf_len);
  s->text_data[s->buf_len] = 0;
  s->loading = false;
  if (!s->text) return;
  text_layer_set_text(s->text, s->text_data);
  GRect frame = layer_get_frame(scroll_layer_get_layer(s->scroll));
  GSize size = text_layer_get_content_size(s->text);
  size.h += 30;
  size.w = frame.size.w;
  layer_set_frame(text_layer_get_layer(s->text), GRect(0, 0, frame.size.w, size.h));
  scroll_layer_set_content_size(s->scroll, size);
}

static void inbox_received(DictionaryIterator *it, void *ctx) {
  Tuple *t_kind = dict_find(it, MESSAGE_KEY_KIND);
  if (!t_kind) return;
  int32_t kind = t_kind->value->int32;
  Tuple *t_req = dict_find(it, MESSAGE_KEY_REQ);
  Tuple *t_data = dict_find(it, MESSAGE_KEY_DATA);
  const char *data = t_data ? t_data->value->cstring : "";

  if (kind == K_READY) {
    s_ready = true;
    for (int i = 0; i < s_depth; i++)
      if (s_stack[i]->loading) send_now(s_stack[i]);
    return;
  }
  if (kind == K_TOAST) { show_toast(data); return; }
  if (kind == K_RELOAD) {  // settings changed in the Pebble app: go back to the start screen and reload it
    while (s_depth > 1) window_stack_remove(s_stack[s_depth - 1]->win, false);
    if (s_depth) request(s_stack[0], false);
    if (*data) show_toast(data);
    return;
  }
  if (kind == K_GLANCE) {
    persist_write_string(GLANCE_KEY, data);
    return;
  }
  Screen *s = t_req ? screen_for_req(t_req->value->int32) : NULL;
  if (!s) return;  // the screen was closed
  if (kind == K_REFRESH) { request(s, true); return; }
  if (kind == K_ERROR) {
    s->loading = false;
    s->refreshing = false;
    s->error = true;
    snprintf(s->status, sizeof(s->status), "%s. Tap to retry.", data);
    if (s->menu) menu_layer_reload_data(s->menu);
    if (s->text) text_layer_set_text(s->text, s->status);
    return;
  }
  Tuple *t_idx = dict_find(it, MESSAGE_KEY_IDX);
  Tuple *t_count = dict_find(it, MESSAGE_KEY_COUNT);
  int32_t idx = t_idx ? t_idx->value->int32 : 0;
  int32_t count = t_count ? t_count->value->int32 : 1;
  if (idx == 0) {
    s->buf_len = 0;
    s->got = 0;
    s->expect = count;
    Tuple *t_title = dict_find(it, MESSAGE_KEY_TITLE);
    if (t_title) set_title(s, t_title->value->cstring);
    Tuple *t_ref = dict_find(it, MESSAGE_KEY_REFRESH);
    s->refresh_s = t_ref ? t_ref->value->int32 : 0;
  } else if (idx != s->got) {
    return;  // out of order: ignore (the phone resends from the start on a new request)
  }
  size_t n = strlen(data);
  char *nb = realloc(s->buf, s->buf_len + n + 1);
  if (!nb) return;
  s->buf = nb;
  memcpy(s->buf + s->buf_len, data, n);
  s->buf_len += n;
  s->buf[s->buf_len] = 0;
  s->got++;
  if (s->got < s->expect) return;
  if (s->timeout_timer) { app_timer_cancel(s->timeout_timer); s->timeout_timer = NULL; }
  if (kind == K_LIST) apply_list(s);
  else apply_text(s);
}

static void outbox_failed(DictionaryIterator *it, AppMessageResult reason, void *ctx) {
  // try once more shortly; the screen's timeout reports if it keeps failing
  Screen *s = top_screen();
  if (s && s->loading && !s_retry_timer) {
    s_pending_send = s;
    s_retry_timer = app_timer_register(400, retry_cb, NULL);
  }
}

// ---------------------------------------------------------------- windows
static void window_load(Window *w) {
  Screen *s = window_get_user_data(w);
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);

  s->title = text_layer_create(GRect(0, 0, b.size.w, TITLE_H));
  text_layer_set_background_color(s->title, C_ACCENT);
  text_layer_set_text_color(s->title, GColorWhite);
  text_layer_set_font(s->title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD));
  text_layer_set_text_alignment(s->title, GTextAlignmentCenter);
  set_title(s, s->title_text[0] ? s->title_text : "Scoreline");
  GRect body = GRect(0, TITLE_H, b.size.w, b.size.h - TITLE_H);

  if (s->is_text) {
    s->scroll = scroll_layer_create(body);
    scroll_layer_set_click_config_onto_window(s->scroll, w);
    s->text = text_layer_create(GRect(0, 0, body.size.w, 2000));
    text_layer_set_font(s->text, fonts_get_system_font(FONT_KEY_GOTHIC_18));
    text_layer_set_overflow_mode(s->text, GTextOverflowModeWordWrap);
    text_layer_set_text(s->text, s->status);
    layer_set_frame(text_layer_get_layer(s->text), GRect(6, 4, body.size.w - 12, 2000));
    scroll_layer_add_child(s->scroll, text_layer_get_layer(s->text));
    layer_add_child(root, scroll_layer_get_layer(s->scroll));
  } else {
    s->menu = menu_layer_create(body);
    menu_layer_set_callbacks(s->menu, s, (MenuLayerCallbacks){
      .get_num_sections = num_sections,
      .get_num_rows = num_rows,
      .get_cell_height = cell_h,
      .get_header_height = header_h,
      .draw_header = draw_header,
      .draw_row = draw_row,
      .select_click = select_click,
    });
    menu_layer_set_highlight_colors(s->menu, C_ACCENT, GColorWhite);
    menu_layer_set_click_config_onto_window(s->menu, w);
    layer_add_child(root, menu_layer_get_layer(s->menu));
  }
  layer_add_child(root, text_layer_get_layer(s->title));

  s->toast = text_layer_create(GRect(8, b.size.h - 58, b.size.w - 16, 50));
  text_layer_set_background_color(s->toast, GColorBlack);
  text_layer_set_text_color(s->toast, GColorWhite);
  text_layer_set_font(s->toast, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD));
  text_layer_set_text_alignment(s->toast, GTextAlignmentCenter);
  text_layer_set_overflow_mode(s->toast, GTextOverflowModeWordWrap);
  layer_set_hidden(text_layer_get_layer(s->toast), true);
  layer_add_child(root, text_layer_get_layer(s->toast));
}

static void window_appear(Window *w) {
  Screen *s = window_get_user_data(w);
  if (s_exiting) return;
  if (!s->shown) { s->shown = true; return; }  // first time: its request is already on the way
  // Coming back to a screen: refresh it if it shows live games, or ask again if it never loaded
  if (s->refresh_s > 0 && !s->loading) request(s, true);
  else if (s->loading && s_ready) send_now(s);
}

static void window_disappear(Window *w) {
  Screen *s = window_get_user_data(w);
  if (s->refresh_timer) { app_timer_cancel(s->refresh_timer); s->refresh_timer = NULL; }
}

static void window_unload(Window *w) {
  Screen *s = window_get_user_data(w);
  if (s->refresh_timer) app_timer_cancel(s->refresh_timer);
  if (s->timeout_timer) app_timer_cancel(s->timeout_timer);
  if (s->toast_timer) app_timer_cancel(s->toast_timer);
  if (s_pending_send == s) s_pending_send = NULL;
  if (s->menu) menu_layer_destroy(s->menu);
  if (s->text) text_layer_destroy(s->text);
  if (s->scroll) scroll_layer_destroy(s->scroll);
  text_layer_destroy(s->title);
  text_layer_destroy(s->toast);
  parsed_list_free(&s->list);
  free(s->buf);
  free(s->text_data);
  for (int i = 0; i < s_depth; i++) {
    if (s_stack[i] == s) {
      for (int j = i; j < s_depth - 1; j++) s_stack[j] = s_stack[j + 1];
      s_depth--;
      break;
    }
  }
  window_destroy(w);
  free(s);
}

static Screen *push_screen(const char *cmd, bool is_text) {
  if (s_depth >= MAX_SCREENS) {  // drop the oldest non-root screen to keep memory in check
    window_stack_remove(s_stack[1]->win, false);
  }
  Screen *s = calloc(1, sizeof(Screen));
  if (!s) return NULL;
  snprintf(s->cmd, sizeof(s->cmd), "%s", cmd);
  s->is_text = is_text;
  snprintf(s->status, sizeof(s->status), "Loading...");
  s->win = window_create();
  window_set_user_data(s->win, s);
  window_set_window_handlers(s->win, (WindowHandlers){
    .load = window_load, .appear = window_appear, .disappear = window_disappear, .unload = window_unload,
  });
  s_stack[s_depth++] = s;
  window_stack_push(s->win, true);
  request(s, false);
  return s;
}

// ---------------------------------------------------------------- app glance
static void glance_reload(AppGlanceReloadSession *session, size_t limit, void *ctx) {
  static char data[512];
  if (persist_read_string(GLANCE_KEY, data, sizeof(data)) <= 0) return;
  static GlanceSlice slices[6];
  int n = parse_glance(data, slices, 6);
  time_t now = time(NULL);
  size_t added = 0;
  for (int i = 0; i < n && added < limit; i++) {
    if (slices[i].expires && slices[i].expires <= now) continue;
    AppGlanceSlice slice = {
      .layout = { .icon = APP_GLANCE_SLICE_DEFAULT_ICON, .subtitle_template_string = slices[i].text },
      .expiration_time = slices[i].expires ? slices[i].expires : APP_GLANCE_SLICE_NO_EXPIRATION,
    };
    if (app_glance_add_slice(session, slice) == APP_GLANCE_RESULT_SUCCESS) added++;
  }
}

// ---------------------------------------------------------------- app
static void init(void) {
#if defined(PBL_TOUCH)
  app_touch_navigation_enable(true);  // tap rows and swipe to scroll
#endif
  app_message_register_inbox_received(inbox_received);
  app_message_register_outbox_failed(outbox_failed);
  uint32_t inbox = app_message_inbox_size_maximum();
  if (inbox > 4096) inbox = 4096;
  app_message_open(inbox, 256);
  push_screen("start", false);
}

static void deinit(void) {
  s_exiting = true;
  app_glance_reload(glance_reload, NULL);  // the next game, shown under the app name
  while (s_depth) window_stack_remove(s_stack[s_depth - 1]->win, false);
}

int main(void) {
  init();
  app_event_loop();
  deinit();
}
