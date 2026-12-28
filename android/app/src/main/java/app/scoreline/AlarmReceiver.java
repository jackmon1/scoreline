package app.scoreline;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Fires on the exact alarm (as each game starts, every 10 minutes while one is on, and a quiet check every 2 hours)
 * and after a reboot or update. Starts the visible live tracker only for a game in progress whose team has
 * Scoring updates on; start and final alerts are checked quietly, with no notification.
 */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final Context c = context.getApplicationContext();
        String action = intent == null ? null : intent.getAction();
        if (Alerts.ACTION_HIDE.equals(action)) { // the live tracker was swiped away
            Alerts.prefs(c).edit().putBoolean("liveHidden", true).apply();
            return;
        }
        if (!Alerts.ACTION_LIVE.equals(action)) {
            try { Alerts.schedule(c); } catch (Throwable ignored) { }
        }
        if (Alerts.needsLive(c) && Alerts.startLive(c)) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                Alerts.run(c, false);
                if (Alerts.needsLive(c)) Alerts.startLive(c);
            } catch (Throwable ignored) { }
            try { Alerts.scheduleAlarm(c, System.currentTimeMillis()); } catch (Throwable ignored) { }
            pending.finish();
        }).start();
    }
}
