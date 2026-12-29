package app.goals;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.app.NotificationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.webkit.*;
import android.widget.TextView;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Map;
import org.json.JSONObject;

public class MainActivity extends Activity {
    // A made-up address served from inside the app. It must never change: the saved goals belong to it.
    static final String HOME = "https://goals.app.invalid/";
    static final Map<String, String> TYPES = Map.of("html", "text/html", "js", "text/javascript", "css", "text/css", "png", "image/png");
    static final int PICK = 1, SAVE = 2;
    static long stopped; // when the page last stopped, so that it does not restart forever
    WebView web;
    ValueCallback<Uri[]> picking;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        setContentView(web);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true); // for photos and files you pick
        web.addJavascriptInterface(new Phone(), "Phone");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return serve(r.getUrl()); }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return !r.getUrl().toString().startsWith(HOME); }
            // Phones with little memory may stop the page. Start it again instead of crashing.
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                long now = SystemClock.elapsedRealtime();
                boolean again = stopped > 0 && now - stopped < 60000;
                stopped = now;
                if (again) showStopped(); else recreate();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = callback;
                Intent i = params.createIntent();
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(i, PICK); } catch (RuntimeException e) { picking = null; return false; }
                return true;
            }
        });
        String page = getIntent().getStringExtra("page"), last = saved == null ? null : saved.getString("url");
        web.loadUrl(last != null && last.startsWith(HOME) ? last : HOME + "#" + (page == null ? "today" : page));
        Reminders.schedule(this);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0);
    }

    void showStopped() {
        TextView note = new TextView(this);
        note.setPadding(60, 120, 60, 60);
        note.setTextSize(18);
        note.setText("Goals keeps stopping on this phone. Nothing has been deleted.\n\nUpdate \"Android System WebView\" and Chrome in the Play Store, restart the phone, then open Goals again.");
        setContentView(note);
        web.destroy();
        web = null;
    }

    WebResourceResponse serve(Uri uri) {
        String path = uri.getPath() == null || uri.getPath().length() < 2 ? "index.html" : uri.getPath().substring(1);
        try {
            if (!uri.toString().startsWith(HOME)) throw new FileNotFoundException();
            return new WebResourceResponse(TYPES.getOrDefault(path.substring(path.lastIndexOf('.') + 1), "text/plain"), "utf-8", getAssets().open(path));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, new ByteArrayInputStream(new byte[0]));
        }
    }

    void js(String code) { if (web != null) web.evaluateJavascript(code, null); }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        String page = i.getStringExtra("page");
        if (page != null) js("location.hash = " + JSONObject.quote("#" + page));
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) out.putString("url", web.getUrl());
    }

    @Override public void onBackPressed() {
        if (web == null) { finish(); return; }
        web.evaluateJavascript("!!(window.phoneBack && phoneBack())", handled -> {
            if ("true".equals(handled)) return;
            if (web.canGoBack()) web.goBack(); else finish();
        });
    }

    File draft() { return new File(getCacheDir(), "backup.txt"); }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK) {
            if (picking != null) picking.onReceiveValue(picked(result, data));
            picking = null;
        } else if (request == SAVE) {
            Uri to = result == RESULT_OK && data != null ? data.getData() : null;
            new Thread(() -> {
                String state = "cancelled";
                if (to != null) try (OutputStream out = getContentResolver().openOutputStream(to, "wt")) {
                    Files.copy(draft().toPath(), out);
                    state = "saved";
                } catch (Exception e) { state = "failed"; }
                draft().delete();
                String done = state;
                runOnUiThread(() -> js("window.backupDone && backupDone('" + done + "')"));
            }).start();
        }
    }

    static Uri[] picked(int result, Intent data) {
        if (result != RESULT_OK || data == null) return null;
        ClipData many = data.getClipData();
        if (many == null) return data.getData() == null ? null : new Uri[] {data.getData()};
        Uri[] out = new Uri[many.getItemCount()];
        for (int n = 0; n < out.length; n++) out[n] = many.getItemAt(n).getUri();
        return out;
    }

    /** What the screens can ask the phone to do. */
    class Phone {
        @JavascriptInterface public boolean addToBackup(String text, boolean first) {
            try (OutputStream out = new FileOutputStream(draft(), !first)) { out.write(text.getBytes(StandardCharsets.UTF_8)); return true; } catch (IOException e) { return false; }
        }
        @JavascriptInterface public void saveBackup(String name) {
            open(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("text/plain").putExtra(Intent.EXTRA_TITLE, name), SAVE);
        }
        @JavascriptInterface public void share(String text) {
            open(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Share with"), 0);
        }
        @JavascriptInterface public void copy(String text) {
            runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Goals", text)));
        }
        @JavascriptInterface public String reminders() throws Exception {
            JSONObject out = new JSONObject().put("allowed", getSystemService(NotificationManager.class).areNotificationsEnabled());
            for (String kind : Reminders.KINDS) out.put(kind, new JSONObject().put("on", Reminders.isOn(MainActivity.this, kind)).put("time", Reminders.time(MainActivity.this, kind)));
            return out.toString();
        }
        @JavascriptInterface public boolean setReminder(String kind, boolean on, String time) {
            if (!time.matches("([01]\\d|2[0-3]):[0-5]\\d") || !java.util.Arrays.asList(Reminders.KINDS).contains(kind)) return false;
            Reminders.prefs(MainActivity.this).edit().putBoolean(kind + "On", on).putString(kind + "Time", time).apply();
            Reminders.schedule(MainActivity.this);
            return true;
        }
        @JavascriptInterface public void testReminder() { Reminders.show(MainActivity.this, "weekly"); }
        @JavascriptInterface public void notificationSettings() {
            open(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()), 0);
        }
        void open(Intent i, int request) {
            runOnUiThread(() -> { try { startActivityForResult(i, request); } catch (RuntimeException e) { js("window.backupDone && backupDone('failed')"); } });
        }
    }
}
