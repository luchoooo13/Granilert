package com.granilert.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // Datos de la alerta que abrió la app (los lee GranilertPlugin.pendingAlert)
    public static long alertEta = 0;
    public static int alertPct = 0;
    public static boolean alertTest = false;
    public static boolean alertCritical = false;
    private final Handler screenHandler = new Handler(Looper.getMainLooper());
    private final Runnable releaseScreen = new Runnable() { public void run() { keepScreen(false); setAlertBrightness(false); } };
    private float previousBrightness = -1f;
    private boolean brightnessRaised = false;

    public static void clearPendingAlert() {
        alertEta = 0;
        alertPct = 0;
        alertTest = false;
        alertCritical = false;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GranilertPlugin.class);
        super.onCreate(savedInstanceState);
        allowAutoplay();
        take(getIntent());
    }

    // Sin esto el WebView exige un toque antes de reproducir audio (AudioContext queda "suspended")
    private void allowAutoplay() {
        try {
            WebView wv = getBridge().getWebView();
            wv.getSettings().setMediaPlaybackRequiresUserGesture(false);
        } catch (Exception e) { }
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        take(intent);
        notifyWeb();
    }

    @Override
    public void onResume() {
        super.onResume();
        allowAutoplay();
        notifyWeb();
    }

    @Override
    public void onStop() {
        super.onStop();
        overLock(false);
    }

    // Si viene de una alerta: encender pantalla y mostrarse sobre el bloqueo
    private void take(Intent i) {
        if (i != null && i.getBooleanExtra("alert", false)) {
            alertEta = i.getLongExtra("eta", 0);
            if (alertEta <= 0) alertEta = System.currentTimeMillis() + 5000L;
            alertPct = i.getIntExtra("pct", 0);
            alertTest = i.getBooleanExtra("test", false);
            alertCritical = i.getBooleanExtra("critical", alertTest);
            i.removeExtra("alert");
            overLock(true);
            setAlertBrightness(alertCritical);
            keepScreenUntil(alertEta);
        }
    }

    private void keepScreenUntil(long etaAt) {
        screenHandler.removeCallbacks(releaseScreen);
        keepScreen(true);
        long delay = etaAt - System.currentTimeMillis();
        if (delay > 0) screenHandler.postDelayed(releaseScreen, delay);
        else { keepScreen(false); setAlertBrightness(false); }
    }

    private void keepScreen(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    public void dismissAlertScreen() {
        if (isFinishing() || (Build.VERSION.SDK_INT >= 17 && isDestroyed())) return;
        screenHandler.removeCallbacks(releaseScreen);
        keepScreen(false);
        setAlertBrightness(false);
    }

    public void setAlertBrightness(boolean on) {
        if (on) {
            if (brightnessRaised) return;
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            previousBrightness = lp.screenBrightness;
            lp.screenBrightness = 1.0f;
            getWindow().setAttributes(lp);
            brightnessRaised = true;
        } else if (brightnessRaised) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = previousBrightness;
            getWindow().setAttributes(lp);
            previousBrightness = -1f;
            brightnessRaised = false;
        }
    }

    private void overLock(boolean on) {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on);
            setTurnScreenOn(on);
        } else {
            int f = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            if (on) getWindow().addFlags(f); else getWindow().clearFlags(f);
        }
    }

    private void notifyWeb() {
        try {
            final WebView wv = getBridge().getWebView();
            Runnable dispatch = new Runnable() {
                public void run() {
                    try { wv.evaluateJavascript("window.dispatchEvent(new Event('granilert-alert'))", null); } catch (Exception e) { }
                }
            };
            // El WebView puede estar retomando o terminando de registrar sus listeners.
            // Repetir el aviso no duplica la alerta: pendingAlert consume los datos una sola vez.
            wv.post(dispatch);
            wv.postDelayed(dispatch, 300);
            wv.postDelayed(dispatch, 900);
        } catch (Exception e) { }
    }
}
