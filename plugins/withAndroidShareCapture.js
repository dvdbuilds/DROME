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
import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;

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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

import org.json.JSONObject;

public class DromeShareIntentModule extends ReactContextBaseJavaModule implements ActivityEventListener {
  private static final String EVENT_NAME = "DromeShareIntentReceived";
  private static final int MAX_FILE_TEXT_BYTES = 128 * 1024;
  private static final String PREFS_NAME = "drome_share_capture";
  private static final String PREF_PENDING_SHARE = "pending_share_payload_v1";
  private static final String PREF_PENDING_SIGNATURE = "pending_share_signature_v1";
  private Intent pendingShareIntent = null;
  private String lastConsumedSignature = null;

  public DromeShareIntentModule(ReactApplicationContext reactContext) {
    super(reactContext);
    reactContext.addActivityEventListener(this);
    Activity activity = getCurrentActivity();
    if (activity != null) {
      persistShareIntent(activity.getIntent());
    }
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
    if (payload != null) {
      persistShareIntent(intent);
    }
    if (payload != null && signature != null && signature.equals(lastConsumedSignature)) {
      CachedSharePayload cached = readCachedSharePayload();
      if (cached == null || signature.equals(cached.signature)) {
        promise.resolve(null);
        return;
      }
    }

    if (payload != null) {
      lastConsumedSignature = signature;
      clearCachedSharePayload(signature);
      pendingShareIntent = null;
      promise.resolve(payload);
      return;
    }

    CachedSharePayload cached = readCachedSharePayload();
    if (cached != null) {
      if (cached.signature != null && cached.signature.equals(lastConsumedSignature)) {
        promise.resolve(null);
        return;
      }
      lastConsumedSignature = cached.signature;
      clearCachedSharePayload(cached.signature);
      pendingShareIntent = null;
      promise.resolve(cached.payload);
      return;
    }

    pendingShareIntent = null;
    promise.resolve(null);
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
    persistShareIntent(intent);
    Activity activity = getCurrentActivity();
    if (activity != null) {
      activity.setIntent(intent);
    }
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
    Uri streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
    boolean hasStream = streamUri != null;
    if (!hasStream && (type == null || !type.startsWith("text/"))) {
      return null;
    }

    CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    CharSequence subjectExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
    CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
    String dataString = intent.getDataString();
    FileShareData fileData = hasStream ? readSharedFile(streamUri, type) : null;
    String combinedText = combineSharedText(
      titleExtra != null ? titleExtra.toString() : null,
      textExtra != null ? textExtra.toString() : null,
      fileData != null ? fileData.text : null
    );

    WritableMap payload = Arguments.createMap();
    payload.putString("source", "android_share");
    putNullableString(payload, "text", combinedText);
    putNullableString(payload, "subject", subjectExtra != null ? subjectExtra.toString() : null);
    putNullableString(payload, "title", titleExtra != null ? titleExtra.toString() : null);
    putNullableString(payload, "url", dataString);
    payload.putBoolean("hasFile", hasStream);
    payload.putBoolean("fileTextExtracted", fileData != null && fileData.textExtracted);
    putNullableString(payload, "fileUnsupportedReason", fileData != null ? fileData.unsupportedReason : null);
    putNullableString(payload, "fileName", fileData != null ? fileData.fileName : null);
    putNullableString(payload, "mimeType", fileData != null ? fileData.mimeType : type);
    if (fileData != null && fileData.fileSize != null) {
      payload.putDouble("fileSize", fileData.fileSize.doubleValue());
    } else {
      payload.putNull("fileSize");
    }
    payload.putBoolean("truncated", fileData != null && fileData.truncated);
    return payload;
  }

  private void putNullableString(WritableMap payload, String key, String value) {
    if (value == null) {
      payload.putNull(key);
    } else {
      payload.putString(key, value);
    }
  }

  private boolean persistShareIntent(Intent intent) {
    JSONObject json = extractSharePayloadJson(intent);
    String signature = shareSignature(intent);
    if (json == null || signature == null) {
      return false;
    }

    SharedPreferences.Editor editor = getReactApplicationContext()
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit();
    editor.putString(PREF_PENDING_SHARE, json.toString());
    editor.putString(PREF_PENDING_SIGNATURE, signature);
    return editor.commit();
  }

