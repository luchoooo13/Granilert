package com.granilert.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

public class HailService extends Service {
    static final String CH_ALERT = "granilert_alert_v2", CH_WATCH = "granilert_watch", CH_MILD = "granilert_mild_v1";
    MediaPlayer mp;
    TextToSpeech tts;
    boolean ringing;
    int curMin;
    JSONObject curCfg;
    final Handler main = new Handler(Looper.getMainLooper());
    final Runnable cycleR = new Runnable() { public void run() { cycle(); } };
    long criticalEtaAt = 0L;
    int savedAlarmVolume = -1;
    boolean criticalRinging = false;
    boolean maxVolumeRinging = false;
    boolean testRinging = false;
    JSONObject policyCache;
    long policyCachedAt = 0L;
    CameraManager cameraManager;
    String torchCameraId;
    boolean torchOn = false;
    static final String TEST_SERVER = "https://granilert.onrender.com";
    final Runnable idleMuteR = new Runnable() { public void run() { stopAlarm(); cancelUrgentNotification(); } };
    final Runnable etaStopR = new Runnable() { public void run() {
        if (!ringing || criticalEtaAt <= 0L) return;
        if (System.currentTimeMillis() >= criticalEtaAt) { stopAlarm(); cancelUrgentNotification(); return; }
        main.postDelayed(this, Math.max(1L, criticalEtaAt - System.currentTimeMillis()));
    } };
    final Runnable torchR = new Runnable() { public void run() {
        if (!ringing || (!testRinging && (curCfg == null || !curCfg.optBoolean("flash", false)))) { stopTorch(); return; }
        setTorch(!torchOn);
        if (torchCameraId != null && ringing && (testRinging || (curCfg != null && curCfg.optBoolean("flash", false)))) main.postDelayed(this, testRinging ? 140L : 200L);
    } };
    final Runnable testPollR = new Runnable() { public void run() {
        new Thread(new Runnable() { public void run() {
            try {
                JSONObject c = new JSONObject(getSharedPreferences("g", 0).getString("cfg", "{}"));
                checkRemoteTests(c);
                checkRemoteHailAlerts(c);
            } catch (Exception e) { }
            main.postDelayed(testPollR, 10000L);
        } }).start();
    } };

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent in, int flags, int startId) {
        String a = in == null || in.getAction() == null ? "TICK" : in.getAction();
        SharedPreferences sp = getSharedPreferences("g", 0);
        if (in != null && in.getStringExtra("cfg") != null) {
            String nextCfg = in.getStringExtra("cfg"), oldCfg = sp.getString("cfg", "{}");
            try { if (!riskSignature(new JSONObject(oldCfg)).equals(riskSignature(new JSONObject(nextCfg)))) resetRisk(); } catch (Exception e) { resetRisk(); }
            sp.edit().putString("cfg", nextCfg).apply();
            if (ringing) try { curCfg = new JSONObject(nextCfg); } catch (Exception e) { }
        }
        if ("STOP".equals(a)) {
            stopAlarm(); cancelUrgentNotification(); main.removeCallbacks(testPollR); cancelTick(); stopForeground(true); stopSelf();
            return START_NOT_STICKY;
        }
        if ("MUTE".equals(a)) { stopAlarm(); cancelUrgentNotification(); return START_STICKY; }
        if ("TOUCH".equals(a)) { if (ringing) armIdleMute(); return START_STICKY; }
        if ("FLASH_OFF".equals(a)) { stopTorch(); return START_STICKY; }
        startFg();
        main.removeCallbacks(testPollR); main.postDelayed(testPollR, 3000L);
        new Thread(new Runnable() { public void run() { check(); } }).start();
        return START_STICKY;
    }

    void channels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel w = new NotificationChannel(CH_WATCH, "Vigilancia", NotificationManager.IMPORTANCE_LOW);
        NotificationChannel al = new NotificationChannel(CH_ALERT, "Alerta de granizo", NotificationManager.IMPORTANCE_HIGH);
        al.setSound(null, null);
        NotificationChannel mild = new NotificationChannel(CH_MILD, "Preaviso de granizo", NotificationManager.IMPORTANCE_DEFAULT);
        Uri sound = Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.alerta_granizo_v8);
        AudioAttributes notificationAttrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        mild.setSound(sound, notificationAttrs);
        mild.enableVibration(false);
        nm.createNotificationChannel(w);
        nm.createNotificationChannel(al);
        nm.createNotificationChannel(mild);
    }

    Notification.Builder builder(String ch) {
        return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, ch) : new Notification.Builder(this);
    }

    int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
    }

    PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 1, i, pendingFlags());
    }

    Intent alertIntent(int pct, long etaAt, boolean isTest, boolean critical) {
        return new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("alert", true).putExtra("pct", pct).putExtra("eta", etaAt).putExtra("test", isTest).putExtra("critical", critical);
    }

    // Abre la app directo en la pantalla de alerta (también con el celu bloqueado)
    PendingIntent openAlert(int pct, long etaAt, boolean isTest, boolean critical) {
        return PendingIntent.getActivity(this, 3, alertIntent(pct, etaAt, isTest, critical), pendingFlags());
    }

    void bringAlertToFront(int pct, long etaAt, boolean isTest) {
        try {
            startActivity(alertIntent(pct, etaAt, isTest, true).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
        } catch (Exception e) {
            try { openAlert(pct, etaAt, isTest, true).send(); } catch (Exception ignored) { }
        }
    }

    void startFg() {
        channels();
        Notification n = builder(CH_WATCH).setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("Granilert vigilando").setContentText("Buscando granizo en tu zona")
            .setContentIntent(openApp()).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
                return;
            } catch (NoSuchMethodError ignored) { }
        }
        startForeground(1, n);
    }

    void scheduleTick(int sec) {
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        long at = System.currentTimeMillis() + sec * 1000L;
        if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, tickIntent());
        else am.set(AlarmManager.RTC_WAKEUP, at, tickIntent());
    }

    PendingIntent tickIntent() {
        return PendingIntent.getService(this, 7, new Intent(this, HailService.class).setAction("TICK"),
            pendingFlags());
    }

    void cancelTick() { ((AlarmManager) getSystemService(Context.ALARM_SERVICE)).cancel(tickIntent()); }

    void check() {
        PowerManager.WakeLock wl = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "granilert:check");
        wl.acquire(60000);
        int poll = 120;
        try {
            JSONObject c = new JSONObject(getSharedPreferences("g", 0).getString("cfg", "{}"));
            poll = c.optInt("pollSec", 30);
            checkRemoteTests(c);
            double[] r = analyze(c);
            long now = System.currentTimeMillis();
            JSONObject policy = getAlertPolicy();
            long eventAt = (long) r[2];
            int etaSec = eventAt > 0L ? (int) Math.max(0L, Math.ceil((eventAt - now) / 1000.0)) : 0;
            String stage = stageFor((int) r[0], etaSec, policy);
            if (stage == null || eventAt <= now) {
                resetRisk();
            } else {
                boolean confirmed = "critical".equals(stage) || confirmRisk(c, eventAt, now);
                double lat = c.optDouble("lat", 0.0), lon = c.optDouble("lon", 0.0);
                if (confirmed && shouldPublishCandidate(stage, eventAt, now, lat, lon)) {
                    boolean firstLocalAlert = isNewLocalStage(stage, eventAt, lat, lon);
                    JSONObject ack = publishHailCandidate(c, (int) r[0], etaSec);
                    if (ack == null || ack.optBoolean("published", false)) {
                        JSONObject event = ack == null ? null : ack.optJSONObject("event");
                        long id = event == null ? eventAt / 900000L : event.optLong("id", eventAt / 900000L);
                        if (event != null) markHailHandled(id);
                        if (firstLocalAlert) {
                            markLocalStage(stage, eventAt, lat, lon);
                            if ("critical".equals(stage)) alert(c, (int) r[0], eventAt, false, true);
                            else mildNotification(c, (int) r[0], eventAt, id);
                        }
                    }
                }
            }
        } catch (Exception e) {
        } finally {
            scheduleTick(poll);
            if (wl.isHeld()) wl.release();
        }
    }

    String riskSignature(JSONObject c) {
        return c.optString("lat", "") + "|" + c.optString("lon", "") + "|" + c.optInt("threshold", 50) + "|" + c.optInt("minutes", 10) + "|" + c.optString("b", "") + "|" + c.optString("w", "");
    }
    synchronized boolean confirmRisk(JSONObject c, long eventAt, long now) {
        SharedPreferences sp = getSharedPreferences("g", 0);
        long slot = eventAt / 900000L, lastSlot = sp.getLong("riskSlot", -1L), lastAt = sp.getLong("riskAt", 0L);
        int count = sp.getInt("riskCount", 0); long elapsed = now - lastAt;
        long minGap = Math.max(30000L, c.optInt("pollSec", 60) * 750L);
        long maxGap = Math.max(180000L, c.optInt("pollSec", 60) * 3000L);
        if (eventAt <= now || lastSlot != slot || lastAt == 0L || elapsed > maxGap) {
            sp.edit().putLong("riskSlot", slot).putLong("riskAt", now).putInt("riskCount", 1).apply();
            return false;
        }
        if (elapsed < minGap) return false;
        count++;
        sp.edit().putLong("riskAt", now).putInt("riskCount", count).apply();
        return count >= 2;
    }
    void resetRisk() { getSharedPreferences("g", 0).edit().putLong("riskSlot", -1L).putLong("riskAt", 0L).putInt("riskCount", 0).apply(); }
    JSONObject getAlertPolicy() {
        long now = System.currentTimeMillis();
        if (policyCache != null && now - policyCachedAt < 600000L) return policyCache;
        try {
            String body = httpGet(TEST_SERVER + "/api/hail-policy");
            if (body != null) policyCache = new JSONObject(body);
        } catch (Exception e) { }
        if (policyCache == null) {
            policyCache = new JSONObject();
            try { policyCache.put("minScore", 50).put("mildMaxScore", 64).put("warningEtaSec", 600).put("criticalEtaSec", 300).put("radiusKm", 25); }
            catch (Exception e) { }
        }
        policyCachedAt = now;
        return policyCache;
    }
    String stageFor(int score, int etaSec, JSONObject policy) {
        if (score < policy.optInt("minScore", 50) || etaSec <= 0 || etaSec > policy.optInt("warningEtaSec", 600)) return null;
        if (etaSec <= policy.optInt("criticalEtaSec", 300)) return "critical";
        return score <= policy.optInt("mildMaxScore", 64) ? "mild" : null;
    }
    String localStageKey(String stage, long eventAt, double lat, double lon) {
        return stage + ":" + (eventAt / 900000L) + ":" + Math.round(lat * 100) + ":" + Math.round(lon * 100);
    }
    void markLocalStage(String stage, long eventAt, double lat, double lon) {
        String key = localStageKey(stage, eventAt, lat, lon);
        SharedPreferences sp = getSharedPreferences("g", 0);
        String pref = "lastLocal_" + stage;
        sp.edit().putString(pref, key).apply();
    }
    boolean isNewLocalStage(String stage, long eventAt, double lat, double lon) {
        String key = localStageKey(stage, eventAt, lat, lon);
        return !key.equals(getSharedPreferences("g", 0).getString("lastLocal_" + stage, ""));
    }
    boolean shouldPublishCandidate(String stage, long eventAt, long now, double lat, double lon) {
        String key = localStageKey(stage, eventAt, lat, lon);
        SharedPreferences sp = getSharedPreferences("g", 0);
        String oldKey = sp.getString("lastHailPostKey", "");
        long oldAt = sp.getLong("lastHailPostAt", 0L);
        if (key.equals(oldKey) && now - oldAt < 30000L) return false;
        sp.edit().putString("lastHailPostKey", key).putLong("lastHailPostAt", now).apply();
        return true;
    }
    JSONObject publishHailCandidate(JSONObject c, int score, int etaSec) {
        try {
            JSONObject body = new JSONObject().put("lat", c.getDouble("lat")).put("lon", c.getDouble("lon"))
                .put("score", score).put("etaSec", etaSec).put("deviceId", deviceId());
            String response = httpPost(TEST_SERVER + "/api/hail-alerts", body.toString());
            return response == null ? null : new JSONObject(response);
        } catch (Exception e) { return null; }
    }
    String deviceId() {
        SharedPreferences sp = getSharedPreferences("g", 0);
        String id = sp.getString("deviceId", null);
        if (id == null) { id = UUID.randomUUID().toString(); sp.edit().putString("deviceId", id).apply(); }
        return id;
    }
    synchronized boolean markHailHandled(long id) {
        String value = String.valueOf(id);
        SharedPreferences sp = getSharedPreferences("g", 0);
        JSONArray old;
        try { old = new JSONArray(sp.getString("hailHandled", "[]")); } catch (Exception e) { old = new JSONArray(); }
        JSONArray next = new JSONArray();
        // El servidor conserva hasta 200 eventos en vuelo; guardar 500 IDs cubre
        // varias rotaciones de esa cola sin volver a alertar en cada sondeo.
        int start = Math.max(0, old.length() - 499);
        for (int i = start; i < old.length(); i++) {
            String saved = old.optString(i, "");
            if (value.equals(saved)) return false;
            next.put(saved);
        }
        next.put(value);
        sp.edit().putString("hailHandled", next.toString()).apply();
        return true;
    }
    synchronized void checkRemoteHailAlerts(JSONObject c) {
        try {
            SharedPreferences sp = getSharedPreferences("g", 0);
            long cursor = sp.getLong("hailCursor", 0L);
            String url = TEST_SERVER + "/api/hail-alerts?lat=" + c.getDouble("lat") + "&lon=" + c.getDouble("lon")
                + "&device=" + deviceId() + "&since=" + cursor;
            String body = httpGet(url);
            if (body == null) return;
            JSONObject result = new JSONObject(body);
            long next = result.optLong("cursor", cursor);
            if (next < cursor) { sp.edit().putLong("hailCursor", 0L).apply(); return; }
            JSONArray events = result.optJSONArray("events");
            if (events != null) for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.getJSONObject(i);
                long id = event.optLong("id", 0L);
                if (id <= 0L || !markHailHandled(id)) continue;
                long at = event.optLong("at", 0L);
                if (at <= System.currentTimeMillis()) continue;
                if ("critical".equals(event.optString("stage"))) alert(c, event.optInt("score", 50), at, false, true);
                else if ("mild".equals(event.optString("stage"))) mildNotification(c, event.optInt("score", 50), at, event.optLong("id", 0L));
            }
            sp.edit().putLong("hailCursor", next).apply();
        } catch (Exception e) { }
    }
    synchronized void checkRemoteTests(JSONObject c) {
        try {
            SharedPreferences sp = getSharedPreferences("g", 0);
            long cursor = sp.getLong("testCursor", -1L);
            if (cursor < 0) {
                JSONObject init = new JSONObject(httpGet(TEST_SERVER + "/api/test-alert?since=latest"));
                sp.edit().putLong("testCursor", init.optLong("cursor", 0L)).apply();
                return;
            }
            JSONObject result = new JSONObject(httpGet(TEST_SERVER + "/api/test-alert?since=" + cursor));
            long serverCursor = result.optLong("cursor", cursor);
            if (serverCursor < cursor) { sp.edit().putLong("testCursor", serverCursor).apply(); return; }
            JSONArray events = result.optJSONArray("events");
            if (events == null || events.length() == 0) return;
            long latest = cursor;
            for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.getJSONObject(i);
                latest = Math.max(latest, event.optLong("id", latest));
                long at = event.optLong("at", System.currentTimeMillis());
                if (at < System.currentTimeMillis() - 30000L) continue;
                int min = (int) Math.max(0, Math.min(30, Math.round((at - System.currentTimeMillis()) / 60000.0)));
                if ("mild".equals(event.optString("level", "critical"))) mildNotification(c, event.optInt("score", 60), at, event.optLong("id", 0L));
                else alert(c, 100, at, true, false);
            }
            sp.edit().putLong("testCursor", latest).apply();
        } catch (Exception e) { }
    }
    void armIdleMute() {
        main.removeCallbacks(idleMuteR);
        main.postDelayed(idleMuteR, 30000L);
    }
    boolean quiet(JSONObject c) {
        if (!c.optBoolean("quiet", false)) return false;
        Calendar k = Calendar.getInstance();
        int m = k.get(Calendar.HOUR_OF_DAY) * 60 + k.get(Calendar.MINUTE);
        String[] f = c.optString("quietFrom", "23:00").split(":"), t = c.optString("quietTo", "07:00").split(":");
        int a = Integer.parseInt(f[0]) * 60 + Integer.parseInt(f[1]), b = Integer.parseInt(t[0]) * 60 + Integer.parseInt(t[1]);
        return a <= b ? (m >= a && m < b) : (m >= a || m < b);
    }

    // ---------- Modelo (espejo de public/detector.js) ----------
    static double K(double x, double a, double b) { return Math.max(a, Math.min(b, x)); }
    static double nz(double v, double d) { return Double.isNaN(v) ? d : v; }

    double[] feat(Map<String, Double> p) {
        double lapse = (g(p, "t850") - g(p, "t500")) / 4.0, sh = Math.abs(g(p, "v500") - g(p, "v850"));
        double code = nz(g(p, "code"), 0);
        return new double[] {
            K(nz(g(p, "cape"), 0) / 1500, 0, 4), K(-nz(g(p, "li"), 0) / 4, -1, 4),
            Double.isNaN(lapse) ? 0 : K((lapse - 6) / 1.5, -1, 3), Double.isNaN(sh) ? .8 : K(sh / 10, 0, 4),
            -K(Math.abs(nz(g(p, "fl"), 3300) - 3300) / 1500, 0, 3), K(nz(g(p, "cin"), 0) / 100, 0, 3),
            code >= 95 ? 1 : 0, (code == 96 || code == 99) ? 1 : 0,
            K(nz(g(p, "precip"), 0) / 3, 0, 3), K((nz(g(p, "gust"), 0) - 8) / 8, 0, 3) };
    }

    double contextScore(Map<String, Double> p) {
        double code = nz(g(p, "code"), 0), cape = nz(g(p, "cape"), 0), li = nz(g(p, "li"), 0);
        double storm = code >= 95 ? 1 : 0, hail = (code == 96 || code == 99) ? 1 : 0;
        double instability = K((cape - 900) / 1800, 0, 1) * .55 + K((-li - 2) / 6, 0, 1) * .45;
        double precip = K(nz(g(p, "precip"), 0) / 4, 0, 1), prob = K(nz(g(p, "prob"), 0) / 100, 0, 1);
        double gust = K((nz(g(p, "gust"), 0) - 10) / 14, 0, 1), humidity = K((nz(g(p, "humidity"), 50) - 60) / 35, 0, 1);
        return K(100 * (.25 * storm + .22 * hail + .20 * instability + .13 * precip + .10 * prob + .06 * gust + .04 * humidity), 0, 100);
    }

    static double g(Map<String, Double> p, String k) { Double v = p.get(k); return v == null ? Double.NaN : v; }

    String httpGet(String u) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setConnectTimeout(10000); c.setReadTimeout(15000);
        try {
            if (c.getResponseCode() != 200) return null;
            BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()));
            StringBuilder sb = new StringBuilder(); String l;
            while ((l = r.readLine()) != null) sb.append(l);
            r.close();
            return sb.toString();
        } finally { c.disconnect(); }
    }

    String httpPost(String u, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setRequestMethod("POST"); c.setConnectTimeout(10000); c.setReadTimeout(15000); c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        byte[] bytes = body.getBytes("UTF-8");
        try {
            java.io.OutputStream output = c.getOutputStream(); output.write(bytes); output.close();
            int status = c.getResponseCode();
            java.io.InputStream stream = status >= 200 && status < 400 ? c.getInputStream() : c.getErrorStream();
            if (stream == null) return null;
            BufferedReader r = new BufferedReader(new InputStreamReader(stream));
            StringBuilder sb = new StringBuilder(); String line;
            while ((line = r.readLine()) != null) sb.append(line);
            r.close();
            return sb.toString();
        } finally { c.disconnect(); }
    }

    static double arr(JSONObject o, String k, int i) {
        JSONArray a = o.optJSONArray(k);
        return a == null ? Double.NaN : a.optDouble(i, Double.NaN);
    }

    // devuelve {probabilidad %, ms hasta el evento}
    double[] analyze(JSONObject c) throws Exception {
        String base = "https://api.open-meteo.com/v1/forecast?latitude=" + c.getDouble("lat") + "&longitude=" + c.getDouble("lon")
            + "&timezone=GMT&forecast_days=2&past_minutely_15=2&wind_speed_unit=ms";
        String body = httpGet(base + "&minutely_15=weather_code,cape,lifted_index,precipitation,wind_gusts_10m"
            + "&hourly=freezing_level_height,convective_inhibition,temperature_850hPa,temperature_500hPa,wind_speed_850hPa,wind_speed_500hPa,precipitation_probability,relative_humidity_2m");
        if (body == null) body = httpGet(base + "&minutely_15=weather_code,cape,precipitation,wind_gusts_10m&hourly=freezing_level_height");
        if (body == null) throw new Exception("api");
        JSONObject d = new JSONObject(body), m = d.getJSONObject("minutely_15"), h = d.getJSONObject("hourly");
        JSONArray mt = m.getJSONArray("time"), ht = h.getJSONArray("time");
        Map<String, Integer> H = new HashMap<String, Integer>();
        for (int i = 0; i < ht.length(); i++) H.put(ht.getString(i).substring(0, 13), i);
        JSONArray wa = c.getJSONArray("w");
        double[] w = new double[wa.length()];
        for (int i = 0; i < w.length; i++) w[i] = wa.getDouble(i);
        double b = c.getDouble("b");
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        long now = System.currentTimeMillis(), win = c.optInt("minutes", 10) * 60000L;
        double best = 0; long eta = 0, bestAt = 0; int seen = 0, convectiveSeen = 0;
        for (int i = 0; i < mt.length() && seen < 4; i++) {
            String ts = mt.getString(i);
            long t = f.parse(ts).getTime();
            if (t + 900000L <= now) continue;
            seen++;
            if (t > now + win) continue;
            Integer j = H.get(ts.substring(0, 13));
            Map<String, Double> p = new HashMap<String, Double>();
            p.put("code", arr(m, "weather_code", i)); p.put("cape", arr(m, "cape", i)); p.put("li", arr(m, "lifted_index", i));
            p.put("precip", arr(m, "precipitation", i)); p.put("gust", arr(m, "wind_gusts_10m", i));
            if (j != null) {
                p.put("fl", arr(h, "freezing_level_height", j)); p.put("cin", arr(h, "convective_inhibition", j));
                p.put("t850", arr(h, "temperature_850hPa", j)); p.put("t500", arr(h, "temperature_500hPa", j));
                p.put("v850", arr(h, "wind_speed_850hPa", j)); p.put("v500", arr(h, "wind_speed_500hPa", j));
                p.put("prob", arr(h, "precipitation_probability", j)); p.put("humidity", arr(h, "relative_humidity_2m", j));
            }
            double[] x = feat(p);
            double z = b;
            for (int k = 0; k < x.length && k < w.length; k++) z += x[k] * w[k];
            double basePr = 100.0 / (1.0 + Math.exp(-z));
            double pr = Math.round(K(basePr * .62 + contextScore(p) * .38 + (convectiveSeen > 0 ? 8 : 0), 0, 100));
            if (nz(g(p, "code"), 0) >= 95) convectiveSeen++;
            if (pr > best) { best = pr; eta = Math.max(0, t - now); bestAt = t; }
        }
        return new double[] { best, eta, bestAt };
    }

    // ---------- Alerta ----------
    void alert(JSONObject c, int pct, int min) { alert(c, pct, System.currentTimeMillis() + min * 60000L, false, false); }
    void alert(JSONObject c, int pct, int min, boolean isTest) { alert(c, pct, System.currentTimeMillis() + min * 60000L, isTest, false); }
    void alert(JSONObject c, int pct, long etaAt, boolean isTest, boolean critical) {
        long now = System.currentTimeMillis();
        if (etaAt <= now) {
            if (!isTest || etaAt < now - 30000L) return;
            etaAt = now + 5000L;
        }
        channels();
        int min = (int) Math.max(0L, Math.ceil((etaAt - System.currentTimeMillis()) / 60000.0));
        Notification n = builder(CH_ALERT).setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle((isTest ? "PRUEBA · " : "") + "¡GRANIZO en ~" + min + " min!").setContentText("Riesgo " + pct + "%. Refugiate bajo techo.")
            .setPriority(Notification.PRIORITY_MAX).setCategory(Notification.CATEGORY_ALARM)
            .setVisibility(Notification.VISIBILITY_PUBLIC).setWhen(System.currentTimeMillis()).setShowWhen(false)
            .setContentIntent(openAlert(pct, etaAt, isTest, critical || isTest)).setFullScreenIntent(openAlert(pct, etaAt, isTest, critical || isTest), true).setAutoCancel(true).setOngoing(true).build();
        ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(2, n);
        if (critical || isTest) bringAlertToFront(pct, etaAt, isTest);
        final JSONObject cc = c; final long at = etaAt; final boolean urgent = critical; final boolean loud = critical || isTest; final boolean test = isTest;
        main.post(new Runnable() { public void run() { playAlarm(cc, at, urgent, loud, test); } });
    }

    void mildNotification(JSONObject c, int pct, long etaAt, long eventId) {
        if (etaAt <= System.currentTimeMillis()) return;
        channels();
        int min = (int) Math.max(1L, Math.ceil((etaAt - System.currentTimeMillis()) / 60000.0));
        Uri sound = Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.alerta_granizo_v8);
        AudioAttributes attrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        Notification.Builder b = builder(CH_MILD).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Preaviso de granizo leve")
            .setContentText("Riesgo " + pct + "% · estimado en " + min + " min. Tocá para ver la alerta completa.")
            .setCategory(Notification.CATEGORY_EVENT).setPriority(Notification.PRIORITY_DEFAULT)
            .setContentIntent(openAlert(pct, etaAt, false, false)).setAutoCancel(true).setOnlyAlertOnce(true);
        if (Build.VERSION.SDK_INT < 26) b.setSound(sound, attrs);
        if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(Math.max(1000L, etaAt - System.currentTimeMillis()));
        int id = 1000 + (int) (Math.abs(eventId) % 2_000_000_000L);
        ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(id, b.build());
        if (Build.VERSION.SDK_INT < 26) main.postDelayed(new Runnable() { public void run() {
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).cancel(id);
        } }, Math.max(1000L, etaAt - System.currentTimeMillis()));
    }

    void playAlarm(JSONObject c, long etaAt, boolean critical, boolean maxVolume, boolean isTest) {
        stopAlarm();
        ringing = true; curCfg = c; criticalRinging = critical; maxVolumeRinging = maxVolume; testRinging = isTest; criticalEtaAt = critical ? etaAt : 0L;
        if (critical || maxVolume) raiseAlarmVolume();
        curMin = (int) Math.max(0L, Math.ceil((etaAt - System.currentTimeMillis()) / 60000.0));
        if (critical) { main.removeCallbacks(etaStopR); main.post(etaStopR); }
        if (isTest || c.optBoolean("flash", false)) startTorchStrobe();
        if (c.optBoolean("voice", true)) {
            tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
                public void onInit(int st) {
                    if (st == TextToSpeech.SUCCESS && tts != null) tts.setLanguage(new Locale("es", "AR"));
                }
            });
        }
        cycle();
        if (isTest || c.optBoolean("vibrate", true)) {
            Vibrator vb = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            long[] pat = isTest ? new long[] { 0, 700, 120 } : new long[] { 0, 350, 120, 350, 120, 350 };
            if (Build.VERSION.SDK_INT >= 26) {
                int[] amp = isTest ? new int[] { 0, 255, 0 } : new int[] { 0, 255, 0, 255, 0, 255 };
                vb.vibrate(VibrationEffect.createWaveform(pat, amp, 0), alarmAttrs());
            } else vb.vibrate(pat, 0);
        }
        armIdleMute();
    }

    void raiseAlarmVolume() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (savedAlarmVolume < 0) savedAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM);
            am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), AudioManager.FLAG_REMOVE_SOUND_AND_VIBRATE);
        } catch (Exception e) { }
    }

    void restoreAlarmVolume() {
        if (savedAlarmVolume < 0) return;
        try { ((AudioManager) getSystemService(Context.AUDIO_SERVICE)).setStreamVolume(AudioManager.STREAM_ALARM, savedAlarmVolume, AudioManager.FLAG_REMOVE_SOUND_AND_VIBRATE); }
        catch (Exception e) { }
        savedAlarmVolume = -1;
    }

    void startTorchStrobe() {
        if (Build.VERSION.SDK_INT < 23) return;
        try {
            if (cameraManager == null) cameraManager = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
            String fallback = null;
            torchCameraId = null;
            for (String id : cameraManager.getCameraIdList()) {
                CameraCharacteristics ch = cameraManager.getCameraCharacteristics(id);
                Boolean available = ch.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (Boolean.TRUE.equals(available)) {
                    fallback = id;
                    Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
                    if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) { torchCameraId = id; break; }
                }
            }
            if (torchCameraId == null) torchCameraId = fallback;
            if (torchCameraId != null) { main.removeCallbacks(torchR); torchOn = false; main.post(torchR); }
        } catch (Exception e) { stopTorch(); }
    }

    void setTorch(boolean on) {
        try {
            if (cameraManager != null && torchCameraId != null) {
                cameraManager.setTorchMode(torchCameraId, on);
                torchOn = on;
            }
        } catch (Exception e) {
            main.removeCallbacks(torchR);
            torchOn = false;
            torchCameraId = null;
        }
    }

    void stopTorch() {
        main.removeCallbacks(torchR);
        boolean wasOn = torchOn;
        torchOn = false;
        if (wasOn && cameraManager != null && torchCameraId != null) {
            try { cameraManager.setTorchMode(torchCameraId, false); } catch (Exception e) { }
        }
    }

    AudioAttributes alarmAttrs() {
        return new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    }

    // tono -> voz -> tono -> voz ... hasta silenciar
    void cycle() {
        if (!ringing) return;
        if (criticalRinging && criticalEtaAt > 0L && System.currentTimeMillis() >= criticalEtaAt) { stopAlarm(); cancelUrgentNotification(); return; }
        try {
            String soundName = (criticalRinging || maxVolumeRinging) ? "alerta_inminente" : curCfg.optString("sound", "alerta");
            int res = getResources().getIdentifier(soundName, "raw", getPackageName());
            if (res == 0) { speak(); return; }
            if (mp != null) mp.release();
            mp = MediaPlayer.create(this, res, alarmAttrs(), AudioManager.AUDIO_SESSION_ID_GENERATE);
            float v = (criticalRinging || maxVolumeRinging) ? 1f : Math.max(0.05f, Math.min(1f, curCfg.optInt("volume", 80) / 100f));
            mp.setVolume(v, v);
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                public void onCompletion(MediaPlayer m) { speak(); }
            });
            mp.start();
        } catch (Exception e) { main.postDelayed(cycleR, 1000); }
    }

    void speak() {
        if (!ringing) return;
        if (criticalRinging && criticalEtaAt > 0L && System.currentTimeMillis() >= criticalEtaAt) { stopAlarm(); cancelUrgentNotification(); return; }
        if (tts == null || !curCfg.optBoolean("voice", true)) { main.postDelayed(cycleR, 600); return; }
        try {
            long seconds = criticalRinging ? Math.max(0L, (long) Math.ceil((criticalEtaAt - System.currentTimeMillis()) / 1000.0)) : 0L;
            String text = criticalRinging
                ? (seconds <= 1 ? "Granizo inminente. Busque refugio ahora." : "Granizo en " + seconds + " segundos. Refugiese bajo techo ahora.")
                : (curMin <= 1 ? "Granizo inminente. Busque refugio ahora." : "Alerta de granizo. Granizo en " + curMin + " minutos. Busque refugio.");
            tts.setAudioAttributes(alarmAttrs());
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                public void onStart(String id) { }
                public void onDone(String id) { main.postDelayed(cycleR, 400); }
                public void onError(String id) { main.postDelayed(cycleR, 400); }
            });
            Bundle b = new Bundle();
            b.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, maxVolumeRinging ? 1f : Math.max(0.05f, Math.min(1f, curCfg.optInt("volume", 80) / 100f)));
            b.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM);
            if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, b, "g") != TextToSpeech.SUCCESS) main.postDelayed(cycleR, 600);
        } catch (Exception e) { main.postDelayed(cycleR, 1000); }
    }

    void stopAlarm() {
        ringing = false;
        criticalRinging = false; criticalEtaAt = 0L;
        maxVolumeRinging = false;
        testRinging = false;
        main.removeCallbacks(idleMuteR);
        main.removeCallbacks(etaStopR);
        main.removeCallbacks(cycleR);
        stopTorch();
        try { if (mp != null) { mp.stop(); mp.release(); } } catch (Exception e) { }
        mp = null;
        try { if (tts != null) { tts.stop(); tts.shutdown(); } } catch (Exception e) { }
        tts = null;
        try { ((Vibrator) getSystemService(Context.VIBRATOR_SERVICE)).cancel(); } catch (Exception e) { }
        restoreAlarmVolume();
    }

    void cancelUrgentNotification() { ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).cancel(2); }
}
