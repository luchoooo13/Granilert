package com.granilert.app;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "Granilert", permissions = { @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }) })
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
        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).setAlertBrightness(false);
        call.resolve();
    }
    @PluginMethod
    public void dismissAlert(PluginCall call) {
        try {
            MainActivity.clearPendingAlert();
            getContext().startService(svc("MUTE"));
            if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).dismissAlertScreen();
        } catch (Exception e) { }
        call.resolve();
    }
    @PluginMethod
    public void fullScreenIntentStatus(PluginCall call) {
        JSObject r = new JSObject();
        boolean allowed = true;
        if (Build.VERSION.SDK_INT >= 29) {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            allowed = nm != null && nm.canUseFullScreenIntent();
        }
        r.put("allowed", allowed);
        call.resolve(r);
    }
    @PluginMethod
    public void openFullScreenIntentSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                Intent i = new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT")
                    .setData(Uri.parse("package:" + getContext().getPackageName()));
                getContext().startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            }
        } catch (Exception e) { }
        call.resolve();
    }
    @PluginMethod
    public void requestFlashPermission(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) { call.resolve(); return; }
        requestPermissionForAlias("camera", call, "flashPermissionCallback");
    }
    @PermissionCallback
    private void flashPermissionCallback(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) call.resolve();
        else call.reject("Se necesita permiso de cámara para usar el flash LED");
    }
    @PluginMethod
    public void checkFlash(PluginCall call) {
        JSObject result = new JSObject();
        boolean available = false;
        try {
            CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
            for (String id : manager.getCameraIdList()) {
                Boolean hasFlash = manager.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (Boolean.TRUE.equals(hasFlash)) { available = true; break; }
            }
            result.put("available", available); call.resolve(result);
        } catch (Exception e) { call.reject("No se pudo consultar el flash de cámara", e); }
    }
    @PluginMethod
    public void flashOff(PluginCall call) {
        getContext().startService(svc("FLASH_OFF"));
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
            r.put("critical", MainActivity.alertCritical);
            MainActivity.alertEta = 0;
            MainActivity.alertTest = false;
            MainActivity.alertCritical = false;
            }
        call.resolve(r);
    }

    @PluginMethod
    public void setAlertBrightness(PluginCall call) {
        try {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).setAlertBrightness(call.getBoolean("enabled", false));
            }
        } catch (Exception e) { }
        call.resolve();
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
