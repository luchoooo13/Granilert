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
import org.json.JSONArray;
import org.json.JSONObject;

public class HailService extends Service {
    static final String CH_ALERT = "granilert_alert", CH_WATCH = "granilert_watch";
    MediaPlayer mp;
    TextToSpeech tts;
    boolean ringing;
    int curMin;
    JSONObject curCfg;
    final Handler main = new Handler(Looper.getMainLooper());
    final Runnable cycleR = new Runnable() { public void run() { cycle(); } };
    long cooldownUntil = 0;
    CameraManager cameraManager;
    String torchCameraId;
    boolean torchOn = false;
    static final String TEST_SERVER = "https://granilert.onrender.com";
    final Runnable idleMuteR = new Runnable() { public void run() { stopAlarm(); } };
    final Runnable torchR = new Runnable() { public void run() {
        if (!ringing || curCfg == null || !curCfg.optBoolean("flash", false)) { stopTorch(); return; }
        setTorch(!torchOn);
        if (torchCameraId != null && ringing && curCfg != null && curCfg.optBoolean("flash", false)) main.postDelayed(this, 500L);
    } };
    final Runnable testPollR = new Runnable() { public void run() {
        new Thread(new Runnable() { public void run() {
            try { checkRemoteTests(new JSONObject(getSharedPreferences("g", 0).getString("cfg", "{}"))); } catch (Exception e) { }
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
        }
        if ("STOP".equals(a)) {
            stopAlarm(); main.removeCallbacks(testPollR); cancelTick(); stopForeground(true); stopSelf();
            return START_NOT_STICKY;
        }
        if ("MUTE".equals(a)) { stopAlarm(); return START_STICKY; }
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
        nm.createNotificationChannel(w);
        nm.createNotificationChannel(al);
    }

    Notification.Builder builder(String ch) {
        return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, ch) : new Notification.Builder(this);
    }

    PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    // Abre la app directo en la pantalla de alerta (también con el celu bloqueado)
    PendingIntent openAlert(int pct, int min, boolean isTest) {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("alert", true).putExtra("pct", pct).putExtra("eta", System.currentTimeMillis() + min * 60000L).putExtra("test", isTest);
        return PendingIntent.getActivity(this, 3, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    void startFg() {
        channels();
        Notification n = builder(CH_WATCH).setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("Granilert vigilando").setContentText("Buscando granizo en tu zona")
            .setContentIntent(openApp()).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, n);
    }

    void scheduleTick(int sec) {
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + sec * 1000L, tickIntent());
    }

    PendingIntent tickIntent() {
        return PendingIntent.getService(this, 7, new Intent(this, HailService.class).setAction("TICK"),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    void cancelTick() { ((AlarmManager) getSystemService(Context.ALARM_SERVICE)).cancel(tickIntent()); }

    void check() {
        PowerManager.WakeLock wl = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "granilert:check");
        wl.acquire(60000);
        int poll = 120;
        try {
            JSONObject c = new JSONObject(getSharedPreferences("g", 0).getString("cfg", "{}"));
            poll = c.optInt("pollSec", 120);
            cooldownUntil = Math.max(cooldownUntil, getSharedPreferences("g", 0).getLong("cooldownUntil", 0L));
            checkRemoteTests(c);
            double[] r = analyze(c);
            long now = System.currentTimeMillis();
            if (r[0] >= c.optInt("threshold", 50) && now > cooldownUntil && !quiet(c)
                && confirmRisk(c, (long) r[2], now)) {
                cooldownUntil = now + c.optInt("cooldown", 30) * 60000L;
                getSharedPreferences("g", 0).edit().putLong("cooldownUntil", cooldownUntil).apply();
                alert(c, (int) r[0], (int) Math.max(1, Math.round(r[1] / 60000.0)));
            } else if (r[0] < c.optInt("threshold", 50)) resetRisk();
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
                alert(c, 100, min, true);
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

    static double g(Map<String, Double> p, String k) { Double v = p.get(k); return v == null ? Double.NaN : v; }

    String httpGet(String u) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setConnectTimeout(10000); c.setReadTimeout(15000);
        if (c.getResponseCode() != 200) return null;
        BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()));
        StringBuilder sb = new StringBuilder(); String l;
        while ((l = r.readLine()) != null) sb.append(l);
        r.close();
        return sb.toString();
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
            + "&hourly=freezing_level_height,convective_inhibition,temperature_850hPa,temperature_500hPa,wind_speed_850hPa,wind_speed_500hPa");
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
        double best = 0; long eta = 0, bestAt = 0; int seen = 0;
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
            }
            double[] x = feat(p);
            double z = b;
            for (int k = 0; k < x.length && k < w.length; k++) z += x[k] * w[k];
            double pr = Math.round(100.0 / (1.0 + Math.exp(-z)));
            if (pr > best) { best = pr; eta = Math.max(0, t - now); bestAt = t; }
        }
        return new double[] { best, eta, bestAt };
    }

    // ---------- Alerta ----------
    void alert(JSONObject c, int pct, int min) { alert(c, pct, min, false); }
    void alert(JSONObject c, int pct, int min, boolean isTest) {
        channels();
        Notification n = builder(CH_ALERT).setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle((isTest ? "PRUEBA · " : "") + "¡GRANIZO en ~" + min + " min!").setContentText("Riesgo " + pct + "%. Refugiate bajo techo.")
            .setPriority(Notification.PRIORITY_MAX).setCategory(Notification.CATEGORY_ALARM)
            .setContentIntent(openAlert(pct, min, isTest)).setFullScreenIntent(openAlert(pct, min, isTest), true).setAutoCancel(true).build();
        ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(2, n);
        final JSONObject cc = c; final int mm = min;
        main.post(new Runnable() { public void run() { playAlarm(cc, mm); } });
    }

    void playAlarm(JSONObject c, int min) {
        stopAlarm();
        ringing = true; curCfg = c; curMin = min;
        if (c.optBoolean("flash", false)) startTorchStrobe();
        if (c.optBoolean("voice", true)) {
            tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
                public void onInit(int st) {
                    if (st == TextToSpeech.SUCCESS && tts != null) tts.setLanguage(new Locale("es", "AR"));
                }
            });
        }
        cycle();
        if (c.optBoolean("vibrate", true)) {
            Vibrator vb = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            long[] pat = { 0, 600, 200, 600, 200, 600 };
            if (Build.VERSION.SDK_INT >= 26) vb.vibrate(VibrationEffect.createWaveform(pat, 0)); else vb.vibrate(pat, 0);
        }
        armIdleMute();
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
        try {
            int res = getResources().getIdentifier(curCfg.optString("sound", "alerta"), "raw", getPackageName());
            if (res == 0) { speak(); return; }
            if (mp != null) mp.release();
            mp = MediaPlayer.create(this, res, alarmAttrs(), AudioManager.AUDIO_SESSION_ID_GENERATE);
            float v = curCfg.optInt("volume", 80) / 100f;
            mp.setVolume(v, v);
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                public void onCompletion(MediaPlayer m) { speak(); }
            });
            mp.start();
        } catch (Exception e) { main.postDelayed(cycleR, 1000); }
    }

    void speak() {
        if (!ringing) return;
        if (tts == null || !curCfg.optBoolean("voice", true)) { main.postDelayed(cycleR, 600); return; }
        try {
            String text = curMin <= 1 ? "Granizo inminente. Busque refugio ahora."
                : "Alerta de granizo. Granizo en " + curMin + " minutos. Busque refugio.";
            tts.setAudioAttributes(alarmAttrs());
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                public void onStart(String id) { }
                public void onDone(String id) { main.postDelayed(cycleR, 400); }
                public void onError(String id) { main.postDelayed(cycleR, 400); }
            });
            Bundle b = new Bundle();
            b.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, curCfg.optInt("volume", 80) / 100f);
            b.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM);
            if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, b, "g") != TextToSpeech.SUCCESS) main.postDelayed(cycleR, 600);
        } catch (Exception e) { main.postDelayed(cycleR, 1000); }
    }

    void stopAlarm() {
        ringing = false;
        main.removeCallbacks(idleMuteR);
        main.removeCallbacks(cycleR);
        stopTorch();
        try { if (mp != null) { mp.stop(); mp.release(); } } catch (Exception e) { }
        mp = null;
        try { if (tts != null) { tts.stop(); tts.shutdown(); } } catch (Exception e) { }
        tts = null;
        try { ((Vibrator) getSystemService(Context.VIBRATOR_SERVICE)).cancel(); } catch (Exception e) { }
    }
}
