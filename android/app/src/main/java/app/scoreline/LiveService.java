package app.scoreline;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The live tracker. Runs only while a game is on for a team with Scoring updates switched on.
 * A quick check finishes in seconds and stops, so Android never shows its notification.
 * While one of your teams is playing it stays on, keeps the phone's processor awake,
 * checks every minute, and shows the live score in the notification shade.
 */
public class LiveService extends Service {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wake;
    private boolean running = false;
    private boolean shownLive = false;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            Alerts.channels(this);
            Notification n = Alerts.checkingNotification(this);
            if (Build.VERSION.SDK_INT >= 34) startForeground(Alerts.LIVE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(Alerts.LIVE_ID, n);
        } catch (Throwable e) {
            Alerts.prefs(this).edit().putString("lastError", "Background check couldn't start: " + e).apply();
            stopSelf();
            return START_NOT_STICKY;
        }
        holdWake();
        if (!running) {
            running = true;
            tick();
        }
        return START_STICKY;
    }

    /** Keeps the processor awake so the once-a-minute check isn't frozen while the screen is off. */
    private void holdWake() {
        try {
            if (wake == null) {
                PowerManager pm = getSystemService(PowerManager.class);
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "scoreline:live");
                wake.setReferenceCounted(false);
            }
            wake.acquire(4 * 60_000L); // renewed every minute; lapses on its own if anything goes wrong
        } catch (Throwable ignored) { }
    }

    private void releaseWake() {
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Throwable ignored) { }
    }

    private void tick() {
        holdWake();
        worker.execute(() -> {
            List<String> lines;
            try {
                lines = Alerts.run(getApplicationContext(), true);
            } catch (Throwable e) {
                lines = new ArrayList<>();
                if (shownLive) lines.add("Reconnecting…");
            }
            final List<String> result = lines;
            main.post(() -> {
                if (!running) return;
                if (result.isEmpty()) { finish(); return; }
                try {
                    // swiped away: keep checking and alerting, just don't bring the tracker back
                    boolean hidden = Alerts.prefs(this).getBoolean("liveHidden", false);
                    NotificationManager nm = getSystemService(NotificationManager.class);
                    if (!hidden) nm.notify(Alerts.LIVE_ID, Alerts.liveNotification(this, result));
                    shownLive = true;
                } catch (Throwable ignored) { }
                main.postDelayed(this::tick, 60_000L);
            });
        });
    }

    private void finish() {
        running = false;
        Alerts.prefs(this).edit().putBoolean("liveHidden", false).apply(); // shows again for the next game
        main.removeCallbacksAndMessages(null);
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Throwable ignored) { }
        releaseWake();
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        main.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        releaseWake();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
