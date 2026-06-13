const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function writeFile(filePath, contents) {
  ensureDir(filePath);
  fs.writeFileSync(filePath, contents);
}

function getShareIntentModuleJava(packageName) {
  return `package ${packageName};

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.bridge.ActivityEventListener;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

public class DromeShareIntentModule extends ReactContextBaseJavaModule implements ActivityEventListener {
  private static final String EVENT_NAME = "DromeShareIntentReceived";
  private Intent pendingShareIntent = null;
  private String lastConsumedSignature = null;

  public DromeShareIntentModule(ReactApplicationContext reactContext) {
    super(reactContext);
    reactContext.addActivityEventListener(this);
  }

  @NonNull
  @Override
  public String getName() {
    return "DromeShareIntent";
  }

  @ReactMethod
  public void consumeShareIntent(Promise promise) {
    Intent intent = pendingShareIntent;
    if (intent == null) {
      Activity activity = getCurrentActivity();
      intent = activity != null ? activity.getIntent() : null;
    }

    WritableMap payload = extractSharePayload(intent);
    String signature = shareSignature(intent);
    if (payload != null && signature != null && signature.equals(lastConsumedSignature)) {
      promise.resolve(null);
      return;
    }

    if (payload != null) {
      lastConsumedSignature = signature;
    }
    pendingShareIntent = null;
    promise.resolve(payload);
  }

  @ReactMethod
  public void addListener(String eventName) {
    // Required by React Native NativeEventEmitter.
  }

  @ReactMethod
  public void removeListeners(double count) {
    // Required by React Native NativeEventEmitter.
  }

  @Override
  public void onNewIntent(Intent intent) {
    WritableMap payload = extractSharePayload(intent);
    if (payload == null) {
      return;
    }

    pendingShareIntent = intent;
    getReactApplicationContext()
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
      .emit(EVENT_NAME, payload);
  }

  @Override
  public void onActivityResult(Activity activity, int requestCode, int resultCode, @Nullable Intent data) {
    // Not used.
  }

  private WritableMap extractSharePayload(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
      return null;
    }

    String type = intent.getType();
    if (type == null || !type.startsWith("text/")) {
      return null;
    }

    CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    CharSequence subjectExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
    CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
    String dataString = intent.getDataString();

    WritableMap payload = Arguments.createMap();
    payload.putString("source", "android_share");
    payload.putString("text", textExtra != null ? textExtra.toString() : null);
    payload.putString("subject", subjectExtra != null ? subjectExtra.toString() : null);
    payload.putString("title", titleExtra != null ? titleExtra.toString() : null);
    payload.putString("url", dataString);
    return payload;
  }

  private String shareSignature(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
      return null;
    }

    CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    CharSequence subjectExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
    CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
    String dataString = intent.getDataString();

    return String.valueOf(textExtra)
      + "|"
      + String.valueOf(subjectExtra)
      + "|"
      + String.valueOf(titleExtra)
      + "|"
      + String.valueOf(dataString);
  }
}
`;
}

function getShareIntentPackageJava(packageName) {
  return `package ${packageName};

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class DromeShareIntentPackage implements ReactPackage {
  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext reactContext) {
    List<NativeModule> modules = new ArrayList<>();
    modules.add(new DromeShareIntentModule(reactContext));
    return modules;
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext reactContext) {
    return Collections.emptyList();
  }
}
`;
}

function ensureTextShareIntentFilter(manifest) {
  const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  mainActivity['intent-filter'] = mainActivity['intent-filter'] ?? [];
  const exists = mainActivity['intent-filter'].some((filter) => {
    const actions = filter.action ?? [];
    const data = filter.data ?? [];
    return actions.some((action) => action.$?.['android:name'] === 'android.intent.action.SEND') &&
      data.some((entry) => entry.$?.['android:mimeType'] === 'text/plain');
  });

  if (!exists) {
    mainActivity['intent-filter'].push({
      action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
      data: [{ $: { 'android:mimeType': 'text/plain' } }],
    });
  }

  return manifest;
}

function addShareIntentPackage(contents, language) {
  if (contents.includes('DromeShareIntentPackage')) {
    return contents;
  }

  if (language === 'kt') {
    if (contents.includes('PackageList(this).packages.apply {')) {
      return contents.replace(
        /(PackageList\(this\)\.packages\.apply\s*\{\n)/,
        '$1              add(DromeShareIntentPackage())\n',
      );
    }

    return contents.replace(
      /(\s*)return packages/g,
      '$1packages.add(DromeShareIntentPackage())\n$1return packages',
    );
  }

  return contents.replace(
    /(\s*)return packages;/g,
    '$1packages.add(new DromeShareIntentPackage());\n$1return packages;',
  );
}

const withAndroidShareCapture = (config) => {
  config = withAndroidManifest(config, (manifestConfig) => {
    manifestConfig.modResults = ensureTextShareIntentFilter(manifestConfig.modResults);
    return manifestConfig;
  });

  config = withMainApplication(config, (mainApplicationConfig) => {
    mainApplicationConfig.modResults.contents = addShareIntentPackage(
      mainApplicationConfig.modResults.contents,
      mainApplicationConfig.modResults.language,
    );
    return mainApplicationConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName = modConfig.android?.package;
      if (!packageName) {
        throw new Error('Android package is required for DROME share capture.');
      }

      const projectRoot = modConfig.modRequest.platformProjectRoot;
      const packagePath = packageName.split('.').join(path.sep);
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeShareIntentModule.java'),
        getShareIntentModuleJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeShareIntentPackage.java'),
        getShareIntentPackageJava(packageName),
      );

      return modConfig;
    },
  ]);

  return config;
};

module.exports = createRunOncePlugin(
  withAndroidShareCapture,
  'with-android-share-capture',
  '1.0.0',
);