  private CachedSharePayload readCachedSharePayload() {
    SharedPreferences prefs = getReactApplicationContext()
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    String raw = prefs.getString(PREF_PENDING_SHARE, null);
    String signature = prefs.getString(PREF_PENDING_SIGNATURE, null);
    if (raw == null) {
      return null;
    }

    try {
      JSONObject json = new JSONObject(raw);
      WritableMap payload = Arguments.createMap();
      putNullableString(payload, "source", jsonStringOrNull(json, "source"));
      putNullableString(payload, "text", jsonStringOrNull(json, "text"));
      putNullableString(payload, "subject", jsonStringOrNull(json, "subject"));
      putNullableString(payload, "title", jsonStringOrNull(json, "title"));
      putNullableString(payload, "url", jsonStringOrNull(json, "url"));
      payload.putBoolean("hasFile", json.optBoolean("hasFile", false));
      payload.putBoolean("fileTextExtracted", json.optBoolean("fileTextExtracted", false));
      putNullableString(payload, "fileUnsupportedReason", jsonStringOrNull(json, "fileUnsupportedReason"));
      putNullableString(payload, "fileName", jsonStringOrNull(json, "fileName"));
      putNullableString(payload, "mimeType", jsonStringOrNull(json, "mimeType"));
      if (json.isNull("fileSize")) {
        payload.putNull("fileSize");
      } else {
        payload.putDouble("fileSize", json.optDouble("fileSize"));
      }
      payload.putBoolean("truncated", json.optBoolean("truncated", false));
      CachedSharePayload cached = new CachedSharePayload();
      cached.payload = payload;
      cached.signature = signature;
      return cached;
    } catch (Exception ignored) {
      clearCachedSharePayload(signature);
      return null;
    }
  }

  private void clearCachedSharePayload(String signature) {
    SharedPreferences prefs = getReactApplicationContext()
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    String cachedSignature = prefs.getString(PREF_PENDING_SIGNATURE, null);
    if (signature != null && cachedSignature != null && !signature.equals(cachedSignature)) {
      return;
    }
    prefs.edit()
      .remove(PREF_PENDING_SHARE)
      .remove(PREF_PENDING_SIGNATURE)
      .commit();
  }

  private JSONObject extractSharePayloadJson(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
      return null;
    }

    String type = intent.getType();
    Uri streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
    boolean hasStream = streamUri != null;
    if (!hasStream && (type == null || !type.startsWith("text/"))) {
      return null;
    }

    CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    CharSequence subjectExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
    CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
    String dataString = intent.getDataString();
    FileShareData fileData = hasStream ? readSharedFile(streamUri, type) : null;
    String combinedText = combineSharedText(
      titleExtra != null ? titleExtra.toString() : null,
      textExtra != null ? textExtra.toString() : null,
      fileData != null ? fileData.text : null
    );

