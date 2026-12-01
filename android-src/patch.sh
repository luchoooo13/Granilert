#!/bin/bash
# Se ejecuta desde la raíz del repo después de `npx cap add android`
set -e
D=android/app/src/main
M=$D/AndroidManifest.xml
mkdir -p $D/java/com/granilert/app $D/res/raw
cp android-src/*.java $D/java/com/granilert/app/
cp public/sounds/*.wav $D/res/raw/
cp android-src/sounds/*.wav $D/res/raw/
cp android-src/sounds/*.mp3 $D/res/raw/
PERMS=""
for p in RECEIVE_BOOT_COMPLETED VIBRATE POST_NOTIFICATIONS WAKE_LOCK FOREGROUND_SERVICE FOREGROUND_SERVICE_SPECIAL_USE USE_FULL_SCREEN_INTENT REQUEST_IGNORE_BATTERY_OPTIMIZATIONS ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION CAMERA MODIFY_AUDIO_SETTINGS; do
  PERMS="$PERMS<uses-permission android:name=\"android.permission.$p\"/>"
done
PERMS="$PERMS<queries><intent><action android:name=\"android.intent.action.TTS_SERVICE\"/></intent></queries>"
sed -i "s#<application#$PERMS<application#" $M
sed -i 's#<activity #<activity android:showWhenLocked="true" android:turnScreenOn="true" #' $M
SVC='<receiver android:name=".BootReceiver" android:exported="true"><intent-filter><action android:name="android.intent.action.BOOT_COMPLETED"/></intent-filter></receiver><service android:name=".HailService" android:exported="false" android:foregroundServiceType="specialUse"><property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="hail_weather_monitoring"/></service>'
sed -i "s#</application>#$SVC</application>#" $M
