# Scoreline

Scores, news, rankings, rosters, play-by-play, betting lines and alerts for the teams you follow.
A standalone Android app: everything it shows is built into the APK, and it talks only to ESPN, Google News and,
for the World Juniors, the IIHF's game feed.

## Build

Run `build-scoreline.sh` again any time. It sets up what it needs (Java 17, the Android SDK, Gradle),
rewrites this folder from the copy inside the script, and builds `Scoreline.apk` here.
If a phone is plugged in with USB debugging on, it offers to install it.

## Layout

- `app/src/main/assets/index.html` – the app's screens (HTML, CSS and JavaScript in one file)
- `app/src/main/java/app/scoreline/`
  - `MainActivity.java` – shows the screens and connects them to Android (permissions, battery, alerts)
  - `Alerts.java` – the alert engine: finds your teams' games, checks scores, news from ESPN and Google News
  - `Iihf.java` – the World Juniors for alerts (ESPN doesn't carry it, so this reads the IIHF's feed)
  - `LiveService.java` – the live score notification and once-a-minute checks while a team with Scoring updates on is playing
  - `AlarmReceiver.java` – exact alarms that start those checks, and restarts them after a reboot
  - `CheckJob.java` – a backup check Android runs about every 15 minutes
  - `App.java` – records crashes so the next launch can show what went wrong
- `app/scoreline.jks` – the signing key. Keep it: Android only installs updates signed with the same key.

Note: running the script again replaces the source files with the script's copy, so make changes in the script
(or copy your edited files somewhere safe first).
