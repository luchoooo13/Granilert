package com.granilert.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Granilert")
public class GranilertPlugin extends Plugin {
    private Intent svc(String action) {
        return new Intent(getContext(), HailService.class).setAction(action);
    }

    @PluginMethod
    public void start(PluginCall call) {
        Intent i = svc("START").putExtra("cfg", call.getString("cfg"));
        if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i);
        else getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().startService(svc("STOP"));
        call.resolve();
    }

    @PluginMethod
    public void mute(PluginCall call) {
        getContext().startService(svc("MUTE"));
        call.resolve();
    }
    @PluginMethod
    public void touchAlert(PluginCall call) {
        getContext().startService(svc("TOUCH"));
        call.resolve();
    }

    // La web pregunta si la app se abrió desde una alerta; devuelve los datos una sola vez
    @PluginMethod
    public void pendingAlert(PluginCall call) {
        JSObject r = new JSObject();
        if (MainActivity.alertEta > 0) {
            r.put("eta", MainActivity.alertEta);
            r.put("pct", MainActivity.alertPct);
            r.put("test", MainActivity.alertTest);
            MainActivity.alertEta = 0;
            MainActivity.alertTest = false;
        }
        call.resolve(r);
    }

    @PluginMethod
    public void ignoreBattery(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) { }
        call.resolve();
    }
}
