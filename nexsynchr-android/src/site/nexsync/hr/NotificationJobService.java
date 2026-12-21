package site.nexsync.hr;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class NotificationJobService extends JobService {
    public static final String CHANNEL_ID = "nexsync_updates";
    public static final int JOB_ID = 4101;
    private static final String API_BASE = "https://www.nexsync.site/api/";
    private static final String SITE_ORIGIN = "https://www.nexsync.site/";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    public boolean onStartJob(JobParameters params) {
        executor.execute(() -> {
            try {
                checkAndNotify();
            } finally {
                jobFinished(params, false);
            }
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }

    private void checkAndNotify() {
        String cookie = CookieManager.getInstance().getCookie(SITE_ORIGIN);
        if (cookie == null || cookie.trim().isEmpty()) {
            return;
        }

        int inbox = parseIntResponse(postApi("getInboxNotificationCount", "[]", cookie), 0);
        if (inbox < 0) return; // Session expired or server unreachable

        int forms = 0;
        String formsRaw = postApi("getFormReviewSummary", "[\"ALL\"]", cookie);
        if (formsRaw != null) {
            try {
                forms = new JSONObject(formsRaw).optInt("pending", 0);
            } catch (Exception ignored) {}
        }

        int incidents = 0;
        String incRaw = postApi("getIncidentBadgeCounts", "[]", cookie);
        if (incRaw != null) {
            try {
                JSONObject obj = new JSONObject(incRaw);
                incidents = obj.optInt("track", 0) + obj.optInt("review", 0);
            } catch (Exception ignored) {}
        }

        int changelog = parseIntResponse(postApi("getChangelogUnreadCount", "[]", cookie), 0);
        if (changelog < 0) changelog = 0;

        SharedPreferences prefs = getSharedPreferences("nexsync_notify", MODE_PRIVATE);
        int prevInbox = prefs.getInt("inbox", 0);
        int prevForms = prefs.getInt("forms", 0);
        int prevIncidents = prefs.getInt("incidents", 0);
        int prevChangelog = prefs.getInt("changelog", 0);

        List<String> updates = new ArrayList<>();
        if (inbox > prevInbox) updates.add(inbox + " unread Inbox item" + (inbox == 1 ? "" : "s"));
        if (forms > prevForms) updates.add(forms + " pending form review" + (forms == 1 ? "" : "s"));
        if (incidents > prevIncidents) updates.add(incidents + " active incident item" + (incidents == 1 ? "" : "s"));
        if (changelog > prevChangelog) updates.add(changelog + " new changelog update" + (changelog == 1 ? "" : "s"));

        prefs.edit()
            .putInt("inbox", inbox)
            .putInt("forms", forms)
            .putInt("incidents", incidents)
            .putInt("changelog", changelog)
            .apply();

        if (!updates.isEmpty()) {
            showNotification(String.join(" • ", updates));
        }
    }

    private int parseIntResponse(String raw, int fallback) {
        if (raw == null) return -1;
        try {
            return Integer.parseInt(raw.trim());
        } catch (Exception e) {
            return fallback;
        }
    }

    private String postApi(String fn, String argsJson, String cookie) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(API_BASE + fn);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Cookie", cookie);

            byte[] body = ("{\"args\":" + argsJson + "}").getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            if (conn.getResponseCode() != 200) return null;
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
            )) {
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) sb.append(line);
                return sb.toString();
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showNotification(String summary) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "NexSyncHR Updates",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("Notifications for Inbox, Forms, Incidents, and HR updates");
            nm.createNotificationChannel(channel);
        }

        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notification = builder
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("NexSyncHR Activity Update")
            .setContentText(summary)
            .setStyle(new Notification.BigTextStyle().bigText(summary))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build();

        nm.notify(1001, notification);
    }
}
