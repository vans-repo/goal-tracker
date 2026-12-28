package app.goals;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import java.util.Calendar;

public class Reminders extends BroadcastReceiver {
    static final String[] KINDS = {"weekly", "daily"};
    static final String SHOW = "app.goals.SHOW";

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("reminders", Context.MODE_PRIVATE); }
    static boolean isOn(Context c, String kind) { return prefs(c).getBoolean(kind + "On", kind.equals("weekly")); }
    static String time(Context c, String kind) { return prefs(c).getString(kind + "Time", kind.equals("weekly") ? "19:00" : "20:00"); }

    /** The next time after now. Weekly means Sunday. */
    static long next(String kind, String time, long now) {
        Calendar t = Calendar.getInstance();
        t.setTimeInMillis(now);
        t.set(Calendar.HOUR_OF_DAY, Integer.parseInt(time.substring(0, 2)));
        t.set(Calendar.MINUTE, Integer.parseInt(time.substring(3, 5)));
        t.set(Calendar.SECOND, 0);
        t.set(Calendar.MILLISECOND, 0);
        while (t.getTimeInMillis() <= now || (kind.equals("weekly") && t.get(Calendar.DAY_OF_WEEK) != Calendar.SUNDAY)) t.add(Calendar.DAY_OF_MONTH, 1);
        return t.getTimeInMillis();
    }

    static void schedule(Context c) {
        AlarmManager alarms = c.getSystemService(AlarmManager.class);
        for (String kind : KINDS) {
            Intent i = new Intent(c, Reminders.class).setAction(SHOW + "." + kind);
            PendingIntent p = PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            alarms.cancel(p);
            long at = isOn(c, kind) ? next(kind, time(c, kind), System.currentTimeMillis()) : 0;
            prefs(c).edit().putLong(kind + "Next", at).apply();
            if (at == 0) continue;
            if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
        }
    }

    static void show(Context c, String kind) {
        boolean weekly = kind.equals("weekly");
        NotificationManager notes = c.getSystemService(NotificationManager.class);
        notes.createNotificationChannel(new NotificationChannel("reminders", "Reminders", NotificationManager.IMPORTANCE_HIGH));
        Intent open = new Intent(c, MainActivity.class).setAction(kind).putExtra("page", weekly ? "review" : "today");
        notes.notify(weekly ? 1 : 2, new Notification.Builder(c, "reminders")
            .setSmallIcon(R.drawable.tick).setColor(c.getColor(R.color.brand))
            .setContentTitle(weekly ? "Time for your weekly review" : "Time to check in")
            .setContentText(weekly ? "See what moved, what slipped and what to change." : "Tick off today and write down your thoughts.")
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build());
    }

    @Override public void onReceive(Context c, Intent i) {
        String action = String.valueOf(i.getAction());
        long now = System.currentTimeMillis();
        for (String kind : KINDS) {
            long due = prefs(c).getLong(kind + "Next", 0);
            // After a restart, catch up on a reminder missed in the last day while the phone was off.
            boolean missed = Intent.ACTION_BOOT_COMPLETED.equals(action) && due > 0 && due <= now && now - due < 86400000L;
            if (action.equals(SHOW + "." + kind) || missed) show(c, kind);
        }
        schedule(c);
    }
}
