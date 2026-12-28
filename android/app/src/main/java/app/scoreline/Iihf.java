package app.scoreline;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Calendar;

/**
 * The World Juniors for alerts. ESPN doesn't carry it, so this reads the IIHF's own game feed
 * (the data behind iihf.com) and answers the few ESPN requests the alert checks make:
 * a team's schedule, a game's status and each team's score.
 */
final class Iihf {
    private Iihf() { }

    static final String API = "https://game-center-api.iihf.com/game-center/tournaments/";
    private static JSONArray cache;
    private static long cacheAt;
    private static int cacheFor;

    /** World Juniors tournament ids, by the year the tournament ends. */
    static int tournament() {
        Calendar c = Calendar.getInstance();
        int season = c.get(Calendar.YEAR) + (c.get(Calendar.MONTH) >= Calendar.JULY ? 1 : 0);
        switch (season) {
            case 2027: return 781;
            case 2028: return 786;
            default: return 0;
        }
    }

    static boolean handles(String url) {
        return url.contains("/hockey/wjc/") || url.contains("/hockey/leagues/wjc/");
    }

    static synchronized JSONArray games(int t) throws IOException {
        long now = System.currentTimeMillis();
        if (cache != null && cacheFor == t && now - cacheAt < 20_000L) return cache;
        String body = Alerts.get(API + t + "/schedule");
        JSONArray list;
        try {
            String b = body.trim();
            list = b.startsWith("[") ? new JSONArray(b) : new JSONObject(b).optJSONArray("games");
        } catch (JSONException e) { throw new IOException("Bad data from the IIHF"); }
        if (list == null) throw new IOException("Bad data from the IIHF");
        cache = list; cacheAt = now; cacheFor = t;
        return list;
    }

    static boolean decided(String c) {
        return c != null && c.matches("[A-Z]{3}") && !c.equals("WSF") && !c.equals("LSF");
    }

    static String name(String c) {
        switch (c) {
            case "AUT": return "Austria"; case "CAN": return "Canada"; case "CZE": return "Czechia";
            case "DEN": return "Denmark"; case "FIN": return "Finland"; case "GER": return "Germany";
            case "KAZ": return "Kazakhstan"; case "LAT": return "Latvia"; case "NOR": return "Norway";
            case "SLO": return "Slovenia"; case "SUI": return "Switzerland"; case "SVK": return "Slovakia";
            case "SWE": return "Sweden"; case "USA": return "United States";
            default: return c;
        }
    }

    static String state(JSONObject g) {
        String s = g.optString("status");
        if ("completed".equals(s)) return "post";
        if ("inPlay".equals(s)) return "in";
        String low = (s + " " + g.optString("statusText")).toLowerCase();
        if (low.contains("postpon") || low.contains("cancel")) return "post";
        return "pre";
    }

    static String detail(JSONObject g) {
        String st = state(g);
        if ("post".equals(st)) return g.optBoolean("shootout") ? "Final/SO" : g.optBoolean("overtime") ? "Final/OT" : "Final";
        if ("in".equals(st)) { String t = g.optString("statusText"); return t.isEmpty() ? "Live" : t; }
        return "Scheduled";
    }

    static JSONObject team(String c) throws JSONException {
        return new JSONObject().put("id", c).put("abbreviation", c).put("displayName", name(c)).put("shortDisplayName", name(c));
    }

    static JSONObject handle(String url) throws IOException {
        int t = tournament();
        if (url.contains("/news")) return new JSONObject();   // team news for the World Juniors comes from Google News
        try {
            // a team's schedule: /teams/CAN/schedule
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("/teams/(\\w+)/schedule").matcher(url);
            if (m.find()) {
                String code = m.group(1);
                JSONArray evs = new JSONArray();
                if (t > 0) {
                    JSONArray list = games(t);
                    for (int i = 0; i < list.length(); i++) {
                        JSONObject g = list.optJSONObject(i);
                        if (g == null) continue;
                        String h = g.optString("homeTeamCode"), a = g.optString("guestTeamCode");
                        if (!decided(h) || !decided(a) || !(code.equals(h) || code.equals(a))) continue;
                        String st = state(g);
                        JSONObject status = new JSONObject().put("type", new JSONObject().put("state", st).put("shortDetail", detail(g)).put("detail", detail(g)));
                        JSONArray cs = new JSONArray()
                                .put(new JSONObject().put("id", h).put("homeAway", "home").put("team", team(h)).put("score", "pre".equals(st) ? "" : String.valueOf(g.optInt("homeScore"))))
                                .put(new JSONObject().put("id", a).put("homeAway", "away").put("team", team(a)).put("score", "pre".equals(st) ? "" : String.valueOf(g.optInt("guestScore"))));
                        JSONObject comp = new JSONObject().put("status", status).put("competitors", cs).put("broadcasts", new JSONArray());
                        evs.put(new JSONObject().put("id", String.valueOf(t * 1000 + g.optInt("number")))
                                .put("date", g.optString("dateTime")).put("competitions", new JSONArray().put(comp)));
                    }
                }
                return new JSONObject().put("events", evs);
            }
            // a game's status or one team's score: /events/781012/competitions/781012/status, .../competitors/CAN/score
            m = java.util.regex.Pattern.compile("/events/(\\d+)/competitions/\\d+/(status|competitors/(\\w+)/score)").matcher(url);
            if (m.find() && t > 0) {
                long id = Long.parseLong(m.group(1));
                int number = (int) (id % 1000);
                JSONArray list = games((int) (id / 1000));
                for (int i = 0; i < list.length(); i++) {
                    JSONObject g = list.optJSONObject(i);
                    if (g == null || g.optInt("number") != number) continue;
                    if ("status".equals(m.group(2))) {
                        return new JSONObject().put("period", 0)
                                .put("type", new JSONObject().put("state", state(g)).put("shortDetail", detail(g)).put("detail", detail(g)));
                    }
                    String code = m.group(3);
                    int score = code.equals(g.optString("homeTeamCode")) ? g.optInt("homeScore") : g.optInt("guestScore");
                    return new JSONObject().put("value", score).put("displayValue", String.valueOf(score));
                }
                throw new IOException("Game not found");
            }
        } catch (JSONException e) {
            throw new IOException("Bad data from the IIHF");
        }
        throw new IOException("Not available for the World Juniors");
    }
}