    try {
      JSONObject json = new JSONObject();
      putNullableJsonString(json, "source", "android_share");
      putNullableJsonString(json, "text", combinedText);
      putNullableJsonString(json, "subject", subjectExtra != null ? subjectExtra.toString() : null);
      putNullableJsonString(json, "title", titleExtra != null ? titleExtra.toString() : null);
      putNullableJsonString(json, "url", dataString);
      json.put("hasFile", hasStream);
      json.put("fileTextExtracted", fileData != null && fileData.textExtracted);
      putNullableJsonString(json, "fileUnsupportedReason", fileData != null ? fileData.unsupportedReason : null);
      putNullableJsonString(json, "fileName", fileData != null ? fileData.fileName : null);
      putNullableJsonString(json, "mimeType", fileData != null ? fileData.mimeType : type);
      if (fileData != null && fileData.fileSize != null) {
        json.put("fileSize", fileData.fileSize.doubleValue());
      } else {
        json.put("fileSize", JSONObject.NULL);
      }
      json.put("truncated", fileData != null && fileData.truncated);
      return json;
    } catch (Exception ignored) {
      return null;
    }
  }

  private void putNullableJsonString(JSONObject json, String key, String value) throws Exception {
    if (value == null) {
      json.put(key, JSONObject.NULL);
    } else {
      json.put(key, value);
    }
  }

  private String jsonStringOrNull(JSONObject json, String key) {
    if (json == null || json.isNull(key)) {
      return null;
    }
    return json.optString(key, null);
  }

  private FileShareData readSharedFile(Uri uri, String intentType) {
    FileShareData data = new FileShareData();
    data.mimeType = intentType;
    try {
      ContentResolver resolver = getReactApplicationContext().getContentResolver();
      data.mimeType = resolver.getType(uri);
      if (data.mimeType == null) {
        data.mimeType = intentType;
      }
      populateFileMetadata(resolver, uri, data);
      String extension = fileExtension(data.fileName);
      if (!isSupportedTextFile(data.mimeType, extension)) {
        data.unsupportedReason = "unsupported_file_type";
        return data;
      }

      InputStream stream = resolver.openInputStream(uri);
      if (stream == null) {
        data.unsupportedReason = "file_unreadable";
        return data;
      }

      try {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int total = 0;
        int read;
        while ((read = stream.read(buffer)) != -1) {
          int remaining = MAX_FILE_TEXT_BYTES - total;
          if (remaining <= 0) {
            data.truncated = true;
            break;
          }
          int toWrite = Math.min(read, remaining);
          output.write(buffer, 0, toWrite);
          total += toWrite;
          if (read > remaining) {
            data.truncated = true;
            break;
          }
        }
        data.text = new String(output.toByteArray(), StandardCharsets.UTF_8).trim();
        data.textExtracted = data.text.length() > 0;
        if (!data.textExtracted) {
          data.unsupportedReason = "file_empty";
        }
      } finally {
        stream.close();
      }
    } catch (Exception error) {
      data.unsupportedReason = "file_read_failed";
    }
    return data;
  }

  private void populateFileMetadata(ContentResolver resolver, Uri uri, FileShareData data) {
    Cursor cursor = null;
    try {
      cursor = resolver.query(uri, null, null, null, null);
      if (cursor != null && cursor.moveToFirst()) {
        int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
        if (nameIndex >= 0) {
          data.fileName = cursor.getString(nameIndex);
        }
        int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
        if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
          data.fileSize = cursor.getLong(sizeIndex);
        }
      }
    } catch (Exception ignored) {
      // Metadata is optional; file extraction can continue without it.
    } finally {
      if (cursor != null) {
        cursor.close();
      }
    }
  }

  private String combineSharedText(String title, String text, String fileText) {
    StringBuilder builder = new StringBuilder();
    appendUniqueLine(builder, title);
    appendUniqueLine(builder, text);
    appendUniqueLine(builder, fileText);
    String result = builder.toString().trim();
    return result.length() > 0 ? result : null;
  }

  private void appendUniqueLine(StringBuilder builder, String value) {
    if (value == null) {
      return;
    }
    String normalized = value.trim();
    if (normalized.length() == 0) {
      return;
    }
    String existing = builder.toString().toLowerCase(Locale.US);
    if (existing.contains(normalized.toLowerCase(Locale.US))) {
      return;
    }
    if (builder.length() > 0) {
      builder.append("\\n");
    }
    builder.append(normalized);
  }

  private boolean isSupportedTextFile(String mimeType, String extension) {
    String safeMime = mimeType != null ? mimeType.toLowerCase(Locale.US) : "";
    String safeExtension = extension != null ? extension.toLowerCase(Locale.US) : "";
    if (safeMime.startsWith("text/")) return true;
    if ("application/json".equals(safeMime)) return true;
    if ("application/xml".equals(safeMime)) return true;
    if ("text/markdown".equals(safeMime)) return true;
    if ("text/csv".equals(safeMime)) return true;
    return ".txt".equals(safeExtension)
      || ".md".equals(safeExtension)
      || ".markdown".equals(safeExtension)
      || ".csv".equals(safeExtension)
      || ".json".equals(safeExtension)
      || ".xml".equals(safeExtension)
      || ".log".equals(safeExtension)
      || ".rtf".equals(safeExtension);
  }

  private String fileExtension(String fileName) {
    if (fileName == null) return "";
    int index = fileName.lastIndexOf(".");
    if (index < 0) return "";
    return fileName.substring(index).toLowerCase(Locale.US);
  }

  private String shareSignature(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
      return null;
    }

    CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    CharSequence subjectExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
    CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
    String dataString = intent.getDataString();
    Uri streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);

    return String.valueOf(textExtra)
      + "|"
      + String.valueOf(subjectExtra)
      + "|"
      + String.valueOf(titleExtra)
      + "|"
      + String.valueOf(dataString)
      + "|"
      + String.valueOf(streamUri);
  }

  private static class CachedSharePayload {
    WritableMap payload = null;
    String signature = null;
  }

  private static class FileShareData {
    String text = null;
    String fileName = null;
    String mimeType = null;
    Long fileSize = null;
    boolean textExtracted = false;
    boolean truncated = false;
    String unsupportedReason = null;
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

const SHARE_MIME_TYPES = [
  'text/plain',
  'text/*',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/xml',
];

function ensureShareIntentFilters(manifest) {
  const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  mainActivity['intent-filter'] = mainActivity['intent-filter'] ?? [];

  SHARE_MIME_TYPES.forEach((mimeType) => {
    const exists = mainActivity['intent-filter'].some((filter) => {
      const actions = filter.action ?? [];
      const data = filter.data ?? [];
      return actions.some((action) => action.$?.['android:name'] === 'android.intent.action.SEND') &&
        data.some((entry) => entry.$?.['android:mimeType'] === mimeType);
    });

    if (exists) {
      return;
    }

    mainActivity['intent-filter'].push({
      action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
      data: [{ $: { 'android:mimeType': mimeType } }],
    });
  });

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
    manifestConfig.modResults = ensureShareIntentFilters(manifestConfig.modResults);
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
